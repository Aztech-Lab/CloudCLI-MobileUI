# Attachment uploads

How a file attached in the chat composer reaches the server, and why a send never waits on it
silently. `[local]`: this replaces upstream's upload-at-send.

## The bug this replaces

Upstream uploaded the attachments when send was tapped: `submitMessage` called
`uploadAttachmentFiles`, one `fetch` with no timeout and no progress, and only then showed the
message. `handleSubmit` holds a per-chat lock until `submitMessage` returns and ignores every
further tap, so while the upload ran the send button looked enabled and did nothing.

On the phone, over the VPN, that upload sometimes never finished. A socket that iOS froze while the
app was in the background, or a half-open VPN connection, carries no bytes and reports no error.
The production log shows healthy uploads in 240–350 ms, one in 5.3 s, and three that hung for
317–323 s before ending as `attachment_upload_aborted` plus `attachment_upload_failed` (500).
Those 317–323 s are Node's own `server.requestTimeout` (300 s, checked every
`connectionsCheckingInterval`, 30 s): nothing in CloudCLI noticed the stall on either side.

## Design

```
attach ─▶ AttachmentUploads.sync(files)            (one store per composer)
            │ per file: queued → preparing → uploading(progress) → uploaded(descriptor)
            │                                   └─ stall/network/5xx ─▶ retry once ─▶ failed
            ▼
          prepareAttachment(file)   downscale large photos (once per file)
          xhrAttachmentTransport    one POST /api/assets/files per file, progress events
send ───▶ AttachmentUploads.whenUploaded(files)    usually already settled
```

| Piece | File | Role |
|---|---|---|
| `AttachmentUploads` | `src/modules/chat/attachments/attachmentUploads.ts` | The store: one upload per attached file, its state, the stall watchdog, the retry, the concurrency limit. No DOM, no React; the transport and the preparation step are injected. |
| `xhrAttachmentTransport` | `src/modules/chat/attachments/xhrAttachmentTransport.ts` | One file, one `XMLHttpRequest`, with upload progress. Validates the response (a trust boundary) and returns an outcome; it never throws. |
| `prepareAttachment` | `src/modules/chat/attachments/prepareAttachment.ts` | Downscales large photos before upload. The decision (`planDownscale`) is a pure function. |
| `useAttachmentUploadStore`, `useAttachmentUpload`, ... | `src/modules/chat/attachments/useAttachmentUploads.ts` | React bindings: the store kept in step with the attachment list and the resume events, and `useSyncExternalStore` selectors, so progress re-renders one chip or the ring, not the chat. |
| `UploadRing` | `src/modules/chat/attachments/UploadRing.tsx` | The progress ring, drawn in `currentColor`. |
| `ComposerAttachment`, `UploadWaitRing`, `AttachmentUploadNotice` | `src/modules/chat/composer/` | The chip's ring and tap-to-retry, the send key's ring, the one-line failure notice. |
| `abortableDiskStorage` | `server/modules/assets/abortable-disk-storage.ts` | The server's multer storage: an upload that ends mid-file leaves no partial file and no hung request. |

### One upload per file, started on attach

`useComposerAttachments` calls `uploads.sync(attachedFiles)` whenever the list changes:

- a new file starts uploading at once;
- a file that left the list while still unfinished (removed with ×, cleared by a slash command)
  has its request aborted and its entry dropped;
- a finished upload moves out of the live set into a `WeakMap<File, descriptor>`. A file that
  comes back to the composer later (an unread steer withdrawn, a refused send restored) reuses its
  descriptor instead of uploading again, and the cache dies with the `File`.

Each file is its own request, so each has its own progress, abort and retry. The server route
already takes 1–10 files per request.

### State per file

```ts
type AttachmentUploadState =
  | { status: 'uploading'; progress: number | null }   // null: queued or being prepared
  | { status: 'uploaded'; descriptor: unknown }
  | { status: 'failed'; reason: 'stalled' | 'network' | 'server'; detail: string | null };
```

State objects are immutable and replaced on change, so `useSyncExternalStore` re-renders only the
chip whose state changed.

