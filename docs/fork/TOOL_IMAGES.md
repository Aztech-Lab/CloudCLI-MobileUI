# Tool images

Status: built, 2026-12-16 (branch `wip/tool-images`). See "As built" for where it differs from
the design.

When the agent looks at a picture (a `Read` of a screenshot, a browser or computer-use tool that
returns a screenshot), you should see the same picture in the transcript. Today you see nothing.

## Why nothing shows today

The picture is not lost. Claude Code stores a tool's result as content blocks, and an image is a
base64 `image` block (`{ type: 'image', source: { type: 'base64', media_type, data } }`) inside
the `tool_result`, in the transcript JSONL and on the live SDK stream alike.

CloudCLI then drops it:

- `ClaudeSessionsProvider.normalizeMessage` turns a non-string `tool_result` content into
  `JSON.stringify(content)`, and `truncateOutput` caps that at 40,000 characters. A screenshot
  becomes 40 KB of base64 text with an omission note.
- `Read`'s result is `hidden: true` in `toolConfigs.ts`, so even that text never draws.

The terminal CLI cannot draw images at all, so it prints a placeholder; that is the terminal, not
the SDK. Your own image attachments already show on your bubble: they come through a different
path (`imageAttachments` on user rows, `ChatMessageImages`).

## Design

One rule: **base64 never leaves the server.** An image becomes a small file once, and every row
that shows it carries only its name.

1. **Extract, in the one normalizer.** `normalizeMessage` is the single place both history and the
   live stream turn Claude rows into `NormalizedMessage`s (the live runtime calls it through
   `provider-runtime.service`). For a `tool_result` whose content is an array, it splits the
   blocks: text blocks join into `content` as before; each base64 `image` block becomes an entry
   of a new `toolResult.images: ChatImage[]`.
2. **Store by content.** A small store (`server/shared/tool-images.ts`) writes each image once to
   the existing global assets folder as `tool-<sha256>.<ext>` (`~/.cloudcli/assets`, the folder
   your uploads already use) and returns that name. The hash makes it idempotent: reloading a
   session, or the same screenshot seen twice, writes nothing new. An in-memory set of known
   hashes skips even the `stat` after the first sight. Media types are the four the Messages API
   accepts; anything else is not stored.
3. **Serve with what exists.** `GET /api/assets/images/:filename` already serves files directly in
   that folder, with auth. No new route.
4. **Draw.** A tool row with `toolResult.images` shows them under its activity line without a tap:
   thumbnails at most 160px tall, the night family's continuous corners, a tap opens the existing
   `ImageLightbox`. This holds for `Read` too, whose text result stays hidden. Images load lazily
   (`loading="lazy"`), so a long session fetches only what scrolls into view.

What this costs: one SHA-256 per image per normalize (about 2 ms for a 1 MB screenshot, on bytes
the JSON parse has already paid for), and a copy of each distinct image on disk. What it saves:
up to 40 KB of base64 text per image row in every payload and in the client's memory.

## As built

- **Server.** `ToolImageStore.split` (`server/shared/tool-images.ts`) is called from both places
  in `claude-sessions.provider.ts` that build a tool result: the row normalizer (live and
  history) and the history step that attaches a result to its `tool_use`. Non-image blocks stay
  as they were (`JSON.stringify`); a result that was only pictures becomes `''`. Files are written
  to a `.incoming` name and renamed, so a reader never sees half a file.
- **Caching.** The assets route marks `tool-*` files `Cache-Control: private, max-age=31536000,
  immutable`: the name is the content's hash, so a file under one name never changes.
- **Collapsed run.** The activity line shows the run's pictures in order, each once
  (`transcriptTurns.collectImages`), under the line, without a tap. Opened, each picture sits
  under the tool row that returned it instead.
- **Thumbnails** are 120px tall (not 160): two fit side by side on a 466px Duo screen. A picture
  keeps its box while it loads and says "Image unavailable" if the server no longer has it.
- **Loading.** The client fetches each picture with auth as a blob (`useChatImageSrc`, shared
  with your own attachments), so `loading="lazy"` does not apply; laziness comes from the
  transcript's row virtualization, which unmounts rows far off screen.
- **Empty text row.** A result that was only pictures has no text, so `shouldHideToolResult`
  hides its result row; errors always show.

## Scope

- Claude sessions, history and live. Codex, Cursor and OpenCode keep their current rendering;
  each can feed the same `toolResult.images` from its own reader later.
- Images the agent links in markdown already show (`MarkdownImage`, through the project files
  route) and do not change.
- No cleanup in v1: the files are a cache of what the transcripts hold. If the folder grows past
  a size worth caring about, an LRU sweep by access time can follow.

## Verification

- Unit (done): the store writes once per hash and rejects unknown media types
  (`server/shared/tests/tool-images.test.ts`); a Claude transcript with an image result reaches
  the client as a stored name with no base64 (`claude-tool-images.test.ts`); the thumbnail, its
  failed state, the lightbox, and the hidden empty row (`toolImages.test.tsx`); a run's pictures
  in order and each once (`transcriptTurns.test.ts`).
- Sandbox (done): a synthetic transcript with a `Read` of a PNG and an MCP screenshot result,
  opened at 466×678 and desktop: collapsed run, opened run, lightbox.
- Live (not yet): the live stream goes through the same `normalizeMessage`, but no test replays
  a running turn with an image result; check it on the first real screenshot after deploy.
