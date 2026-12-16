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
- **Thumbnails, not files, in the transcript.** `GET /api/assets/thumbnails/:filename`
  (`server/modules/assets/services/thumbnails.service.ts`) serves a WebP copy that fits 320×960,
  made with sharp the first time it is asked for and kept in `assets/thumbnails/`; pictures asked
  for at once are each made once. A screenshot of 370 KB becomes about 22 KB. The full file is
  fetched only when a picture is opened, and let go on close. sharp moved from devDependencies
  to dependencies for this.
- **One download per picture per page.** Every API request is `cache: 'no-store'`, so the
  browser cache cannot help. `ThumbnailUrls` (`hooks/useToolThumbnail.ts`) keeps one object URL
  per picture name, shared by every row that shows it, the 200 most recently used (about 5 MB);
  a row scrolled away and back draws its picture in its first frame with no request.
- **Collapsed run: a glimpse.** The activity line shows the run's pictures in order, each once
  (`transcriptTurns.collectImages`), as one line of 72px tiles that never wraps, at most four:
  past that, three and "+N", which opens the run. Folded pictures are not loaded. Opened, each
  picture sits under the tool row that returned it, 120px tall.
- **Lightbox.** Opens at once on the thumbnail, sized to the box the full picture will fill, and
  sharpens in place when the full file arrives (about 0.2 s for a 370 KB screenshot locally).
- **Placeholders.** A picture keeps its box while it loads and says "Image unavailable" if the
  server no longer has it. Laziness comes from the transcript's row virtualization, which
  unmounts rows far off screen.
- **Empty text row.** A result that was only pictures has no text, so `shouldHideToolResult`
  hides its result row; errors always show.

### Measured

A synthetic session of 30 screenshots (1568×980 PNG, 11 MB in all, 6 runs of 5), opened on a
466×678 phone, scrolled to the end and back, then one picture opened
(scratch harness, `scripts/smoke` sandbox):

| | full files in the transcript | thumbnails |
|---|---|---|
| downloaded on open | 6.6 MB, 18 requests | 0.44 MB, 20 requests |
| downloaded after scrolling down and back | 18 MB, 53 requests (pictures again on every remount) | nothing more |
| decoded bitmaps of the pictures on screen | 92 MB | 12 MB |
| opening one picture | — | 0.37 MB, 1 request |
| extra disk | — | 0.43 MB for 20 thumbnails |

The first open of a session whose thumbnails do not exist yet makes them: about 0.2 s more before
the first pictures show, once per picture ever.

## Scope

- Claude sessions, history and live. Codex, Cursor and OpenCode keep their current rendering;
  each can feed the same `toolResult.images` from its own reader later.
- Images the agent links in markdown already show (`MarkdownImage`, through the project files
  route) and do not change.
- No cleanup in v1: the files and their thumbnails are a cache of what the transcripts hold. If
  the folder grows past a size worth caring about, an LRU sweep by access time can follow.
- Your own attachments on your bubble still load the full file for their 112px tile; they can
  use the same thumbnail route when that matters.

## Verification

- Unit (done): the store writes once per hash and rejects unknown media types
  (`server/shared/tests/tool-images.test.ts`); a Claude transcript with an image result reaches
  the client as a stored name with no base64 (`claude-tool-images.test.ts`); thumbnails fit the
  box, are made once, never enlarge, and refuse bad names, missing and broken files
  (`thumbnails.service.test.ts`); the transcript loads only thumbnails, the full file on open,
  "+N" folding, the shared URL cache's eviction, and the hidden empty row (`toolImages.test.tsx`);
  a run's pictures in order and each once (`transcriptTurns.test.ts`).
- Sandbox (done): a synthetic transcript with a `Read` of a PNG and an MCP screenshot result,
  opened at 466×678 and desktop: collapsed run, opened run, lightbox.
- Live (not yet): the live stream goes through the same `normalizeMessage`, but no test replays
  a running turn with an image result; check it on the first real screenshot after deploy.
