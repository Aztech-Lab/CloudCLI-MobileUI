/**
 * The body of POST /api/agent, read at the trust boundary. Each refusal is a rule in a list, checked in
 * order, so the first bad field a caller sent is the one it is told about, as it always was.
 */

/** The providers an Agent API run can start: the ones with a runtime and a model catalog. */
export const AGENT_RUN_PROVIDERS: readonly string[] = ['claude', 'cursor', 'codex', 'opencode'];

/**
 * Permission modes an Agent API caller may ask for, per provider. The first entry is what a request that names
 * none gets, which keeps the route's historical behaviour (agent runs bypass permissions). Only modes the runtime
 * can actually honour are listed:
 *   - claude: `default` asks for every edit and command, `acceptEdits` only for commands (requests show in the
 *     session's tab, as in a chat turn); `plan` only plans;
 *   - codex: `acceptEdits` runs in the `workspace-write` sandbox without approval requests. Codex `default` is not
 *     offered: the Codex runtime cannot surface approval requests (see mapPermissionModeToCodexOptions), so a
 *     request for approval could never be answered;
 *   - opencode: `default` asks in the session's tab;
 *   - cursor: its CLI cannot ask, so bypass is the only mode.
 */
export const AGENT_PERMISSION_MODES: Readonly<Record<string, readonly string[]>> = {
  claude: ['bypassPermissions', 'default', 'acceptEdits', 'plan'],
  codex: ['bypassPermissions', 'acceptEdits'],
  opencode: ['bypassPermissions', 'default'],
  cursor: ['bypassPermissions'],
};

/** What the route reads off a session row it continues: the row, not the request, says which provider and project a session belongs to. */
export type AgentSessionRow = {
  session_id: string;
  provider: string;
  provider_session_id: string | null;
  project_path: string | null;
};

/** The session store as the parser needs it: a lookup by either id, and whether a session is mid-run. */
type AgentSessionLookup = {
  find(sessionId: string): AgentSessionRow | null | undefined;
  isProcessing(sessionId: string): boolean;
};

type Refusal = { ok: false; status: number; error: string };
type Rule<T> = { status: number; error: (input: T) => string; refuses: (input: T) => boolean };

const firstRefusal = <T>(rules: readonly Rule<T>[], input: T): Refusal | undefined => {
  const rule = rules.find(({ refuses }) => refuses(input));
  return rule && { ok: false, status: rule.status, error: rule.error(input) };
};

const isPresent = (value: unknown) => value !== undefined && value !== null;
const trimmedText = (value: unknown) => (typeof value === 'string' && value.trim()) || undefined;

// Flags as curl sends them: true or "true" switch one on.
const isTrue = (value: unknown) => value === true || value === 'true';
const onUnlessSent = (value: unknown) => value === undefined || isTrue(value);
// Only an explicit false switches it off. A run that waits on a form
// nobody sees holds until the MCP server gives up, so a value that is
// neither true nor false keeps the declining default.
const offOnlyIfFalse = (value: unknown) => !(value === false || value === 'false');

/** Refusals that need nothing but the body. */
const BODY_RULES: readonly Rule<Record<string, unknown>>[] = [
  // Transport input is typed here, before anything binds it to a query.
  { status: 400, error: () => 'sessionId must be a string',
    refuses: ({ sessionId }) => isPresent(sessionId) && typeof sessionId !== 'string' },
  { status: 400, error: () => 'Either githubUrl or projectPath is required',
    refuses: ({ githubUrl, projectPath }) => !githubUrl && !projectPath },
  // A truthy message that is not a string has no trim and throws here, as it always has.
  { status: 400, error: () => 'message is required',
    refuses: ({ message }) => !message || !(message as string).trim() },
  { status: 400, error: () => 'provider must be "claude", "cursor", "codex", or "opencode"',
    refuses: ({ provider }) => isPresent(provider) && !AGENT_RUN_PROVIDERS.includes(provider as string) },
];

