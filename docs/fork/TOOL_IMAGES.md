# Tool images

Status: built, 2026-12-16 (branch `wip/tool-images`), in two passes. Pass 1 draws the pictures
from thumbnails ("Design", "As built"); pass 2 stops base64 at the parse ("Pass 2"). The names in
"Design" are pass 1's; pass 2 renamed the store, the files and the hook.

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

Current names; where pass 2 changed a pass 1 behaviour, the bullet says so.

- **Server.** `TranscriptImageStore.split` (`server/shared/transcript-images.ts`) is called from
  both places in `claude-sessions.provider.ts` that build a tool result: the row normalizer (live
  and history) and the history step that attaches a result to its `tool_use`. Non-image blocks
  stay as they were (`JSON.stringify`); a result that was only pictures becomes `''`. Files are
  written to a `.incoming` name and renamed, so a reader never sees half a file.
- **Thumbnails, not files, in the transcript.** `GET /api/assets/thumbnails/:filename`
  (`server/shared/image-thumbnails.ts`) serves a WebP copy that fits 320×960, kept in
  `assets/thumbnails/`; pictures asked for at once are each made once. A screenshot of 370 KB
  becomes about 22 KB. The full file is fetched only when a picture is opened, and let go on
  close. sharp moved from devDependencies to dependencies for this. (Pass 1 made a thumbnail
  when it was first asked for; pass 2 makes it when the picture is stored.)
- **One download per picture per page.** `ThumbnailUrls` (`hooks/useImageThumbnail.ts`) keeps
  one object URL per picture name, shared by every row that shows it, the 200 most recently used
  (about 5 MB); a row scrolled away and back draws its picture in its first frame with no
  request. (Pass 1 stopped there, every API request being `no-store`; pass 2 lets the browser
  cache keep them across reloads.)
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

## Pass 2: base64 stops at the parse

Status: built, 2026-12-16. Design below, then "Pass 2 as built" and its measurements.

What pass 1 still pays, measured on the same 30-screenshot session (28 MB transcript, since
Claude Code keeps a `Read` picture's base64 twice: in the `tool_result` and in
`toolUseResult.file.base64`):

- **Server heap.** The transcript row cache (`AppendOnlyJsonlRows`, kept so a live session is
  parsed only as far as it grew) holds the parsed rows whole: 26 MB of base64 stays on the heap
  per image-heavy session, up to the cache's 128 MB budget, while the history it serves is 11 KB.
- **Your own pictures.** A picture you attach goes to the SDK as a base64 block, and the history
  reader sends it back as a `data:` URL: every open of the session ships each of your screenshots
  whole, the history cache holds them, and the bubble decodes them at full size for a 112px tile.
- **Hashing.** SHA-256 of the base64 text costs 41 ms per 15 MB on this machine (no SHA
  extensions); SHA-1 costs 19 ms. The hash only names files for dedupe, so SHA-1 is enough.
- **First view of a new picture.** Its thumbnail is made when the client first asks: the first
  open waits for sharp.
- **Reload.** Every API request is `no-store`, so reopening the app downloads every thumbnail
  again, though a picture's name is its content and never changes.
- **Layout.** The client learns a picture's width only when its thumbnail arrives, so tiles
  settle sideways and the lightbox guesses its box.

The rule pass 2 holds to: **an image block is a file name from the moment its row is parsed.**
Nothing downstream (the row cache, the history cache, the payload, the client) ever sees base64.

1. **One store for every picture in a transcript** (`server/shared/transcript-images.ts`,
   replacing `tool-images.ts`). `withStoredImages(row)` returns the row with each base64 image
   block, in a prompt or inside a `tool_result`, replaced by
   `{ type: 'image', source: { type: 'stored', path, width, height } }`, and `toolUseResult`'s
   `file.base64` dropped. The row object is new only where something changed; rows without
   pictures come back as they were. Names are `img-<sha1>.<ext>`.
2. **Called where rows enter.** The row cache takes a `prepare` step (replacing `accept`), so
   history rows are stored as they are parsed and kept without base64; `normalizeMessage` calls
   it too, for live rows, and finds nothing left to do on a cached row.
3. **Sizes travel with names.** Width and height come from the picture's header (PNG, GIF, WebP,
   JPEG), read from a decoded prefix of the base64, and ride on every `{ path, width, height }`.
   Tiles and the lightbox take their final size before any byte arrives.
4. **Thumbnails made when the picture is.** Writing a new picture queues its thumbnail
   (`server/shared/image-thumbnails.ts`, moved out of the assets module so the store can use
   it). Two at a time, one libvips thread each, so a burst never takes the machine; a request
   for a picture still queued moves it to the front.
5. **The browser keeps them.** A content-addressed file (`img-*`) is served `private,
   max-age=31536000, immutable`, and the client fetches thumbnails and full pictures with the
   browser cache on (`fetchImmutable`, which reads no auth headers, so a cached response can
   never replay a stale token: the reason the rest of the API is `no-store`). A reload costs no
   picture downloads.
