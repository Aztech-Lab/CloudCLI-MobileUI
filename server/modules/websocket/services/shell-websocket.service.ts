import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import pty, { type IPty } from 'node-pty';
import { WebSocket, type RawData } from 'ws';

import { hasLiveClaudeSDKProcess, resolveCodexCommandLine } from '@/modules/providers/index.js';
import { parseIncomingJsonObject, projectIdentityKey, stripAnsiSequences } from '@/shared/utils.js';

type ShellIncomingMessage = {
  type?: string;
  data?: string;
  cols?: number;
  rows?: number;
  projectPath?: string;
  sessionId?: string;
  hasSession?: boolean;
  provider?: string;
  initialCommand?: string;
  isPlainShell?: boolean;
  forceRestart?: boolean;
  bypassPermissions?: boolean;
  colorScheme?: string;
};

type ShellColorScheme = 'light' | 'dark';

type PtySessionEntry = {
  pty: IPty;
  ws: WebSocket | null;
  buffer: string[];
  timeoutId: NodeJS.Timeout | null;
  projectPath: string;
  sessionId: string | null;
  // The app theme a Claude CLI in this pty was launched for; null for any other
  // program. A running CLI keeps its launch-time colours, so a reattaching
  // client needs this, not its own current theme, to know if they differ.
  claudeColorScheme: ShellColorScheme | null;
};

const ptySessionsMap = new Map<string, PtySessionEntry>();
const PTY_SESSION_TIMEOUT = 30 * 60 * 1000;
const SHELL_URL_PARSE_BUFFER_LIMIT = 32768;
const TRAILING_URL_PUNCTUATION_REGEX = /[)\]}>.,;:!?]+$/;

function normalizeDetectedUrl(url: string): string | null {
  const cleanedUrl = url.trim().replace(TRAILING_URL_PUNCTUATION_REGEX, '');
  if (!cleanedUrl) {
    return null;
  }

  try {
    const parsedUrl = new URL(cleanedUrl);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return null;
    }
    return parsedUrl.toString();
  } catch {
    return null;
  }
}

function extractUrlsFromText(value: string): string[] {
  const directMatches = value.match(/https?:\/\/[^\s<>"'`\\\x1b\x07]+/gi) ?? [];

  // Terminal width can split a URL across lines, so valid URL characters on
  // immediately following lines are joined before the URL is validated.
  const wrappedMatches: string[] = [];
  const urlContinuationPattern = /^[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+$/;
  const lines = value.split(/\r?\n/);
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex].trim();
    const startMatch = line.match(/https?:\/\/[^\s<>"'`\\\x1b\x07]+/i);
    if (!startMatch) {
      continue;
    }

    let combinedUrl = startMatch[0];
    let continuationIndex = lineIndex + 1;
    while (continuationIndex < lines.length) {
      const continuation = lines[continuationIndex].trim();
      if (!continuation || !urlContinuationPattern.test(continuation)) {
        break;
      }
      combinedUrl += continuation;
      continuationIndex += 1;
    }

    wrappedMatches.push(combinedUrl);
  }

  return Array.from(new Set([...directMatches, ...wrappedMatches]));
}

/**
 * Tells the client which app theme the Claude CLI in its pty was launched for,
 * so the Shell can suggest a restart once the app theme no longer matches it.
 * Clients that predate this frame ignore unknown frame types.
 */
function sendClaudeColorScheme(ws: WebSocket, colorScheme: ShellColorScheme | null): void {
  if (colorScheme && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'claude_theme', colorScheme }));
  }
}

function shouldAutoOpenUrlFromOutput(value: string): boolean {
  const normalizedOutput = value.toLowerCase();
  return (
    normalizedOutput.includes("browser didn't open") ||
    normalizedOutput.includes('open this url') ||
    normalizedOutput.includes('continue in your browser') ||
    normalizedOutput.includes('press enter to open') ||
    normalizedOutput.includes('open_url:')
  );
}

type ShellWebSocketDependencies = {
  resolveProviderSessionId: (
    sessionId: string,
    provider: string,
  ) => string | null | undefined;
  /**
   * [local] The stored project path of an app session, so a resumed session
   * runs in its own directory spelling even when the sidebar lists it under a
   * project stored with another spelling of the same path.
   */
  resolveSessionProjectPath?: (sessionId: string) => string | null | undefined;
  spawnPty?: typeof pty.spawn;
  /** Program and arguments that start Codex; tests replace the real resolver. */
  resolveCodexCommandLine?: () => string[] | null;
  /**
   * [local] Whether the chat runs a Claude process for the app session. Resuming
   * it here starts a second process on the same conversation, so the tab
   * warns (and still starts it). Tests replace the runtime's answer.
   */
  isSessionLiveInChat?: (sessionId: string) => boolean;
};

