# Launching the app

The home-screen app is opened many times a day, and iOS kills it in the background, so most opens
are cold: the page is fetched over the VPN, then its JavaScript is parsed, compiled and run before
the first frame. The hashed assets come from the HTTP cache (`Cache-Control: immutable`; there is
no service worker over plain HTTP, see [PWA.md](PWA.md)), so a launch costs little network but all
of that CPU every time. This page is about keeping that work to what the first screen needs: the
session list and the open transcript.

## What a launch costs

Measured on the built app in an isolated sandbox (the smoke check's pattern, synthetic data:
three projects, about thirty sessions, a 160-turn transcript), headless Chrome at 466×678 with
4× and 6× CPU throttling to stand in for the phone, five runs each, medians. "Warm" is the
phone's usual case: the assets in the HTTP cache, no service worker.

| 4× CPU, warm | before | after |
| --- | --- | --- |
| JavaScript on the first screen | 4.66 MB (1.40 MB gzip), 4 files | 1.88 MB (0.56 MB gzip), 2 files |
| Main chunk evaluation (one long task) | 1,225 ms | 774 ms |
| First contentful paint | 2,620 ms | 1,704 ms |
| Session list shown | 3,897 ms | 3,017 ms |
| Transcript shown | 4,725 ms | 3,854 ms |

At 6× the same changes take first paint from 3,088 to 2,188 ms and the transcript from 6,538 to
5,246 ms. Most of what remains before the transcript is React rendering the workspace and the
transcript, style recalculation (about 650 ms at 4×, spread over many selectors) and the main
chunk itself: the chat module, KaTeX, the Prism grammars and the markdown pipeline.

**2026-12-09: KaTeX and Prism out of the main chunk.** Measured with `scripts/smoke/perf.mjs`
(cold load of a session, no HTTP cache, 4× CPU, medians of 5, two interleaved rounds):

| 4× CPU, cold | before | after |
| --- | --- | --- |
| JavaScript on the first screen (raw) | 1,883 KB | 1,427 KB |
| Main chunk (raw / gzip) | 1,718 / 512 KB | 1,261 / 373 KB |
| First contentful paint | 696–720 ms | 500–524 ms |
| Script time to the transcript | 1,040–1,187 ms | 955–1,013 ms |
| Transcript shown | 2,058–2,229 ms | 1,971–1,987 ms |

What is left in the main chunk is app code the first screen renders (the chat module 444 KB:
transcript, tool renderers, hooks, composer) and the markdown pipeline.

## Languages

English is bundled, because it is the fallback for every missing key. Every other language is one
chunk (`locale-<code>`, grouped in `vite.config.js`), fetched only when it becomes the language,
through a small i18next backend in `src/modules/i18n/config.ts`. `main.tsx` mounts the app once
`i18nReady` resolves, so the first frame is already in the saved language: at once for English,
after one chunk for any other. The namespaces are the files in `locales/en`, so a new namespace is
registered by adding its file.

## Panels load on demand

Everything that is not on the first screen is a chunk of its own. A module exports its heavy
component from its `index.ts` through `lazyComponent` (`src/shared/lazyComponent.tsx`), so the
module's own code decides how it loads and its callers do not change:

| Export | Brings along |
| --- | --- |
| `Shell` (`modules/shell`) | xterm and its addons |
| `CodeEditor`, inside `EditorSidebar` (`modules/code-editor`) | CodeMirror, its languages, merge view and minimap |
| `TaskMasterPanel` (`modules/task-master`) | the PRD editor (CodeMirror again, shared) |
| `Settings` (`modules/settings`) | the MCP, skills and provider-login pages |
| `FileTree`, `GitPanel`, `BrowserUsePanel`, `ProjectCreationWizard`, `VersionUpgradeModal` | their own code (JSZip with the file tree) |
| `Onboarding` | shown once, before the app; fetched only then |
| `MarkdownPreview` (`modules/code-editor`) | KaTeX and Prism for the editor's preview |
| `HighlightedCode` (`chat/transcript/markdownChunks.ts`) | Prism and its grammars; until it is in, a code block shows its text plain in the same box (`PlainCode`) |

KaTeX's plugins and stylesheet (`chat/transcript/mathPlugins.ts`) are not a component: Markdown
asks `useMathPlugins` for them the first time a message has a `$$`, and renders the delimiters as
text until they arrive. The transcript export renders to static markup, which cannot wait for a
chunk, so it awaits `loadMarkdownChunks()` first; a lazy component whose chunk is in renders the
component itself in an instance mounted after that (React.lazy would suspend once even then).