### Send waits on the uploads, visibly

`submitMessage` asks `uploads.whenUploaded(files)` for the descriptors instead of uploading. It
resolves at once when every file is uploaded (the usual case: the upload finished while the
message was typed). Otherwise:

- the send key shows a progress ring over all the files being sent (`aria-busy`), and each
  thumbnail shows its own ring. A tap meanwhile still does nothing new: the per-chat lock in
  `handleSubmit` stays, but the wait is visible.
- a failed upload is restarted by the send (tapping send means "do it"), with the same retry
  policy.
- if an upload fails, `whenUploaded` rejects, `submitMessage` returns, and the lock is released in
  `handleSubmit`'s `finally`. The text and the files stay in the composer; the chip shows the
  failure with tap-to-retry, and a one-line notice under the chips says why. The transcript gets no
  error row: the problem and its fix are both in the composer.
- removing a file during the wait rejects the wait as cancelled; the send stops and the text stays.

Every wait therefore ends, bounded by the stall rules below. The lock can never outlive a failed or
aborted upload.

### Stall detection

An attempt is aborted when it shows no progress for `STALL_MS` = **20 s**:

- healthy uploads take 240–350 ms, the slowest seen took 5.3 s, and none of the stalled ones ever
  recovered;
- TCP retransmits with a backoff of about 1, 2, 4, 8 s, so 20 s without a byte moving means four or
  five lost retransmissions: the connection is dead for practical purposes;
- waking a phone's radio takes a few seconds, well inside the window.

Browsers report upload progress as bytes are handed to the socket, not as they are acknowledged.
For a small file the whole body can fit in the socket buffer, so progress jumps to 100 % at once and
the real transfer happens while we wait for the response. Once every byte is handed over, the
window is therefore `STALL_MS + total / 32 KiB/s`, a floor rate of a poor 3G link: a 1 MB photo gets
52 s for the response. Before the last byte, the 20 s window restarts on every progress event, so a
slow upload that keeps moving is never cut.

A stalled attempt, a network error or a 5xx is retried once, on a fresh request. A second failure,
or any 4xx (a deterministic refusal such as "too large"), marks the file failed.

At most two files upload at a time. Browsers allow six connections per host and queue the rest
without progress events; a queued request must not look stalled. Preparing (downscaling) also runs
inside the slot, so ten 12 MP photos are not decoded at once.

### Resume from the background

iOS freezes the page and its sockets in the background; a request in flight usually comes back
dead. On `visibilitychange` to visible and on `pageshow`, every upload with a request in flight is
aborted and restarted on a fresh request. That restart does not count as a failed attempt.

### Downscaling large photos

The Claude API downsizes any image whose long edge is over about 1568 px, so sending a 12 MP phone
photo over the VPN wastes most of its bytes. `prepareAttachment`:

- considers JPEG, PNG, HEIC and HEIF only; GIF (animation), WebP, SVG and every non-image file go
  as they are;
- never decodes a file of 512 KiB or less: it costs little to send, and a screenshot is not worth
  re-encoding;
- decodes through an `<img>`, which applies the EXIF orientation in Safari and Chrome, so the pixels
  drawn are already upright and the output needs no orientation tag. A file the browser cannot
  decode goes as it is;
- leaves an image whose long edge is at most 2048 px unchanged;
- otherwise draws it at a long edge of 2048 px with high-quality smoothing and encodes JPEG at
  0.9, or PNG when a PNG has transparent pixels;
- keeps the original when the result is not smaller.

2048 px leaves headroom above the API's 1568 px, so the API still does the final resize.

### The composer's thumbnail

The 80 px chip used to show the attached file itself. Safari then repainted the chip from the
full picture (a 12 MP photo, a Retina screenshot) every time the composer repainted, which is on
every keystroke, and WebKit decodes a large picture asynchronously: the frame painted meanwhile
had no picture, so the chip blinked with each letter typed. `attachmentThumbnail` draws the chip's
picture once instead: the centred square that `object-cover` shows, at the chip's size in device
pixels (80 × devicePixelRatio, capped at 3x), as a PNG of a few dozen KB. `decodeImage` is shared
with the downscale above, so the thumbnail is upright too. A GIF (it may be animated), an SVG, a
picture no bigger than the chip and a format the browser cannot decode are shown as they are. The
original gets an object URL only while the lightbox shows it.