/** The session and provider a sound body selects, with what the rules below check them against. */
function select(body: Record<string, unknown>, sessions: AgentSessionLookup) {
  const sessionId = trimmedText(body.sessionId) ?? null;
  const sessionRow = sessionId ? sessions.find(sessionId) : null;
  const requestedProvider = body.provider ?? null;
  // The requested provider passed BODY_RULES; a row's is whatever its session was started with.
  const provider = (sessionRow?.provider ?? requestedProvider ?? 'claude') as string;
  return {
    sessionId, sessionRow, requestedProvider, provider, sessions,
    requestedPermissionMode: body.permissionMode ?? null,
    allowedPermissionModes: AGENT_PERMISSION_MODES[provider] ?? ['bypassPermissions'],
  };
}
type Selection = ReturnType<typeof select>;

/**
 * Refusals about the session and provider the run would use. A run continues a session the caller names, by its
 * app id or — for a caller that stored what an earlier response called `sessionId` — the provider-native one. The
 * row, not the request, says which provider the session belongs to, as it does for a chat send; a request that
 * names another is refused.
 */
const SELECTION_RULES: readonly Rule<Selection>[] = [
  { status: 404, error: ({ sessionId }) => `Session "${sessionId}" was not found`,
    refuses: ({ sessionId, sessionRow }) => sessionId !== null && !sessionRow },
  { status: 400, error: ({ sessionRow }) => `Session "${sessionRow?.session_id}" belongs to provider "${sessionRow?.provider}"`,
    refuses: ({ sessionRow, requestedProvider }) => !!sessionRow && requestedProvider !== null && requestedProvider !== sessionRow.provider },
  // Refused before any side effect — a clone per retry would pile up
  // under external-projects. startRun in the route still has the last word.
  { status: 409, error: ({ sessionRow }) => `Session "${sessionRow?.session_id}" already has a run in progress`,
    refuses: ({ sessionRow, sessions }) => !!sessionRow && sessions.isProcessing(sessionRow.session_id) },
  { status: 400,
    error: ({ allowedPermissionModes, provider }) =>
      `permissionMode must be one of ${allowedPermissionModes.map((mode) => `"${mode}"`).join(', ')} for provider "${provider}"`,
    refuses: ({ requestedPermissionMode, allowedPermissionModes }) =>
      requestedPermissionMode !== null && !allowedPermissionModes.includes(requestedPermissionMode as string) },
];

/**
 * Reads a POST /api/agent body into the run it asks for, or the refusal its first bad field earns. The session
 * lookup runs only once the body itself is sound.
 */
export function parseAgentRequest(body: Record<string, unknown>, sessions: AgentSessionLookup) {
  const bodyRefusal = firstRefusal(BODY_RULES, body);
  if (bodyRefusal) {
    return bodyRefusal;
  }

  const selection = select(body, sessions);
  const { sessionRow, provider, requestedPermissionMode, allowedPermissionModes } = selection;
  return firstRefusal(SELECTION_RULES, selection) ?? {
    ok: true as const,
    value: {
      // Passed on as sent; the run's steps use them as strings.
      githubUrl: body.githubUrl,
      projectPath: body.projectPath,
      model: body.model,
      githubToken: body.githubToken,
      branchName: body.branchName,
      // Never blank. The runtime gets it trimmed; branch names and PR text use it as sent.
      message: body.message as string,
      sessionRow,
      provider,
      effort: trimmedText(body.effort),
      permissionMode: (requestedPermissionMode ?? allowedPermissionModes[0]) as string,
      permissionModeRequested: requestedPermissionMode !== null,
      stream: onUnlessSent(body.stream),
      cleanup: onUnlessSent(body.cleanup),
      unattended: offOnlyIfFalse(body.unattended),
      // A branch name implies a branch.
      createBranch: Boolean(body.branchName) || isTrue(body.createBranch),
      createPR: isTrue(body.createPR),
    },
  };
}
