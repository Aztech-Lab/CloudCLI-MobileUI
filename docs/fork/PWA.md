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
