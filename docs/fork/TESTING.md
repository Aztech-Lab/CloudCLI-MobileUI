# Tests

Two suites, two runners:

```bash
npm test                          # server: node:test through tsx, every server/**/*.test.{ts,js}
npm run test:server -- <files>    # server: only the files for the area you changed
npx vitest run                    # client: every src/**/*.test.{ts,tsx}
npx vitest run --project node     # client: only the plain-Node files
```

## Server suite (`node:test`)

`node --test` runs each file in its own child process and reads that child's report from its
stdout as binary, v8-serialized messages. Node 22's parent-side parser assumes that whatever
follows a complete message in the same read is the next message. When a log line shares a read
with the end of a message, which happens whenever the runner is busy (a full run, a loaded
machine), the line is decoded as a message header. A line whose third byte is 0x80 or above, which
is any line that starts with an emoji, gives a negative length, and the whole file fails with
`Unable to deserialize cloned data due to invalid or unsupported version`. Run alone, the same file
passes, because each write then arrives in its own read.

So stdout belongs to the runner. `test:server` preloads `server/shared/tests/console-to-stderr.ts`
into every test process, which points the console at stderr; the runner prints stderr lines under
the test that wrote them, as before. Code under test that writes to `process.stdout` directly
would break the channel the same way; the only such code is the browser-use MCP server, which runs
as its own process.

## Client suite (Vitest)

`vitest.config.ts` defines two projects, and the file name picks one:

| File | Project | Environment | Setup |
|---|---|---|---|
| `*.test.ts` | `node` | plain Node | none |
| `*.test.tsx` | `dom` | jsdom | `vitest.setup.ts` (Testing Library cleanup, `matchMedia`) |
| `*.dom.test.ts` | `dom` | jsdom | same |

The rule for a new test: pure logic is a `.test.ts`. A test that renders, uses a hook through
`renderHook`, or touches `window`, `document`, `localStorage` or another browser API is a
`.test.tsx` (if it has JSX) or a `.dom.test.ts`. A DOM test left in a plain `.test.ts` fails at
once with `localStorage is not defined` or `document is not defined`; rename it, do not add a
DOM shim to the node project.

Isolation is unchanged: Vitest's default `forks` pool with `isolate: true`, so every test file
runs in a fresh process, and `restoreMocks` restores spies after each test.

### Where the time goes

Measured in a `systemd-run` scope with one CPU (`CPUQuota=100%`), 4 GB and no swap; 241 files,
1803 tests. The first row is the last full run before the split; the ext4 rows use a copy of the
same `node_modules` on the system disk:

| Run | Duration | environment | setup | collect | prepare | tests |
|---|---|---|---|---|---|---|
| everything in jsdom, `node_modules` on the NTFS drive | 2168 s | 1304 s | 261 s | 333 s | 96 s | 89 s |
| node/dom split, NTFS drive | 1976 s | 1151 s | 229 s | 325 s | 98 s | 90 s |
| everything in jsdom, `node_modules` on ext4 | 542 s | 167 s | 55 s | 144 s | 31 s | 89 s |
| node/dom split, ext4 | 514 s | 143 s | 48 s | 148 s | 30 s | 89 s |

The phase columns are Vitest's own sums across workers. The tests themselves take 89 s; the rest
is loading modules into each file's fresh process, and on the NTFS drive that is almost all
waiting on the filesystem, not CPU:

- `require('jsdom')` in plain Node takes 5.6 s with `node_modules` on
  `/media/xinli38/Elements` (ntfs-3g, a FUSE mount) and 0.55 s on the ext4 system disk. Under
  `strace` it makes 15,358 `statx` calls, 10,160 of them failed lookups from Node's module
  resolution; they spend 5.06 s at about 330 µs each, while the process uses 0.7 s of CPU.
  Failed lookups are not cached on this mount, and one single-threaded ntfs-3g daemon serves every worker, so more
  workers or a bigger CPU quota barely help.
- Testing Library (the setup phase) costs about 1.1 s per jsdom file for the same reason.

So the split saves about 9% on the NTFS drive and 5% on ext4, and the drive is the factor of four.
Keeping `node_modules` on a local disk is a machine decision, outside this repository. On
2026-12-01 the clone moved to the ext4 system disk (`~/code/CloudCLI-MobileUI`). There, under the
same one-CPU limit, `npx vitest run` takes 513 s instead of 1948 s, and `npm test` takes 337 s
instead of 537 s. Keep the clone off NTFS and exFAT drives.

With two CPUs instead of one, the split takes 1853 s on the NTFS drive and 350 s on ext4.

### Options considered and rejected

- **`vmForks` pool** (one worker process per CPU, a fresh VM context per file, so jsdom loads
  once per worker): 587 s on the NTFS drive, but it is not the same suite. Four files failed
  with "values have same structure but are not reference-equal" (objects crossing the context
  boundary), `tailwindOutput.test.ts` cannot patch `require` inside a context, two workers ran out
  of heap and took their files with them, and `process.env` and native modules are shared between
  the files of a worker.
- **`threads` pool**: the same time as `forks` on the NTFS drive (the cost is the filesystem, which
  threads share just as processes do).
- **`isolate: false`** (not measured): one process for many files would load jsdom once, but module
  state, React and Testing Library would leak between files.
- **`deps.optimizer.web`** (esbuild prebundles React, Testing Library, lucide and i18n): setup fell
  by about 0.6 s per file, but jsdom, the big cost, is loaded by Vitest itself and cannot be
  prebundled, and the prebundled `react-dom/server` broke `transcriptExport.test.tsx`.
