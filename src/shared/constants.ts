import {
  Bell,
  Bot,
  GitBranch,
  Info,
  KeyRound,
  ListChecks,
  MonitorPlay,
  Palette,
  Plug,
  Smartphone, // [local] Settings > MobileUI
} from 'lucide-react';
import type { ComponentType } from 'react';

import type { FileStatusCode, LLMProvider, McpProvider, McpScope, McpTransport, SettingsMainTab } from '@/shared/types';
import type { UserPreferenceKey } from '@/shared/userSettings';

/** The four buckets the git changes view sorts working-tree files into. */
type GitStatusFileGroup = 'modified' | 'added' | 'deleted' | 'untracked';

//----------------- BRANDING ------------

/**
 * [local] The app's name: the sidebar wordmark and the browser tab title. The
 * static copies (index.html's <title> and apple-mobile-web-app-title,
 * public/manifest.json's name and short_name) are checked against it by
 * src/shared/tests/branding.test.ts.
 */
export const APP_NAME = '996血汗工厂';

/**
 * Font stack used to render the CloudCLI wordmark consistently wherever the brand name
 * appears as text. Apply it inline so the wordmark does not inherit a themed font.
 */
export const CLOUDCLI_WORDMARK_FONT_FAMILY =
  'ui-sans-serif, system-ui, sans-serif, Apple Color Emoji, Segoe UI Emoji, Segoe UI Symbol, Noto Color Emoji';

// ---------------------------

//----------------- PROJECT LINKS ------------ [local]

/*
 * Every outbound link about the app itself lives here, so this build never sends
 * its users to the original project for support. Links about third-party plugins
 * or tools stay next to the code that uses them.
 */

/** GitHub owner and repository of this build (CloudCLI-MobileUI). */
export const PROJECT_REPO_OWNER = 'Aztech-Lab';
export const PROJECT_REPO_NAME = 'CloudCLI-MobileUI';
export const PROJECT_REPO_URL = `https://github.com/${PROJECT_REPO_OWNER}/${PROJECT_REPO_NAME}`;
export const PROJECT_ISSUES_URL = `${PROJECT_REPO_URL}/issues`;
export const PROJECT_NEW_ISSUE_URL = `${PROJECT_ISSUES_URL}/new`;
/** This build publishes no GitHub releases, so "what changed" is the main branch history. */
export const PROJECT_CHANGES_URL = `${PROJECT_REPO_URL}/commits/main`;

/**
 * The original CloudCLI repository by Siteboon AI B.V. Use it only for the
 * attribution (credit) link in Settings > About, never as a support link.
 */
export const UPSTREAM_REPO_URL = 'https://github.com/siteboon/claudecodeui';

/*
 * The original project's community and hosted service. This build has no
 * equivalent, so they stay hidden while SHOW_UPSTREAM_COMMUNITY_AND_HOSTED_LINKS
 * is false.
 */
export const UPSTREAM_DISCORD_URL = 'https://discord.gg/buxwujPNRE';
export const UPSTREAM_WEBSITE_URL = 'https://cloudcli.ai';
export const UPSTREAM_PLUGIN_DOCS_URL = 'https://cloudcli.ai/docs/plugin-overview';
/** Only reachable on the hosted platform build (IS_PLATFORM), which this fork does not ship. */
export const UPSTREAM_PLATFORM_DASHBOARD_URL = 'https://cloudcli.ai/dashboard';

/**
 * [local] Shows the original project's Discord, website, docs and CloudCLI
 * Hosted / Pro promotion cards. Off: users of this build would otherwise take
 * our problems to the original authors or buy a service this build is not.
 */
export const SHOW_UPSTREAM_COMMUNITY_AND_HOSTED_LINKS = false;

/**
 * [local] Checks GitHub for a newer release and offers the one-click "update now"
 * flow. Off: this build has no releases of its own, and the update flow runs
 * `npm install -g @cloudcli-ai/cloudcli@latest` (or `git pull` in the install
 * directory), which would replace this build with the original package. Builds
 * are deployed by their maintainer instead.
 */
export const SHOW_UPDATE_PROMPT = false;

// ---------------------------

//----------------- APPLICATION VERSION ------------

/**
 * Version of the installed package, baked into the client bundle at build time.
 * Compare it with the version reported by `/health` to detect a package that was
 * updated without restarting the server. Empty outside a Vite build (for example
 * under the `tsx` test runner), where no build-time value is injected.
 */
export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '';

// ---------------------------

//----------------- SETTINGS NAVIGATION ------------