A lazy component renders nothing until its chunk is in, behind its own `Suspense`. Each one is
either an overlay (Settings, the modals, the floating editor) or fills a box its parent sizes (a
tab's pane, the docked editor's column, the terminal's frame), so nothing moves when it appears.

**Idle preload.** All of them but `Onboarding` are queued with `preload: 'idle'`. Three seconds
after the load event, `main.tsx` starts `preloadIdleComponents`, which fetches one chunk per idle
period (Safari has no `requestIdleCallback`, so a short timer there), each evaluating in a task
of its own. By the time a panel is opened its code is in memory, and it opens as it did when it
was part of the main chunk. A preload that fails is tried again when the component first renders.
Measured, the panels open as fast as before or faster (the terminal in about 280 ms at 4× instead
of 470); the preload itself is about 550 ms of long tasks at 4× after the transcript has shown,
the longest about 180 ms.

**Manual chunks.** Only `vendor-react` and the languages are grouped by hand. CodeMirror and xterm
used to be manual vendor chunks; a manual chunk also takes in the shared dependencies of what it
lists, and those two had captured the JSX runtime's interop and Babel's helpers, which every
component imports, so the CodeMirror chunk was on every page whether or not an editor opened.
Left to Rollup, they split along the dynamic imports above.

**Keeping it that way.** After `vite build`, `dist/index.html` must `modulepreload` only
`vendor-react`. A new static import of a lazy module's internals (rather than its index), or a
new heavy component exported statically from an index, puts its code back on the first screen;
the build's chunk list shows it in `index-*.js`.

## The launch's requests

Over the VPN every round trip that waits on the one before it is paid on each launch. Before the
workspace can mount, `AuthProvider` asks whether setup is needed (`/api/auth/status`), then, with a
stored token, for the user (`/api/auth/user`) and their onboarding state
(`/api/user/onboarding-status`). The last two are independent reads with the same token and go
out together; the status check stays first, because a fresh install with a stale token must land
on the setup form, not on a "session expired" error.

Once the workspace is up, every piece of data the first screen reads is requested once. Each one
has a single owner, and an effect that fetches is keyed by the value it actually sends, never by
the object that carries it. That matters because the selected project is handed back as a new
object while the launch is still under way: its TaskMaster details land a few hundred milliseconds
after the project list, and every effect that listed `selectedProject` used to run again then.

| Data | Owner | What used to ask twice |
| --- | --- | --- |
| The open session's first page | the session load effect in `useChatSessionState`, keyed by session and project id | the new project object re-ran it while the first page was still loading, which the effect took for "not loaded yet"; a load in flight now counts as the load. The `chat.subscribe` frame went out twice for the same reason |
| Slash commands and Claude skills | `useProjectSlashCommands`, keyed by the workspace path | the new project object |
| The provider capability matrix | `shared/hooks/useProviderCapabilities` (module cache, one shared request) | the chat composer kept a second copy with its own request |
| Pinned sessions | `SessionPinsProvider` | it refreshed on every new projects array; now only when a project comes, goes or is renamed, or one of its session lists changes, and the launch's first list is a baseline (the sidebar passes `null` until it has loaded) |
| The project's file list | the `@` dropdown in `useFileMentions` | it was read on every launch for a dropdown that may never open; it is now read when the dropdown opens, as it already was on every later opening |

Measured the same way as above (4× CPU, warm, opening the 160-turn session, until 6 s after the
transcript shows), a launch makes 30 API requests instead of 36 and sends one `chat.subscribe`
instead of two. The time to the transcript did not move beyond the run-to-run spread (about
±150 ms on the shared test machine): the transcript appears about 700 ms after its one page
arrives, which is React rendering it, and the second read used to land inside that time. What
the change saves is the work around it: six round trips over the VPN, the server's side of each,
and a second replacement of the transcript with the same rows.

The refresh on resume (`visibilitychange`), the chat's refresh after `complete`, on reconnect and
on an external change are unchanged. The project's TaskMaster details are still read both by the
workspace (for the sidebar) and by the TaskMaster context.

## Nothing polls while the app sits open

A phone mostly shows an open session and waits. That used to cost 18 requests a minute, each one
waking the radio, almost always for the same answer: the running-sessions list every 5 s and the
pins every 10 s. Both are pushed now, so an idle minute makes no request at all (measured in the
sandbox: 18 before, 0 after; a launch reads each list once instead of three and two times).

- **Running sessions.** `running-sessions-broadcast.service.ts` computes the list on the server
  every 5 s while a client is connected (as the clients' polls used to make it do) and pushes it
  as `running_sessions` only when what runs changed (a run's `lastSeq` alone is no change). It has
  to look rather than listen, because the list includes sessions run under the Claude CLI outside
  CloudCLI, found by scanning processes. `SessionProtectionProvider` applies the pushed list and
  reads it itself only on start, when the page is shown again (a phone freezes a hidden page and
  its socket) and on `websocket_reconnected`, when a change may have gone by unheard.
- **Pins.** The pin route broadcasts `pins_changed` (no pins in it: they are per user) and
  `SessionPinsProvider` reads its own pins on that frame, on resume and on reconnect.
- **A queued message's card** still reconciles with the server every 5 s while it waits to be
  sent, but only while the page is shown.

## The open session's first page

A launch straight into a session (`/session/<id>`: a reload, a PWA resume) used to ask for the
transcript's first page last: after `/api/auth/status`, then `/api/auth/user`, then the project
list and the session, then the workspace's first render. Over the VPN that is four round trips in
a row before the one that matters. Measured in the sandbox at 4× CPU with 150 ms of added
latency, the page request went out at about 1.47 s and the transcript showed at about 2.3 s.

`main.tsx` now calls `prefetchLaunchHistoryPage()` (`modules/chat/utils/launchHistoryPage.ts`)
as soon as the app's code has run, alongside the first auth read. It sends the stored token, and
only one that is there and not expired (`hasUsableStoredAuthToken`, which unlike
`getStoredAuthToken` does not end the session over an expired one: that stays the auth context's
call). It does not act on the answer's auth headers either: the status check still decides what
a rejected token means. The session store's first history read takes the response
(`takeLaunchHistoryPage`) when it is for the same session and the first page, at most 15 s old;
anything else discards it, and the first read ends the prefetch either way.

**The page can predate the subscription.** The socket subscribes once the workspace is up, and a
reloaded page subscribes with `lastSeq` 0, which replays the current turn only. A turn that ended
between the prefetch and the subscription is in neither. So the store records when a page was
*requested* (`fetchedAt`), and when the first page predates its load the session state asks for
the latest page once (`requestLatestMessages`), after the rows are on screen. That is one cheap
read (the server serves pages from its transcript cache) off the critical path.

**Measured** in the sandbox, a 1,800-row synthetic session, 150 ms added latency, medians of three
reloads (the older-page read-ahead of TRANSCRIPT.md measured in the same runs, reading upward
500 px every 120 ms):

| | 1× CPU before | 1× CPU after | 4× CPU before | 4× CPU after |
| --- | --- | --- | --- | --- |
| First-page request goes out | 673 ms | 77 ms | 1,280 ms | 340 ms |
| Transcript shown | 1,314 ms | 1,008 ms | 2,048 ms | 1,946 ms |
| Wait at the top for an older page | 254 ms | 103 ms | 436 ms | 254 ms |

At 4× the workspace's own render still decides when the transcript shows, so the earlier page
gains little there; at 1×, closer to a current iPhone, the round trips were the critical path.

## After a deploy

Asset names carry a content hash and a deploy replaces the whole set, so a page that was opened
before it asks for chunks the server no longer has the first time it needs one (a panel whose
idle preload had not run yet, another language, Mermaid, the export), and the 404 would trip the
error boundary. `shared/staleChunkReload.ts`, registered in `main.tsx`, reloads the page once
instead, onto the new index.html and its new names.

Every dynamic import in the build goes through Vite's preload helper, which dispatches
`vite:preloadError` on the window when the chunk itself, or a stylesheet or chunk it needs, fails
to load. The module calls `preventDefault` (the helper then resolves the import to `undefined`
instead of throwing; `lazyComponent` keeps such a component waiting, rendering nothing, so the
error boundary does not flash while the page unloads) and reloads. The attempt is stamped in
`sessionStorage`, which lasts as long as the tab and survives the reload: a second failure within
ten seconds of it is let through to the error boundary as before, so a server that is down or a
chunk that is really missing cannot turn into a reload loop. A failed idle preload reloads too:
right after launch is the cheapest moment to move onto the new build.