/**
 * [local] Printed under the "Resuming" line when the chat is running the same
 * Claude session: both processes would answer and write to one conversation.
 */
const LIVE_IN_CHAT_NOTICE = '\x1b[33mThis session is also running in the chat. Two Claude processes on one conversation both '
  + 'answer and both write to it; use one of them at a time.\x1b[0m\r\n';

/**
 * Reads a string field from untyped payloads and falls back when absent.
 */
function readString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

/**
 * Reads a boolean field from untyped payloads and falls back when absent.
 */
function readBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * Reads a finite number field from untyped payloads and falls back when absent.
 */
function readNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * Reads the app theme the Shell tab is painted in. Older clients send none and
 * anything unexpected is ignored, which keeps the launch exactly as before.
 */
function readColorScheme(value: unknown): ShellColorScheme | null {
  return value === 'light' || value === 'dark' ? value : null;
}

/**
 * Parses incoming websocket shell messages and keeps processing safe when
 * malformed payloads are received.
 */
function parseShellMessage(rawMessage: RawData): ShellIncomingMessage | null {
  const payload = parseIncomingJsonObject(rawMessage);
  if (!payload) {
    return null;
  }

  return payload as ShellIncomingMessage;
}

const SAFE_SESSION_ID_PATTERN = /^[a-zA-Z0-9_.\-:]+$/;

function resolveResumeSessionId(
  message: ShellIncomingMessage,
  dependencies: ShellWebSocketDependencies
): string {
  const hasSession = readBoolean(message.hasSession);
  const sessionId = readString(message.sessionId);
  const provider = readString(message.provider, 'claude');

  if (!hasSession || !sessionId) {
    return '';
  }

  let resumeSessionId: string | null | undefined;
  try {
    resumeSessionId = dependencies.resolveProviderSessionId(sessionId, provider);
  } catch (error) {
    console.error('Failed to resolve provider session ID:', error);
    resumeSessionId = undefined;
  }

  const resolvedSessionId = resumeSessionId === undefined ? sessionId : resumeSessionId;
  if (!resolvedSessionId || !SAFE_SESSION_ID_PATTERN.test(resolvedSessionId)) {
    return '';
  }

  return resolvedSessionId;
}

type ShellLaunch = {
  command: string;
  /**
   * Whether the command starts a Claude CLI that paints in the app's colour
   * scheme, so a later theme toggle can be applied by restarting it.
   */
  claudeFollowsAppTheme: boolean;
};

/**
 * Resolves provider command line for plain shell and agent-backed shell modes.
 */
function buildShellCommand(
  message: ShellIncomingMessage,
  dependencies: ShellWebSocketDependencies,
  projectPath: string
): ShellLaunch {
  const initialCommand = readString(message.initialCommand);
  const provider = readString(message.provider, 'claude');
  const resumeSessionId = resolveResumeSessionId(message, dependencies);
  const isPlainShell = readIsPlainShell(message);

  const otherProgram = (command: string): ShellLaunch => ({ command, claudeFollowsAppTheme: false });

  if (isPlainShell) {
    return otherProgram(initialCommand);
  }

  if (provider === 'cursor') {
    if (resumeSessionId) {
      return otherProgram(`cursor-agent --resume="${resumeSessionId}"`);
    }
    return otherProgram('cursor-agent');
  }

  if (provider === 'codex') {
    // The install chats run, by path: `npm run` puts CloudCLI's own
    // node_modules/.bin first on the PATH this shell inherits, where a bare
    // `codex` is the bundled CLI even when the user's own is newer.
    const commandLine = (dependencies.resolveCodexCommandLine ?? resolveCodexCommandLine)();
    let codex = commandLine ? commandLine.map(quoteShellArgument).join(' ') : 'codex';
    if (os.platform() === 'win32' && commandLine) {
      // PowerShell runs a quoted program only through the call operator.
      codex = `& ${codex}`;
    }
    if (resumeSessionId) {
      if (os.platform() === 'win32') {
        return otherProgram(`${codex} resume "${resumeSessionId}"; if ($LASTEXITCODE -ne 0) { ${codex} }`);
      }
      return otherProgram(`${codex} resume "${resumeSessionId}" || ${codex}`);
    }
    return otherProgram(codex);
  }

  if (provider === 'opencode') {
    if (resumeSessionId) {
      return otherProgram(`opencode --session "${resumeSessionId}"`);
    }
    return otherProgram(initialCommand || 'opencode');
  }

  // Launching with the flag is what unlocks "bypass permissions" in the CLI's
  // shift+tab permission-mode cycle; it cannot be enabled from inside a
  // session started without it.
  const bypassFlag = readBoolean(message.bypassPermissions)
    ? ' --dangerously-skip-permissions'
    : '';
  const theme = buildClaudeThemeLaunch(readColorScheme(message.colorScheme), projectPath);
  const launchFlags = `${bypassFlag}${theme.flag}`;
  if (resumeSessionId) {
    const command = os.platform() === 'win32'
      ? `claude --resume "${resumeSessionId}"${launchFlags}; if ($LASTEXITCODE -ne 0) { claude${launchFlags} }`
      : `claude --resume "${resumeSessionId}"${launchFlags} || claude${launchFlags}`;
    return { command, claudeFollowsAppTheme: theme.followsAppTheme };
  }
  if (initialCommand) {
    // A caller's own command (e.g. `claude /login`) is launched as given.
    return otherProgram(initialCommand);
  }
  return { command: `claude${launchFlags}`, claudeFollowsAppTheme: theme.followsAppTheme };
}