/** Shape of one entry in `SETTINGS_MAIN_TABS`; only that constant needs it. */
type SettingsMainTabMeta = {
  id: SettingsMainTab;
  label: string;
  keywords: string;
  icon: ComponentType<{ className?: string }>;
};

/**
 * The ordered list of top-level settings tabs. The settings sidebar renders it directly and
 * the command palette turns each entry into an "open settings" command, so both stay in sync.
 */
export const SETTINGS_MAIN_TABS: SettingsMainTabMeta[] = [
  { id: 'agents', label: 'Agents', keywords: 'agents subagents claude code', icon: Bot },
  { id: 'appearance', label: 'Appearance', keywords: 'appearance theme dark light language', icon: Palette },
  { id: 'git', label: 'Git', keywords: 'git github commits', icon: GitBranch },
  { id: 'api', label: 'API Tokens', keywords: 'api tokens auth keys', icon: KeyRound },
  { id: 'tasks', label: 'Tasks', keywords: 'tasks taskmaster', icon: ListChecks },
  { id: 'browser', label: 'Browser', keywords: 'browser playwright chromium automation', icon: MonitorPlay },
  { id: 'notifications', label: 'Notifications', keywords: 'notifications alerts push', icon: Bell },
  { id: 'plugins', label: 'Plugins', keywords: 'plugins extensions integrations', icon: Plug },
  // [local] Settings > MobileUI
  { id: 'mobileui', label: 'MobileUI', keywords: 'mobileui thinking swipe phone recents gitignored codex approval background', icon: Smartphone },
  { id: 'about', label: 'About', keywords: 'about version info', icon: Info },
];

// ---------------------------

//----------------- CHAT REASONING EFFORT ------------

/**
 * Sentinel effort value meaning "use whatever the model defaults to". The composer's model
 * menu renders it as the first choice and the provider state treats it as "no explicit effort".
 */
export const DEFAULT_EFFORT_VALUE = 'default';

// ---------------------------

//----------------- FILE UPLOAD LIMITS ------------

/** Largest single file the upload endpoint accepts, in megabytes. Source of truth for the two derived limits below. */
export const MAX_FILE_UPLOAD_SIZE_MB = 200;

/** `MAX_FILE_UPLOAD_SIZE_MB` in bytes, for comparing against `File.size` before uploading. */
export const MAX_FILE_UPLOAD_SIZE_BYTES = MAX_FILE_UPLOAD_SIZE_MB * 1024 * 1024;

/** Human-readable form of the size limit, shown in the file tree header and in upload errors. */
export const MAX_FILE_UPLOAD_SIZE_LABEL = `${MAX_FILE_UPLOAD_SIZE_MB}MB`;

// ---------------------------

//----------------- CHAT ATTACHMENT LIMITS ------------

/** Most files the chat composer holds at once; the composer refuses the rest and names them in its rejection notice. */
export const MAX_CHAT_ATTACHMENT_COUNT = 10;

/** Largest single chat attachment, in megabytes. Source of truth for the byte limit below and for the size shown in the rejection notice. */
export const MAX_CHAT_ATTACHMENT_SIZE_MB = 10;

/** `MAX_CHAT_ATTACHMENT_SIZE_MB` in bytes, for comparing against `File.size` when a file is attached. */
export const MAX_CHAT_ATTACHMENT_SIZE_BYTES = MAX_CHAT_ATTACHMENT_SIZE_MB * 1024 * 1024;

// ---------------------------

//----------------- GIT CHANGE GROUPS ------------

/** Shape of one entry in `FILE_STATUS_GROUPS`; only that constant needs it. */
type GitStatusGroupEntry = {
  key: GitStatusFileGroup;
  status: FileStatusCode;
};

/**
 * The order in which the git changes view groups files, and the status code each group holds.
 * Both the change list and the status-grouping helper iterate it so the two stay aligned.
 */
export const FILE_STATUS_GROUPS: GitStatusGroupEntry[] = [
  { key: 'modified', status: 'M' },
  { key: 'added', status: 'A' },
  { key: 'deleted', status: 'D' },
  { key: 'untracked', status: 'U' },
];

// ---------------------------

//----------------- MCP SERVER CAPABILITIES ------------

/** Display name for each provider that can host MCP servers, used in headings and buttons. */
export const MCP_PROVIDER_NAMES: Record<McpProvider, string> = {
  claude: 'Claude',
  cursor: 'Cursor',
  codex: 'Codex',
  opencode: 'OpenCode',
};

