<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.svg">
  <img alt="CloudCLI-MobileUI: run Claude Code on your own computer and keep working with it from your phone" src="docs/assets/hero-light.svg" width="100%">
</picture>

<br>

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-b8793c?style=flat-square)](LICENSE)
[![Node.js 22+](https://img.shields.io/badge/node-22%2B-4f7a4a?style=flat-square)](https://nodejs.org)
[![Based on CloudCLI 1.37.11](https://img.shields.io/badge/based%20on-CloudCLI%201.37.11-6f726a?style=flat-square)](https://github.com/siteboon/claudecodeui)
[![Last commit](https://img.shields.io/github/last-commit/Aztech-Lab/CloudCLI-MobileUI?style=flat-square&color=6f726a)](https://github.com/Aztech-Lab/CloudCLI-MobileUI/commits/main)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-b8793c?style=flat-square)](CONTRIBUTING.md)

**[Getting started](#getting-started)** · **[Help wanted](#help-wanted)** · **[What's new](#whats-new)** · **[Deploy with an agent](AGENTS_DEPLOY.md)**

**New:** one-command setup that starts with your computer · the Aztecan skin, frosted glass over a starfield · keep talking while background work runs. [What's new ↓](#whats-new)

</div>

## What it is

CloudCLI-MobileUI is a mobile-focused edition of [CloudCLI](https://github.com/siteboon/claudecodeui), the open-source web interface for [Claude Code](https://docs.anthropic.com/en/docs/claude-code) made by Siteboon AI and its contributors. Everything CloudCLI does is here, and on top of it this edition adds the changes listed below for working from a phone. Claude Code keeps running on your workstation, with your files, your tools and your login, and you open the interface from any phone, tablet or laptop on your network. On an iPhone or Android phone you can add it to the home screen, and it behaves like an app.

You get the whole Claude Code session in your hand: the conversation, the files it is working on, git, and a terminal. You can read what the agent did while you were away, answer its questions, approve a tool, or start the next task.

> **Setting this up with an AI agent?** Point it at [AGENTS_DEPLOY.md](AGENTS_DEPLOY.md). It has the exact steps, checks and settings, written for agents.

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/how-it-works-dark.svg">
  <img alt="Your phone talks to CloudCLI-MobileUI on your workstation over your own network. CloudCLI-MobileUI runs Claude Code, which works on your project." src="docs/assets/how-it-works-light.svg" width="100%">
</picture>

The interface is a small Node.js server that runs on your workstation, right next to Claude Code. Your phone only talks to that server, over your home network or a VPN. Claude Code, your files and your login stay on the workstation, and conversations you started in the terminal show up in the interface too.

## Keep talking while Claude works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/parallel-dark.svg">
  <img alt="A timeline: a literature search and a test run keep working in the background while you keep sending messages; the main thread answers each one, Stop ends only the current reply, and the background work reports back when it is done." src="docs/assets/parallel-light.svg" width="100%">
</picture>

Start a literature search or a test run in the background and go on planning with Claude in the same conversation. Your messages never stop the work in the background, and when it finishes, Claude comes back and reports, just as in the official Claude Code app. (In CloudCLI, which this edition builds on, a new message stops background agents; this is one of the changes made here.)

| You want to | What happens |
|---|---|
| Say something while Claude is working | **Send** reaches Claude at its next step, within the same reply. **Queue** waits until the reply ends. |
| Interrupt the current step | **Send now** makes Claude read your message straight away; a running command or subagent moves to the background instead of being killed. |
| Take a long step off the main thread | **Move to background** on a running command or subagent card. |
| Stop | **Stop** ends only the current reply. **Stop all background work** ends the rest, and each task can be stopped on its own. |
| Change your mind | Withdraw a message Claude has not read yet. |
| Leave and come back | Reload the page or reconnect your phone: the background status and any missed output come back on their own. |
| Plan ahead | Scheduled and queued messages join the running conversation without interrupting it. |

Long, quiet jobs are not cut off after half an hour of silence, and if a server restart does end background work, the conversation says so.

## Why we built it

Long agent runs, such as a literature search, a test suite or a data-processing job, happen on a workstation, but the questions and decisions tend to come up when you are away from the desk. We wanted to keep working with the very same session from a phone, instead of waiting until we were back at the keyboard.

[CloudCLI](https://github.com/siteboon/claudecodeui) already provided a solid open-source web interface for Claude Code, and this project is built on its code. What we kept running into was the phone side of things: moving around on a small touch screen, scrolling long conversations, the iPhone home-screen app, very large projects, files that live outside the home folder, and background agents being stopped when we sent a new message. This project collects the changes that fix those.

It is an independent project and is not affiliated with the CloudCLI authors. If something goes wrong, please [open an issue here](https://github.com/Aztech-Lab/CloudCLI-MobileUI/issues) rather than upstream.

## What is different from CloudCLI

<table>
<tr>
<td width="50%" valign="top">

**Easier on a phone**

Swipe left and right anywhere on the screen to move between the chat, files, git and the terminal; swipe right from the chat to open the menu. Long conversations scroll smoothly, the iPhone home-screen app fills the whole screen, and your most recent conversations are one tap away when you open it.

</td>
<td width="50%" valign="top">

**Built for longer work**

The model picker lists exactly the models your Claude Code account offers. Projects with tens of thousands of files still show their file tree, and folders load when you open them. Files the agent mentions can be opened even when they live on another drive, as long as you allow that folder.

</td>
</tr>
<tr>
<td width="50%" valign="top">

**Your own look**

A skin setting changes how the whole interface looks. The default skin, BP Night, is true black with a rose accent and is dark only; "Original" is the stock CloudCLI look. OTSR takes its look from the [OTSR design](https://github.com/Aztech-Lab/OTSR): a quiet lab-white (or near-black) design with a copper accent and square edges, and you can tune its details, such as the dotted background, to taste. Aztecan takes its look from [aztecan.net](https://aztecan.net/): frosted glass over a starfield.

</td>
<td width="50%" valign="top">

**Keep talking while work runs**

Background agents and long commands keep running while you go on talking to the main conversation, and report back when they are done, the way the official Claude Code app behaves. Messages reach Claude mid-reply, Stop ends only the current reply, and nothing is lost when your phone reconnects. [More above](#keep-talking-while-claude-works).

</td>
</tr>
</table>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/skins-dark.svg">
  <img alt="The same conversation in the OTSR skin, light and dark, next to an open slot for a new skin" src="docs/assets/skins-light.svg" width="100%">
</picture>

<sub>The pictures in this README use the OTSR colors and shapes. OTSR design: <a href="https://github.com/Aztech-Lab/OTSR">github.com/Aztech-Lab/OTSR</a>.</sub>

## Getting started

You need a computer that stays on, with [Node.js](https://nodejs.org) 22 or newer and Claude Code installed and logged in. Then download this project and run its setup script: `scripts\server\setup.cmd` on Windows, `sh scripts/server/setup.sh` on macOS and Linux. It asks which port to use and which networks may connect, builds everything, starts the server in the background and starts it again whenever you log in. [AGENTS_DEPLOY.md](AGENTS_DEPLOY.md#setup) explains the details and the manual way; you can also hand that file to an AI agent and let it do the setup for you. Once it runs, **Settings → Server** shows its status and can restart or stop it.

When it is running, open `http://<your-computer's-address>:3001` in a browser. The first person to open it creates the one and only account, so do that yourself straight away. On an iPhone, open the page in Safari, tap **Share**, then **Add to Home Screen**.

## Please keep it private

Whoever logs in can do anything on that computer that you can. Use the interface only on your own network or through a VPN, never expose it directly to the internet, choose a strong password, and in the tool settings allow only the tools you actually need. [AGENTS_DEPLOY.md](AGENTS_DEPLOY.md#security) shows how to limit the port to your own network.

## Help wanted

This is a young, small project, and there is room to help whether or not you write code. Here is where things stand:

<table>
<tr>
<th width="33%" align="left">Now</th>
<th width="33%" align="left">Next</th>
<th width="34%" align="left">Ideas</th>
</tr>
<tr>
<td valign="top">

Background work now behaves like the official Claude Code app. Try it with your own long-running jobs and tell us where it still differs; reports from real phones help most.

</td>
<td valign="top">

Codex on the new app-server runtime (opt-in, see [AGENTS_DEPLOY.md](AGENTS_DEPLOY.md)): try steering, approvals, background commands and subagents with your own work and tell us what differs from the Codex app. Making it the default comes after that.

</td>
<td valign="top">

More skins · code colors that follow the skin · a tablet layout · translations · testing on Android

</td>
</tr>
</table>

Good places to start:

- **Design a skin.** A skin is mostly a set of CSS variables, plus a few optional signature rules and settings, so you can change the whole look without touching any component. [docs/fork/THEMING.md](docs/fork/THEMING.md) has a step-by-step checklist. The designs themselves live in [`themes/`](themes/) as packages that any project can apply.
- **Make code colors follow the skin.** Syntax highlighting in the chat, the code editor and the git graph still use fixed colors; THEMING.md lists where they live.
- **Translate.** Several languages are missing strings, including some that this project added for the home screen and the file tree. They live in `src/modules/i18n/locales`, with English as the reference.
- **Run the setup script on a Mac or a Linux machine.** `scripts/server/setup.sh` has so far been tested only on Windows; tell us whether it installs, starts at login (launchd or systemd) and stops cleanly on your system.
- **Try it on your phone and tell us what breaks.** Reports from Android phones and tablets are especially welcome, because most testing so far has been on iPhones.

### How a change gets in

```mermaid
gitGraph
   commit id: "upstream snapshot"
   commit id: "main today"
   branch your-change
   checkout your-change
   commit id: "your fix or feature"
   commit id: "tests pass"
   checkout main
   merge your-change id: "reviewed and merged"
   commit id: "listed in What's new"
```

Make one branch per change, starting from `main`, and open a pull request in this repository. The template asks what changed, why, and how you tested it. A maintainer reviews and merges it and writes it up under "What's new". [CONTRIBUTING.md](CONTRIBUTING.md) has the details, including how to set up a development copy.

## On top of CloudCLI-MobileUI

This branch is CloudCLI-MobileUI (based on CloudCLI 1.37.9) with a second fork ported onto it. What it adds:

- **CloudCLI 1.37.11.** Upstream's changes since 1.37.9, merged with this project's own.
- **Night, the default skin.** True black with one rose accent, dark only: with the "system" theme it is dark whatever the OS says. Web fonts load per skin, so Night makes no font request, and the page applies the skin and dark mode before React mounts, so it never flashes another look. See [docs/fork/THEMING.md](docs/fork/THEMING.md).
- **The reader keeps their place in the transcript** when older messages load, when the phone folds, unfolds or rotates, and across a hidden tab, in Safari too. Opened cards stay open when they scroll away and back. Text wraps the way Messages wraps it, with Chinese typography. See [docs/fork/TRANSCRIPT.md](docs/fork/TRANSCRIPT.md).
- **Thinking rows** show one line, as the CLI does: "Thought 14s" and the first line of the thinking.
- **Stop on agent and workflow cards.** It stops that task alone, through the same action as the background-tasks strip. An agent's narration renders as markdown.
- **Mobile fixes.**
  - The keyboard offset counts only while you type.
  - The safe areas clear the Dynamic Island in landscape and the home indicator.
  - A drag that scrolls a table to its end no longer switches tabs.
  - Hover styles appear only where a pointer can hover.
  - The app reconnects when you come back to it.
  - Running sessions are not polled while the page is hidden.
- **A collapsible background-tasks strip.** With two or more tasks running, it shows the newest one and a "3 running" toggle. See [docs/fork/background-tasks-strip.md](docs/fork/background-tasks-strip.md).
- **`HeldClaudeProcess`.** The Claude runtime's background work is split into one object per live CLI process, with an explicit turn state, plus modules for control requests, the prompt stream, SDK options and the token budget. See [docs/fork/BACKGROUND_WORK.md](docs/fork/BACKGROUND_WORK.md).
- **A project-folder check.** No provider starts in a folder that is missing, not a folder, or unreadable, for example a drive that is not mounted. The transcript names the folder instead of failing with "native binary not found".
- **Compression.** HTTP responses are sent with brotli or gzip, and chat messages over 1 KB with WebSocket permessage-deflate.
- **The upstream MobileUI work up to 1 December 2026,** merged onto this branch's look: a **Settings → MobileUI** tab (auto-expand thinking, the swipe gesture and home-screen recents switches, show gitignored files, and server switches for the Codex runtime, approval timeout, background work limit, file-tree limit and extra read-only folders), your messages using the full chat width on a phone, a Files tab that reuses its list when the server says nothing changed, Source Control that remembers its scroll position, and Claude Agent SDK 0.3.333. Skin and bubble stay under Appearance, the server's controls under Server, and the composer keeps this branch's one-row toolbar.
- **Smaller additions.**
  - The model pill names the effort a turn runs at.
  - A tap on the send-options button steers, and a hold opens its menu.
  - The app's name, icons and colours live in the repo.

## What's new

**26 November 2026**
- A second skin, Aztecan, takes its look from [aztecan.net](https://aztecan.net/): borderless frosted glass floating over a starfield that is different every time you open the app. A glass contrast setting (subtle, standard, strong, solid) keeps text easy to read, and the stars can be still or turned off ([#14](https://github.com/Aztech-Lab/CloudCLI-MobileUI/pull/14)).
- One setup script installs and runs the server on Windows, macOS and Linux, keeps it running in the background, and starts it again when you log in; on Windows the entry shows in Task Manager's startup apps, where you can turn it off. **Settings → Server** shows its status and can restart or stop it ([#15](https://github.com/Aztech-Lab/CloudCLI-MobileUI/pull/15)).
- The Files and Source Control tabs open instantly when you come back to them, with the same folders open and the same scroll position, and refresh quietly in the background ([#16](https://github.com/Aztech-Lab/CloudCLI-MobileUI/pull/16)).

**21 November 2026**
- The Codex model picker lists the models your Codex account actually offers, with each model's own effort levels, instead of a fixed list ([#13](https://github.com/Aztech-Lab/CloudCLI-MobileUI/pull/13)).

**20 November 2026**
- The Files tab no longer hides what `.gitignore` excludes: those files and folders show dimmed, and a toggle hides them.
- Codex conversations that use several folders (set up in the Codex app) keep all of them: the Files tab can switch between them, and Codex can still write to each one when you continue the conversation here.
- Codex can run on a long-lived app-server connection instead of one process per message, like the official Codex app. It is off by default; when turned on (`CLOUDCLI_CODEX_RUNTIME=appserver`), Codex conversations get the same mid-reply messages and "Send now" as Claude, approval and question cards (including "Allow anyway" after an automatic review declines), background commands and live subagent cards, Stop that ends only the current reply, and catch-up after a reload.

**16 November 2026**
- Links inside the app (About page, star badge, "report an issue", the sidebar) now lead to this project, the update prompt that would install the original package is off, and the About page credits the original CloudCLI ([#12](https://github.com/Aztech-Lab/CloudCLI-MobileUI/pull/12)).
- When background work finishes and Claude comes back to report, that reply behaves like any other: you can stop it or talk to it. After reloading the page or reconnecting your phone, the background status and any missed output come back on their own, and a conversation whose background work was ended by a server restart says so.
- Scheduled and queued messages no longer interrupt a reply or stop background work: they join the running session when it is free, and the queued-message card says how and when each message will be sent.
- A message you send while the agent is working now reaches it at its next step instead of waiting for the reply to end. "Send now" has it read your message straight away, moving a running command or subagent to the background; running tool cards have a "Move to background" button; and a message the agent has not read yet can be withdrawn.
- You can keep talking to the main conversation while background agents and long commands run: a new message no longer stops them, Stop ends only the current reply, a "Stop all background work" button ends the rest, and quiet long-running tasks are no longer cut off after 30 minutes ([#1](https://github.com/Aztech-Lab/CloudCLI-MobileUI/pull/1)).
- Updated to CloudCLI 1.37.9: the Claude model picker also offers pinned model versions, and pressing Escape in a rename box or menu no longer stops the running reply.
- The agent's replies now sit in a bubble of their own, like your messages, so a conversation reads as a back-and-forth ([#8](https://github.com/Aztech-Lab/CloudCLI-MobileUI/pull/8)). Under Settings › Appearance you can choose a solid bubble, a translucent one, or none ([#9](https://github.com/Aztech-Lab/CloudCLI-MobileUI/pull/9)).
- Codex chats have a new mode, "Approve for me": Codex's own reviewer decides on routine approvals, as in the Codex app. And when a conversation is still open in the Codex app, which lets only one program write to it at a time, CloudCLI now says so instead of showing a generic failure ([#11](https://github.com/Aztech-Lab/CloudCLI-MobileUI/pull/11)).

**15 November 2026**
- Codex chats use Codex 0.169, so newer models such as gpt-6.1-sol work from CloudCLI. This is ahead of the version upstream CloudCLI pins ([#7](https://github.com/Aztech-Lab/CloudCLI-MobileUI/pull/7)).
- A Codex conversation that you edited in CloudCLI and then continued in the Codex app no longer disappears from the sidebar ([#6](https://github.com/Aztech-Lab/CloudCLI-MobileUI/pull/6)).
- On Windows, a folder that was opened both as `E:\…` and `e:\…` now shows up as one project with all its sessions, instead of two. Nothing is rewritten: each session keeps running in the folder it was recorded with ([#5](https://github.com/Aztech-Lab/CloudCLI-MobileUI/pull/5)).
- The header stays on one line at every width: wide screens show the full conversation title instead of cutting it short, and phones no longer stack the title above the tabs.
- The OTSR skin now uses the exact colors of the original design: the real copper and secondary text, black labels on copper and green buttons in dark mode, and a soft shadow under floating panels ([#4](https://github.com/Aztech-Lab/CloudCLI-MobileUI/pull/4)).
- The OTSR design is now also a reusable package in [`themes/otsr`](themes/otsr/), and the theming guide describes the skin system as it really works ([#2](https://github.com/Aztech-Lab/CloudCLI-MobileUI/pull/2), [#3](https://github.com/Aztech-Lab/CloudCLI-MobileUI/pull/3)).
- Skins now have their own settings. For OTSR you can choose how strong the dotted background is, and switch the cut corners, monospaced labels and square status dots on or off. The dotted background is softer by default.

**14 November 2026**
- New skin setting, with the OTSR skin in light and dark.
- Behind the scenes, the interface was prepared for skins; nothing changed visually.
- The home screen shows your recent conversations and projects.
- Swipe between tabs anywhere on the screen; the terminal tab moved to the end.
- Long conversations no longer stutter when you scroll up on a phone.
- The iPhone home-screen app no longer leaves an empty strip at the bottom.
- The model picker shows the models your account actually has.
- Large projects and files outside the home folder can be browsed and opened.
- First release, based on CloudCLI 1.37.8.

## License and credits

CloudCLI-MobileUI is free software under the [GNU AGPL v3](LICENSE) or later. If you run a modified version for other people, the license asks you to share its source with them.

Most of this software is the work of the [CloudCLI](https://github.com/siteboon/claudecodeui) authors, Siteboon AI B.V. and its contributors: the chat, the file browser, git, the terminal, the provider integrations, plugins and much more. Thank you. This repository adds the mobile-focused changes described above; those changes and their ongoing maintenance are by [Aztech Labs](https://github.com/Aztech-Lab). See [NOTICE](NOTICE) for the copyright notices.

Guides for contributors and maintainers: [CONTRIBUTING.md](CONTRIBUTING.md), [docs/fork/SESSION-GUIDE.md](docs/fork/SESSION-GUIDE.md) and [docs/fork/MAINTAINING.md](docs/fork/MAINTAINING.md).