6. **Your bubble too.** A user row's pictures become the same `{ path, width, height }`; the
   bubble draws their thumbnail and opens the full file on a tap, as tool pictures do.

### Pass 2 as built

- **One tile for every stored picture.** `StoredImage` (`transcript/StoredImage.tsx`) draws a
  stored name from its thumbnail at a fixed height and the width its size gives, and opens
  `ImageLightbox` (now its own file, with a `size` prop). `ToolImages` and `ChatMessageImages`
  both use it; a picture you have just attached, before any reload, is still an upload path and
  loads whole as before.
- **Background work cannot take the server down.** The store queues a thumbnail through
  `ImageThumbnails.prepare`, which nobody awaits: a disk error there is logged, and the route
  makes it again when it is drawn. The route itself runs under `asyncHandler`, so the same error
  on a request is a 500, not an unhandled rejection (Express 4 does not catch those).
- **No `stat` per request, and queue order is call order.** `ImageThumbnails` lists its folder
  once, on first use, into the set of thumbnails it has; every call waits on that one listing, so
  jobs queue in the order they were asked for. Pass 1 checked the disk per call, so under load
  jobs queued in whatever order those checks returned.
- **Tests clean up after the queue.** `settled()` resolves when the work `prepare` started is
  done; tests that store pictures under a fixture HOME wait for it before removing the folder.

### Pass 2 measured

The same 30-screenshot session. Server figures from a scratch profile that reads the transcript
through `ClaudeSessionsProvider.fetchHistory` (code paths warmed on a tiny transcript first; heap
after a full GC); browser figures from the pass 1 harness, with a reload and layout-shift
observer added, run against builds of both passes.

| | pass 1 | pass 2 |
|---|---|---|
| server heap held after a history read | 26.1–28.5 MB | 1.2–5.9 MB (code and GC noise; the rows hold no picture data) |
| history read, server restarted, files on disk | 117–123 ms | 99–117 ms |
| of which inside the image store | 40 ms | 24 ms |
| all 30 thumbnails on disk, first read of the session | only the 20 asked for, as they were asked | 0.7 s after the read began, none asked for |
| layout shift caused by pictures, on open | 0.055 | 0 |
| layout shift of the whole page, on open | 0.058 | 0.003 |
| open to pictures drawn | 1.58 s | 1.25 s |
| reload: thumbnails downloaded | 0.44 MB, 20 requests | 0 MB, 20 from the browser cache |
| reload to pictures drawn | 1.03 s | 0.90 s |
| history payload | 19 kB, no base64 | 19 kB, no base64 |

Unchanged, as expected: what opening one picture costs (0.37 MB, sharp after 0.22 s), what
scrolling costs (nothing past the first open), and decoded bitmaps (12 MB).

## Scope

- Claude sessions, history and live. Codex, Cursor and OpenCode keep their current rendering;
  each can feed the same `toolResult.images` from its own reader later.
- Images the agent links in markdown already show (`MarkdownImage`, through the project files
  route) and do not change.
- No cleanup in v1: the files and their thumbnails are a cache of what the transcripts hold. If
  the folder grows past a size worth caring about, an LRU sweep by access time can follow.
- A picture you have just attached loads whole on your bubble until the session is read back from
  its transcript; from then on it is a stored name and draws its thumbnail.

## Verification

- Unit (done): the store names files by hash, writes each once, reads sizes from PNG, JPEG, GIF
  and WebP headers, replaces pictures in prompts, tool results and MCP `tool_use_result`s, and
  hands back an untouched row as the same object (`server/shared/tests/transcript-images.test.ts`);
  the row cache decides what to keep of a row once, as it reads it (`append-only-jsonl.test.ts`);
  a Claude transcript's pictures, a tool's or yours, reach the client as stored names with sizes,
  the rows kept for the next read hold no base64, and a stored picture's thumbnail is made without
  being asked for (`claude-tool-images.test.ts`, `provider-attachment-history.test.ts`);
  thumbnails fit the box, are made once, never enlarge, say missing or broken, queue a waited-for
  picture first, and a disk error fails a request but is only logged ahead of time
  (`image-thumbnails.test.ts`); hashed names are kept for good, everything else and every error
  is not (`assets.routes.test.ts`); tiles take their width from the size before loading, your
  bubble draws stored pictures from thumbnails, and the transcript loads the full file only on
  open, folds with "+N", evicts from the shared URL cache, and hides the empty row
  (`toolImages.test.tsx`); a run's pictures in order and each once (`transcriptTurns.test.ts`).
- Sandbox (done): a synthetic transcript with your picture on a prompt, a `Read` of a PNG and an
  MCP screenshot result, opened at 466×678 and desktop: collapsed run, opened run, lightbox.
- Live (not yet): the live stream goes through the same `normalizeMessage`, but no test replays
  a running turn with an image result; check it on the first real screenshot after deploy.