/** Scopes each provider can install an MCP server into; drives the scope selector and validation. */
export const MCP_SUPPORTED_SCOPES: Record<McpProvider, McpScope[]> = {
  claude: ['user', 'project', 'local'],
  cursor: ['user', 'project'],
  codex: ['user', 'project'],
  opencode: ['user', 'project'],
};

/** Transports each provider can talk to an MCP server over; drives the transport selector and validation. */
export const MCP_SUPPORTED_TRANSPORTS: Record<McpProvider, McpTransport[]> = {
  claude: ['stdio', 'http', 'sse'],
  cursor: ['stdio', 'http'],
  codex: ['stdio', 'http'],
  opencode: ['stdio', 'http'],
};

/** Transports offered when configuring a global (provider-agnostic) MCP server. */
export const MCP_GLOBAL_SUPPORTED_TRANSPORTS: McpTransport[] = ['stdio', 'http'];

/**
 * Tool name the backend gives an MCP server's request for input ("elicitation") when it
 * forwards it as a permission request. The permission banner draws it with the elicitation
 * panel, and the composer steps aside while one is open, as it does for a question.
 */
export const MCP_ELICITATION_TOOL_NAME = 'McpElicitation';

/** Whether a provider honours an MCP server's working-directory setting; the form hides the field when it does not. */
export const MCP_SUPPORTS_WORKING_DIRECTORY: Record<McpProvider, boolean> = {
  claude: false,
  cursor: false,
  codex: true,
  opencode: false,
};

// ---------------------------

//----------------- QUICK SETTINGS PANEL ROWS ------------

/**
 * Class list for one row in the quick settings panel. Shared so plain rows and the clickable
 * toggle row (which appends `cursor-pointer`) stay visually identical.
 */
export const SETTING_ROW_CLASS =
  'flex items-center justify-between p-3 rounded-lg bg-muted/60 hover:bg-accent transition-colors border border-transparent hover:border-border';

// ---------------------------

//----------------- TERMINAL TIMING ------------

/**
 * Delay before the terminal is measured and fitted after it is attached. Gives the browser one
 * layout pass so the initial fit and the resize message sent to the backend use real dimensions.
 */
export const TERMINAL_INIT_DELAY_MS = 100;

// ---------------------------

//----------------- CODE EDITOR DISPLAY SETTINGS ------------

/**
 * The four localStorage keys the code-editor display settings used to live
 * under, kept only so `userSettings` can migrate an existing install onto the
 * stored `codeEditorSettings` preference. Nothing writes them any more.
 */
export const CODE_EDITOR_STORAGE_KEYS = {
  wordWrap: 'codeEditorWordWrap',
  showMinimap: 'codeEditorShowMinimap',
  lineNumbers: 'codeEditorLineNumbers',
  fontSize: 'codeEditorFontSize',
} as const;

/**
 * Values applied when a code-editor setting has never been written. These are
 * the editor's own historical defaults; the settings dialog used to carry its
 * own copy with a different fontSize, so merely opening it rewrote the user's
 * editor font.
 */
export const CODE_EDITOR_DEFAULTS = {
  wordWrap: false,
  showMinimap: true,
  lineNumbers: true,
  fontSize: '12',
} as const;


// ---------------------------

//----------------- PROVIDER TOOL SETTINGS STORAGE ------------

/**
 * Per-provider preference key holding that provider's tool-permission
 * settings, sent with every `chat.send`.
 *
 * `opencode` intentionally maps to its own key even though no settings UI
 * writes it yet: without the entry the lookup would fall through to Claude's
 * key and OpenCode sessions would silently inherit Claude's `skipPermissions`.
 */
export const PROVIDER_PERMISSION_PREFERENCE_KEYS: Record<LLMProvider, UserPreferenceKey> = {
  claude: 'claudePermissions',
  cursor: 'cursorPermissions',
  codex: 'codexPermissions',
  opencode: 'opencodePermissions',
};

// ---------------------------

//----------------- KEYBOARD ESCAPE LAYERS ------------

/**
 * Matches an open layer that dismisses itself on Escape: a menu, a modal
 * dialog, or any overlay marked with `data-escape-layer`. Page-wide Escape
 * handlers (closing the code editor, stopping a running chat turn) check for it
 * with `document.querySelector` and step aside while one is open, so dismissing
 * the layer is all that Escape does.
 */
export const ESCAPE_LAYER_SELECTOR = '[data-escape-layer], [aria-modal="true"], [role="menu"]';
