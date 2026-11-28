# The home-screen app

How CloudCLI behaves when added to an iPhone's home screen ("Add to Home Screen", `display: standalone`).
It is served over plain HTTP on a VPN, so there is no service worker and no push: everything below is plain
HTML, CSS and app state.

## Cold launch returns to where the user was

iOS kills a home-screen app in the background and relaunches it at the manifest's `start_url`, `/`, the home
screen. The workspace remembers where it was, per device, in localStorage
(`src/modules/project-workspace/utils/workspaceResume.ts`):

- **The tab** (`activeTab`, the key it always had): `useProjectsState` starts on it.
- **The open session** (`workspace-last-session`): opening a session remembers it; going from a session to the
  home screen (New session, deleting the open session, picking a project) forgets it. A page that starts at
  `/` writes nothing, so a launch never erases what it is about to restore.

`hooks/useLaunchResume.ts` reads, on the first render, how the page load began, and once the project list has
loaded asks the pure `resolveLaunchSession` whether to go back. It does only when all hold:

| Condition | Why |
| --- | --- |
| the page loaded at `/` | any other path is a deep link, and wins |
| `display-mode: standalone` (or `navigator.standalone`) | in a browser tab `/` stays the home screen |
| the session is in the loaded project list | a deleted or archived session leaves the app on the home screen |
| the user has not opened something while the list loaded | their choice wins |

It then navigates to `/session/<id>` with `replace`, so Back does not return to an empty home screen. The
transcript opens at the bottom, as for any session opened from the list; there is no stored scroll position.

## No whole-app rubber band

`html` and `body` have `overscroll-behavior: none` (`src/index.css`, every skin): the page never bounces, so a
pull past the end of a list cannot drag the app and show the backdrop. Every pane scroller has
`overscroll-behavior: contain` and bounces on its own: `ScrollArea` (sidebar list, file tree), Settings and its
agent pages, Quick settings, the Git views, the editor, Tasks, plugin tabs, modals with a scrolling body; the
transcript (`.chat-messages-pane`) and xterm's viewport get it from `index.css`, because their markup belongs to
other modules. Height-capped scrollers nested in a pane (tool output, diffs, menus) are left alone, so a gesture
that starts at their end still scrolls the pane, as before. CSS only: no script touches scrolling.

## Long-press on chrome pops nothing

On a touch screen (`pointer: coarse`), `src/index.css` sets `-webkit-touch-callout: none` and `user-select: none`
on app chrome only: buttons and other controls (`role` button, tab, tablist, menuitem, option), `header`, `nav`,
the sidebar (`[data-surface="sidebar"]`), the composer's toolbar (`[data-slot="prompt-input-footer"]`) and the
background-tasks strip (`[data-slot="bg-tasks"]`). Fields (`input`, `textarea`, `select`, editable content) get
their selection and callout back even inside chrome. Message bodies, code blocks and file contents are outside
every chrome selector and stay selectable; `src/shared/tests/touchChromeSelection.test.ts` pins both lists. It is
one rule set for every skin; a mouse keeps the old behaviour.