// Claude Code's built-in theme ids (the `/theme` picker of CLI 2.1.280). A
// `custom:<slug>` theme is valid too; any other value is ignored by the CLI.
const CLAUDE_THEME_IDS = new Set([
  'auto',
  'dark',
  'light',
  'dark-daltonized',
  'light-daltonized',
  'dark-ansi',
  'light-ansi',
]);

// Dark themes and their light counterparts. A light theme, `auto` (it asks the
// terminal for its background, which xterm answers from the live theme) or a
// custom theme is the user's own choice and is left alone.
const LIGHT_CLAUDE_THEME_BY_DARK_THEME = new Map([
  ['dark', 'light'],
  ['dark-daltonized', 'light-daltonized'],
  ['dark-ansi', 'light-ansi'],
]);

// The CLI refuses settings files over 2 MiB, so a bigger one holds no theme it
// would use. The legacy global config (`~/.claude.json`) is not a settings file
// and can grow to several MB; its cap is only there so a huge file is never
// pulled into the server's memory.
const MAX_CLAUDE_SETTINGS_FILE_BYTES = 2 * 1024 * 1024;
const MAX_CLAUDE_GLOBAL_CONFIG_FILE_BYTES = 64 * 1024 * 1024;

/**
 * Reads a config file only when it is a regular, non-empty file of sane size,
 * else returns null. The project can be a cloned repository whose
 * `.claude/settings.local.json` is a symlink to a FIFO or to a device such as
 * /dev/zero: reading one would stall the server's event loop or exhaust its
 * memory. `statSync` follows the symlink without opening the target. Empty
 * files are skipped too: they hold no theme, and kernel pseudo-files (procfs,
 * tracefs) report a size of 0 even when a read would block.
 */
