# Launching the app

The home-screen app is opened many times a day, and iOS kills it in the background, so most opens
are cold: the page is fetched over the VPN, then its JavaScript is parsed, compiled and run before
the first frame. The hashed assets come from the HTTP cache (`Cache-Control: immutable`; there is
no service worker over plain HTTP, see [PWA.md](PWA.md)), so a launch costs little network but all
of that CPU every time. This page is about keeping that work to what the first screen needs: the
session list and the open transcript.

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

A lazy component renders nothing until its chunk is in, behind its own `Suspense`. Each one is
either an overlay (Settings, the modals, the floating editor) or fills a box its parent sizes (a
tab's pane, the docked editor's column, the terminal's frame), so nothing moves when it appears.

**Idle preload.** All of them but `Onboarding` are queued with `preload: 'idle'`. Three seconds
after the load event, `main.tsx` starts `preloadIdleComponents`, which fetches one chunk per idle
period (Safari has no `requestIdleCallback`, so a short timer there), each evaluating in a task
of its own. By the time a panel is opened its code is in memory, and it opens as it did when it
was part of the main chunk. A preload that fails is tried again when the component first renders.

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
