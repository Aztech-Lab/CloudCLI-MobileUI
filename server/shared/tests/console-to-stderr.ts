// Preloaded into every `npm test` process (see the "test" script in package.json).
//
// `node --test` runs each test file in a child process and uses that child's
// stdout as a binary channel: every report event is a v8-serialized message
// (header ff 0f, a 4-byte length, the payload). Free text on the same stdout is
// tolerated only when it arrives in its own read. Node 22's parent-side parser
// assumes that whatever follows a complete message is the next message, so when
// a log line shares a read with the end of a message (which happens whenever
// the runner is busy, i.e. in a full run), the line is decoded as a header.
// A line whose third byte is >= 0x80, which is any line that starts with an
// emoji such as the server's "🔄 Cloning repository", yields a negative length,
// and the whole file fails with "Unable to deserialize cloned data due to
// invalid or unsupported version".
//
// So stdout stays the runner's channel and the console writes to stderr. The
// runner still prints stderr line by line under the test that produced it.
import { Console } from 'node:console';

globalThis.console = new Console({ stdout: process.stderr, stderr: process.stderr });