function readRegularConfigFile(filePath: string, maxBytes = MAX_CLAUDE_SETTINGS_FILE_BYTES): string | null {
  try {
    const stats = fs.statSync(filePath);
    if (!stats.isFile() || stats.size === 0 || stats.size > maxBytes) {
      return null;
    }
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Reads the `theme` key of one Claude config file. A missing, unreadable,
 * special (FIFO, device) or unparsable file, or a value the CLI would reject,
 * counts as unset.
 */
function readClaudeThemeFile(filePath: string, maxBytes: number): string | null {
  const text = readRegularConfigFile(filePath, maxBytes);
  if (text === null) {
    return null;
  }
  try {
    const config: unknown = JSON.parse(text);
    const theme = config && typeof config === 'object' ? (config as Record<string, unknown>).theme : undefined;
    if (typeof theme !== 'string') {
      return null;
    }
    return CLAUDE_THEME_IDS.has(theme) || theme.startsWith('custom:') ? theme : null;
  } catch {
    return null;
  }
}

/**
 * Finds the theme Claude Code would start with in `projectPath`, read-only and
 * in the CLI's own order: local, project and user settings, then the legacy
 * global config key, then its "dark" default. Managed settings are not read:
 * they outrank `--settings`, so no flag could change their theme anyway.
 */
function resolveClaudeTheme(projectPath: string): string {
  const configDirOverride = process.env.CLAUDE_CONFIG_DIR;
  const configHome = configDirOverride || path.join(os.homedir(), '.claude');
  const legacyGlobalConfigPath = path.join(configHome, '.config.json');
  const configFiles: Array<[string, number]> = [
    [path.join(projectPath, '.claude', 'settings.local.json'), MAX_CLAUDE_SETTINGS_FILE_BYTES],
    [path.join(projectPath, '.claude', 'settings.json'), MAX_CLAUDE_SETTINGS_FILE_BYTES],
    [path.join(configHome, 'settings.json'), MAX_CLAUDE_SETTINGS_FILE_BYTES],
    [
      fs.existsSync(legacyGlobalConfigPath)
        ? legacyGlobalConfigPath
        : path.join(configDirOverride || os.homedir(), '.claude.json'),
      MAX_CLAUDE_GLOBAL_CONFIG_FILE_BYTES,
    ],
  ];

  for (const [filePath, maxBytes] of configFiles) {
    const theme = readClaudeThemeFile(filePath, maxBytes);
    if (theme) {
      return theme;
    }
  }
  return 'dark';
}

let hasLoggedThemeSettingsFileError = false;

/**
 * Returns a settings file that holds only `{"theme": theme}`, writing it when
 * it is missing or differs. It lives in the app's own data folder
 * (`~/.cloudcli`, like the chat assets); the user's Claude config is never
 * written. The write goes through a temp file and a rename, so a CLI starting
 * at the same time never reads half a file. Returns null, and logs once, when
 * the file cannot be written (a read-only home, say): the launch then simply
 * goes ahead without a theme.
 */
function ensureClaudeThemeSettingsFile(theme: string): string | null {
  const contents = `${JSON.stringify({ theme })}\n`;
  let tempPath: string | null = null;
  try {
    const filePath = path.join(os.homedir(), '.cloudcli', `claude-shell-theme-${theme}.json`);
    // Anything but the expected regular file is replaced; the rename never
    // opens what it replaces.
    if (readRegularConfigFile(filePath) !== contents) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      tempPath = `${filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tempPath, contents);
      fs.renameSync(tempPath, filePath);
    }
    return filePath;
  } catch (error) {
    if (tempPath) {
      // Asynchronous and unchecked: cleaning up must not throw into the launch.
      fs.rm(tempPath, { force: true }, () => undefined);
    }
    if (!hasLoggedThemeSettingsFileError) {
      hasLoggedThemeSettingsFileError = true;
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[WARN] Shell: cannot write the Claude theme settings file, launching without it: ${message}`);
    }
    return null;
  }
}

/**
 * Quotes one argument for the shell that runs the launch command. bash takes
 * everything between single quotes literally, so a `'` closes the quote, adds
 * an escaped one and reopens it. PowerShell (win32) single quotes are literal
 * too, backslashes included; a quote is doubled, and PowerShell also treats
 * the typographic single quotes as quote characters.
 */