### What it looks like

No new colours. The ring is drawn in `currentColor`: the send key's ink on its fill (BP Night's
near-black on pink, the stock theme's primary foreground), and the foreground over a dimmed
thumbnail. The thumbnail's ring fades in only if the upload is still running after 300 ms
(`animate-upload-reveal`), so a quick upload never flashes it. A failed chip gets a red hairline and
a retry glyph; the notice uses the app's error-text colours (`text-red-600 dark:text-red-400`,
which BP Night maps to its own red). The stock dark `--destructive` is a fill colour and reads at
2:1 as text, so it is not used for text.

### Server

`createAssetUploadMiddleware` sets an idle timeout on the request (`UPLOAD_IDLE_TIMEOUT_MS` =
60 s). Node emits it only while the body is still arriving, so it fires when no byte has arrived for
60 s; a slow upload that keeps sending never trips it. The request is destroyed and the log shows `attachment_upload_stalled` with `UPLOAD_STALLED` (408). The value
is three times the client's stall window, so the client always gives up first and retries on a fresh
connection; the server's timeout only frees the socket and the partial file, instead of holding
them for Node's 300 s.

`multer.diskStorage` could not clean up after a request that ended mid-file: it pipes the file into
a write stream and waits for it to finish, and nothing ends either stream, so multer never called
back, the descriptor stayed open and the partial file stayed in `~/.cloudcli/assets`. Every client
abort did that, and the client now aborts on purpose (remove, stall, resume). The routes store
through `abortableDiskStorage` instead: an unfinished request destroys the file stream, the pipeline
closes the write stream, the partial file is removed, and multer reports the request's error.

## Tests

- `src/modules/chat/tests/attachmentUploads.test.ts`: the state machine with a scripted transport
  and fake timers (attach → progress → uploaded; stall → retry → failed; remove → abort; resume →
  restart; the response window after the last byte; 4xx not retried; concurrency; descriptor
  reuse; a throwing preparation still ends in a failure).
- `src/modules/chat/tests/xhrAttachmentTransport.dom.test.ts`: what one request sends, and how each
  way it can end becomes an outcome.
- `src/modules/chat/tests/prepareAttachment.test.ts`: the downscale decision.
- `src/modules/chat/tests/composerUploadWait.dom.test.ts`: the upload starts on attach; a send waits
  visibly and ignores taps meanwhile; a failed upload ends the send and releases the lock; removing
  the file ends the wait.
- `src/modules/chat/tests/chatComposerSendMenu.test.tsx`: the busy send key and the failed chip.
- `server/modules/assets/tests/upload.middleware.test.ts`: a stalled body is cut after the idle
  timeout and leaves no partial file; a client that goes away mid-file leaves none either; a slow
  body that keeps moving is not cut.

The composer tests that fake the server through `fetch` install
`src/modules/chat/tests/fixtures/fetchBackedXhr.ts`, which routes `XMLHttpRequest` to the stubbed
`fetch`.

Checked end to end on the built app in the smoke sandbox (synthetic data, 466×678, touch):

- a 4.6 MB, 4032×3024 JPEG with EXIF orientation 6, attached over a 150 KiB/s uplink, was stored as
  a 1536×2048 JPEG (upright, 3.8× smaller; the synthetic photo is noise, so the bytes only shrink
  with the pixels), and sent 9.3 s after attaching. The send key and the thumbnail drew the ring
  meanwhile, and a second tap sent nothing extra;
- with every upload request held by the browser, a `pageshow` restarted the request in flight, the
  stall was detected after 20.0 s, the retry stalled after another 20.0 s, the chip showed the
  failure, the send key was free and the text stayed; once the requests went through, tap-to-retry
  uploaded the file and send worked.