function quoteShellArgument(value: string): string {
  if (os.platform() === 'win32') {
    return `'${value.replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&')}'`;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

type ClaudeThemeLaunch = {
  flag: string;
  /** Whether the CLI will paint in the app's colour scheme. */
  followsAppTheme: boolean;
};

/**
 * Claude Code paints its own colours in its own theme, dark by default, so in
 * a light Shell tab its prompt rows became dark bands. Only a light tab gets a
 * flag, and only when the user's theme is a dark one: it is swapped for the
 * matching light variant. `--settings` applies it to this launch only. It is
 * given a file path rather than inline JSON because PowerShell strips the
 * JSON's double quotes when it passes an argument to a native program.
 *
 * The CLI follows the app theme when it gets that flag, when a dark tab runs a
 * dark theme, and with `auto` (it asks the terminal, which xterm answers from
 * the live theme). A light or custom theme the user chose, or a flag that
 * could not be written, paints the same in either app theme, so restarting
 * after a toggle would change nothing.
 */
function buildClaudeThemeLaunch(colorScheme: ShellColorScheme | null, projectPath: string): ClaudeThemeLaunch {
  if (!colorScheme) {
    return { flag: '', followsAppTheme: false };
  }
  const userTheme = resolveClaudeTheme(projectPath);
  if (userTheme === 'auto') {
    return { flag: '', followsAppTheme: true };
  }
  const lightTheme = LIGHT_CLAUDE_THEME_BY_DARK_THEME.get(userTheme);
  if (!lightTheme) {
    return { flag: '', followsAppTheme: false };
  }
  if (colorScheme === 'dark') {
    return { flag: '', followsAppTheme: true };
  }
  const settingsPath = ensureClaudeThemeSettingsFile(lightTheme);
  return settingsPath
    ? { flag: ` --settings ${quoteShellArgument(settingsPath)}`, followsAppTheme: true }
    : { flag: '', followsAppTheme: false };
}

function readEnvValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const resolvedKey = Object.keys(env).find((envKey) => envKey.toLowerCase() === key.toLowerCase());
  return resolvedKey ? env[resolvedKey] : undefined;
}

function getPathEnvKey(env: NodeJS.ProcessEnv): string {
  return Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'PATH';
}

function prioritizeUserNpmGlobalBin(env: NodeJS.ProcessEnv): { key: string; value: string | undefined } {
  const pathKey = getPathEnvKey(env);
  const currentPath = env[pathKey];
  if (!currentPath) {
    return { key: pathKey, value: currentPath };
  }

  const delimiter = path.delimiter;
  const pathEntries = currentPath.split(delimiter).filter(Boolean);
  const npmPrefix = readEnvValue(env, 'npm_config_prefix');
  const appData = readEnvValue(env, 'APPDATA');
  const candidates = [
    npmPrefix || '',
    npmPrefix ? path.join(npmPrefix, 'bin') : '',
    appData ? path.join(appData, 'npm') : '',
    path.join(os.homedir(), 'AppData', 'Roaming', 'npm'),
    path.join(os.homedir(), '.npm-global', 'bin'),
  ].filter(Boolean);

  const normalizedPathEntries = pathEntries.map((entry) => os.platform() === 'win32' ? entry.toLowerCase() : entry);
  const preferredEntries = candidates.filter((candidate, index) => {
    const normalizedCandidate = os.platform() === 'win32' ? candidate.toLowerCase() : candidate;
    return (
      candidates.indexOf(candidate) === index &&
      normalizedPathEntries.includes(normalizedCandidate)
    );
  });

  if (preferredEntries.length === 0) {
    return { key: pathKey, value: currentPath };
  }

  const normalizedPreferredEntries = preferredEntries.map((entry) =>
    os.platform() === 'win32' ? entry.toLowerCase() : entry
  );

  const value = [
    ...preferredEntries,
    ...pathEntries.filter((entry) => {
      const normalizedEntry = os.platform() === 'win32' ? entry.toLowerCase() : entry;
      return !normalizedPreferredEntries.includes(normalizedEntry);
    }),
  ].join(delimiter);

  return { key: pathKey, value };
}

/** The fields of an `init` frame, read once with their defaults applied. */
type ShellInitRequest = {
  projectPath: string;
  sessionId: string | null;
  hasSession: boolean;
  provider: string;
  initialCommand: string;
  forceRestart: boolean;
  colorScheme: ShellColorScheme | null;
  isPlainShell: boolean;
  isLoginCommand: boolean;
};

const PTY_BUFFER_LIMIT = 5000;
const OPEN_URL_PATTERN = /OPEN_URL:\s*(https?:\/\/[^\s\x1b\x07]+)/g;
const LOGIN_COMMAND_MARKERS = ['setup-token', 'cursor-agent login', 'auth login'];
const PROVIDER_DISPLAY_NAMES = new Map([
  ['cursor', 'Cursor'],
  ['codex', 'Codex'],
  ['opencode', 'OpenCode'],
]);
// rxvt's "foreground;background" palette indices (15 = white, 0 = black).
// Programs that cannot query the terminal (vim, Claude Code's "auto"
// theme before its OSC 11 reply arrives) read it to pick light or dark.
const COLORFGBG_BY_SCHEME: Record<ShellColorScheme, string> = { light: '0;15', dark: '15;0' };

function readIsPlainShell(message: ShellIncomingMessage): boolean {
  const initialCommand = readString(message.initialCommand);
  return (
    readBoolean(message.isPlainShell) ||
    (!!initialCommand && !readBoolean(message.hasSession)) ||
    readString(message.provider, 'claude') === 'plain-shell'
  );
}

/**
 * [local] Resume where the session lives. The client sends the listed
 * project's path, which for a project stored under several spellings
 * (a lower- and an upper-case drive letter) may not be the session's.
 */
function resolveInitProjectPath(
  requestedProjectPath: string,
  sessionId: string | null,
  hasSession: boolean,
  dependencies: ShellWebSocketDependencies,
): string {
  const storedProjectPath = hasSession && sessionId
    ? dependencies.resolveSessionProjectPath?.(sessionId)
    : null;
  const isOtherSpelling = Boolean(storedProjectPath)
    && storedProjectPath !== requestedProjectPath
    && projectIdentityKey(storedProjectPath as string) === projectIdentityKey(requestedProjectPath);
  return isOtherSpelling ? storedProjectPath as string : requestedProjectPath;
}

function readInitRequest(data: ShellIncomingMessage, dependencies: ShellWebSocketDependencies): ShellInitRequest {
  const sessionId = readString(data.sessionId) || null;
  const hasSession = readBoolean(data.hasSession);
  const initialCommand = readString(data.initialCommand);
  return {
    projectPath: resolveInitProjectPath(readString(data.projectPath, process.cwd()), sessionId, hasSession, dependencies),
    sessionId,
    hasSession,
    provider: readString(data.provider, 'claude'),
    initialCommand,
    forceRestart: readBoolean(data.forceRestart),
    colorScheme: readColorScheme(data.colorScheme),
    isPlainShell: readIsPlainShell(data),
    isLoginCommand: LOGIN_COMMAND_MARKERS.some((marker) => initialCommand.includes(marker)),
  };
}

function buildPtySessionKey({ projectPath, sessionId, isPlainShell, initialCommand }: ShellInitRequest): string {
  const commandSuffix =
    isPlainShell && initialCommand
      ? `_cmd_${Buffer.from(initialCommand).toString('base64').slice(0, 16)}`
      : '';
  return `${projectPath}_${sessionId ?? 'default'}${commandSuffix}`;
}

function clearSessionTimer(session: PtySessionEntry): void {
  if (session.timeoutId) {
    clearTimeout(session.timeoutId);
  }
  session.timeoutId = null;
}

/** Kills a retained pty so the next launch under its key starts fresh. */
function discardPtySession(ptySessionKey: string): void {
  const oldSession = ptySessionsMap.get(ptySessionKey);
  if (!oldSession) {
    return;
  }
  clearSessionTimer(oldSession);
  oldSession.pty.kill();
  ptySessionsMap.delete(ptySessionKey);
}

function isDirectory(directoryPath: string): boolean {
  try {
    return fs.statSync(directoryPath).isDirectory();
  } catch {
    return false;
  }
}

/** Launch preconditions in check order; the first that fails names the error frame. */
const LAUNCH_REJECTIONS: Array<{ rejects: (projectPath: string, sessionId: string | null) => boolean; message: string }> = [
  { rejects: (projectPath) => !isDirectory(projectPath), message: 'Invalid project path' },
  { rejects: (_, sessionId) => Boolean(sessionId) && !SAFE_SESSION_ID_PATTERN.test(sessionId as string), message: 'Invalid session ID' },
];

function spawnShell(
  dependencies: ShellWebSocketDependencies,
  command: string,
  cwd: string,
  data: ShellIncomingMessage,
  colorScheme: ShellColorScheme | null,
): IPty {
  const isWindows = os.platform() === 'win32';
  const prioritizedPath = prioritizeUserNpmGlobalBin(process.env);
  return (dependencies.spawnPty ?? pty.spawn)(
    isWindows ? 'powershell.exe' : 'bash',
    [isWindows ? '-Command' : '-c', command],
    {
      name: 'xterm-256color',
      cols: readNumber(data.cols, 80),
      rows: readNumber(data.rows, 24),
      cwd,
      env: {
        ...process.env,
        [prioritizedPath.key]: prioritizedPath.value,
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
        FORCE_COLOR: '3',
        ...(colorScheme ? { COLORFGBG: COLORFGBG_BY_SCHEME[colorScheme] } : {}),
      },
    },
  );
}

function buildWelcomeMessage(
  request: ShellInitRequest,
  resumeSessionId: string,
  dependencies: ShellWebSocketDependencies,
): string {
  const { projectPath, provider, hasSession, sessionId } = request;
  if (request.isPlainShell) {
    return `\x1b[36mStarting terminal in: ${projectPath}\x1b[0m\r\n`;
  }
  const providerName = PROVIDER_DISPLAY_NAMES.get(provider) ?? 'Claude';
  const headline = hasSession && resumeSessionId
    ? `\x1b[36mResuming ${providerName} session ${resumeSessionId} in: ${projectPath}\x1b[0m\r\n`
    : `\x1b[36mStarting new ${providerName} session in: ${projectPath}\x1b[0m\r\n`;
  const liveInChat = provider === 'claude'
    && hasSession
    && Boolean(resumeSessionId)
    && sessionId !== null
    && (dependencies.isSessionLiveInChat ?? hasLiveClaudeSDKProcess)(sessionId);
  return liveInChat ? `${headline}${LIVE_IN_CHAT_NOTICE}` : headline;
}

/**
 * Auth URLs in the recent output, normalized, without duplicates and without
 * any URL that is only a prefix of a longer one (a wrapped URL seen half-way).
 */
function detectAuthUrls(outputText: string): string[] {
  const normalizedDetectedUrls = extractUrlsFromText(outputText)
    .map((url) => normalizeDetectedUrl(url))
    .filter((url): url is string => Boolean(url));
  return Array.from(new Set(normalizedDetectedUrls)).filter(
    (url, _, urls) => !urls.some((otherUrl) => otherUrl !== url && otherUrl.startsWith(url))
  );
}

function formatExitMessage({ exitCode, signal }: { exitCode: number; signal?: number }): string {
  const signalSuffix = signal != null ? ` (${signal})` : '';
  return `\r\n\x1b[33mProcess exited with code ${exitCode}${signalSuffix}\x1b[0m\r\n`;
}

function sendOutput(ws: WebSocket, data: string): void {
  ws.send(JSON.stringify({ type: 'output', data }));
}

/**
 * One Shell websocket: which retained pty it drives and what it has already
 * announced. pty callbacks read this state when they fire, not when they were
 * registered, so a later `init` on the same socket redirects them.
 */
class ShellConnection {
  private shellProcess: IPty | null = null;
  private ptySessionKey: string | null = null;
  private urlDetectionBuffer = '';
  private readonly announcedAuthUrls = new Set<string>();
  private readonly messageHandlers = new Map<string, (data: ShellIncomingMessage) => void>([
    ['init', (data) => this.init(data)],
    ['input', (data) => this.shellProcess?.write(readString(data.data))],
    ['resize', (data) => this.shellProcess?.resize(readNumber(data.cols, 80), readNumber(data.rows, 24))],
  ]);

  constructor(
    private readonly ws: WebSocket,
    private readonly dependencies: ShellWebSocketDependencies,
  ) {}

  handleMessage(rawMessage: RawData): void {
    try {
      const data = parseShellMessage(rawMessage);
      if (!data?.type) {
        throw new Error('Invalid websocket payload');
      }
      this.messageHandlers.get(data.type)?.(data);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[ERROR] Shell WebSocket error:', message);
      if (this.ws.readyState === WebSocket.OPEN) {
        sendOutput(this.ws, `\r\n\x1b[31mError: ${message}\x1b[0m\r\n`);
      }
    }
  }

  handleClose(): void {
    const session = this.currentSession();
    // Mobile networks can deliver an old socket's close after its replacement
    // has attached. Only the socket that currently owns the PTY may detach it.
    if (!session || session.ws !== this.ws) {
      return;
    }

    session.ws = null;
    clearSessionTimer(session);
    session.timeoutId = setTimeout(() => {
      // A reconnect may win just as this timer becomes runnable. Re-check the
      // active socket so a queued cleanup can never kill a reattached PTY.
      if (ptySessionsMap.get(this.ptySessionKey as string) !== session || session.ws !== null) {
        return;
      }

      session.pty.kill();
      ptySessionsMap.delete(this.ptySessionKey as string);
    }, PTY_SESSION_TIMEOUT);
  }

  private init(data: ShellIncomingMessage): void {
    const request = readInitRequest(data, this.dependencies);
    this.urlDetectionBuffer = '';
    this.announcedAuthUrls.clear();
    this.ptySessionKey = buildPtySessionKey(request);

    if (request.isLoginCommand || request.forceRestart) {
      discardPtySession(this.ptySessionKey);
    }

    const existingSession = ptySessionsMap.get(this.ptySessionKey);
    if (existingSession) {
      this.reattach(existingSession);
      return;
    }
    this.launch(data, request, this.ptySessionKey);
  }

  private reattach(session: PtySessionEntry): void {
    this.shellProcess = session.pty;
    clearSessionTimer(session);
    sendOutput(this.ws, '\x1b[36m[Reconnected to existing session]\x1b[0m\r\n');
    session.buffer.forEach((bufferedData) => sendOutput(this.ws, bufferedData));
    session.ws = this.ws;
    sendClaudeColorScheme(this.ws, session.claudeColorScheme);
  }

  private launch(data: ShellIncomingMessage, request: ShellInitRequest, ptySessionKey: string): void {
    const resolvedProjectPath = path.resolve(request.projectPath);
    const rejection = LAUNCH_REJECTIONS.find((rule) => rule.rejects(resolvedProjectPath, request.sessionId));
    if (rejection) {
      this.ws.send(JSON.stringify({ type: 'error', message: rejection.message }));
      return;
    }

    const { command, claudeFollowsAppTheme } = buildShellCommand(data, this.dependencies, resolvedProjectPath);
    const resumeSessionId = resolveResumeSessionId(data, this.dependencies);
    const claudeColorScheme = claudeFollowsAppTheme ? request.colorScheme : null;
    const shellProcess = spawnShell(this.dependencies, command, resolvedProjectPath, data, request.colorScheme);
    this.shellProcess = shellProcess;

    ptySessionsMap.set(ptySessionKey, {
      pty: shellProcess,
      ws: this.ws,
      buffer: [],
      timeoutId: null,
      projectPath: request.projectPath,
      sessionId: request.sessionId,
      claudeColorScheme,
    });
    shellProcess.onData((chunk) => this.forwardPtyOutput(chunk));
    shellProcess.onExit((exitCode) => this.handlePtyExit(exitCode));

    sendOutput(this.ws, buildWelcomeMessage(request, resumeSessionId, this.dependencies));
    sendClaudeColorScheme(this.ws, claudeColorScheme);
  }

  private currentSession(): PtySessionEntry | undefined {
    return this.ptySessionKey ? ptySessionsMap.get(this.ptySessionKey) : undefined;
  }

  private forwardPtyOutput(chunk: string): void {
    const session = this.currentSession();
    if (!session) {
      return;
    }

    if (session.buffer.length >= PTY_BUFFER_LIMIT) {
      session.buffer.shift();
    }
    session.buffer.push(chunk);

    const sessionWs = session.ws;
    if (sessionWs?.readyState !== WebSocket.OPEN) {
      return;
    }

    const cleanChunk = stripAnsiSequences(chunk);
    this.urlDetectionBuffer = `${this.urlDetectionBuffer}${cleanChunk}`.slice(-SHELL_URL_PARSE_BUFFER_LIMIT);
    const outputData = chunk.replace(OPEN_URL_PATTERN, '[INFO] Opening in browser: $1');

    const detectedUrls = detectAuthUrls(this.urlDetectionBuffer);
    detectedUrls.forEach((url) => this.announceAuthUrl(sessionWs, url, false));
    if (shouldAutoOpenUrlFromOutput(cleanChunk) && detectedUrls.length > 0) {
      const bestUrl = detectedUrls.reduce((longest, current) =>
        current.length > longest.length ? current : longest
      );
      this.announceAuthUrl(sessionWs, bestUrl, true);
    }

    sendOutput(sessionWs, outputData);
  }

  private announceAuthUrl(sessionWs: WebSocket, detectedUrl: string, autoOpen: boolean): void {
    const normalizedUrl = normalizeDetectedUrl(detectedUrl);
    if (!normalizedUrl || this.announcedAuthUrls.has(normalizedUrl)) {
      return;
    }
    this.announcedAuthUrls.add(normalizedUrl);
    sessionWs.send(JSON.stringify({ type: 'auth_url', url: normalizedUrl, autoOpen }));
  }

  private handlePtyExit(exitCode: { exitCode: number; signal?: number }): void {
    if (!this.ptySessionKey) {
      return;
    }

    const session = ptySessionsMap.get(this.ptySessionKey);
    if (session && session.pty !== this.shellProcess) {
      return;
    }

    if (session?.ws?.readyState === WebSocket.OPEN) {
      sendOutput(session.ws, formatExitMessage(exitCode));
    }
    if (session) {
      clearSessionTimer(session);
    }

    ptySessionsMap.delete(this.ptySessionKey);
    this.shellProcess = null;
  }
}

/**
 * Used by this module's websocket gateway to connect the standalone Shell UI
 * to a retained PTY while keeping process lifecycle ownership on the server.
 */
export function handleShellConnection(
  ws: WebSocket,
  dependencies: ShellWebSocketDependencies
): void {
  console.log('[INFO] Shell websocket connected');

  const connection = new ShellConnection(ws, dependencies);
  ws.on('message', async (rawMessage) => connection.handleMessage(rawMessage));
  ws.on('close', () => connection.handleClose());
  ws.on('error', (error) => {
    console.error('[ERROR] Shell WebSocket error:', error);
  });
}
