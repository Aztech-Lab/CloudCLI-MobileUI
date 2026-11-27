import {
  appendFilesInputTag,
  buildClaudeUserContent,
  normalizeImageDescriptors
} from '@/shared/image-attachments.js';

/**
 * Builds the SDK user messages for one turn.
 *
 * Always returns SDKUserMessage records rather than a bare string: a string
 * prompt makes the SDK flag the query as single-turn and close stdin the moment
 * the turn's `result` arrives, which kills the CLI's background tasks. Plain
 * text turns carry string content; turns with image attachments carry the
 * prompt text plus one base64 `image` block per attachment (read from the
 * global `~/.cloudcli/assets` folder).
 *
 * @param {string} command - User prompt
 * @param {Array} images - Image descriptors ({ path, name?, mimeType? })
 * @param {Array} files - Non-image attachment descriptors
 * @param {string} cwd - Project working directory attachment paths resolve against
 * @returns {Promise<Array<Object>>} SDKUserMessage records for the turn
 */
export async function buildPromptMessages(command: string, images: unknown, files: unknown, cwd: string) {
  const promptWithFiles = appendFilesInputTag(command, files);
  const content = normalizeImageDescriptors(images).length === 0
    ? promptWithFiles
    : await buildClaudeUserContent(promptWithFiles, images, cwd);

  return [{
    type: 'user',
    message: {
      role: 'user',
      content
    },
    parent_tool_use_id: null,
    timestamp: new Date().toISOString()
  }];
}

/**
 * Wraps prompt messages in an async iterable that yields them and then parks.
 *
 * The SDK closes the CLI's stdin as soon as its input iterable is exhausted (and
 * immediately on `result` for string prompts). The CLI reads that EOF as the end
 * of the run and kills anything still going in the background, so the iterable
 * has to stay pending until we actually want the process gone.
 *
 * While it is parked, `push` writes one more message to the same stdin. That is
 * how a message sent during a turn reaches the running CLI (steering) instead of
 * waiting for the run to end. A push after `release` is refused, because the
 * CLI is already on its way out and would never read it.
 *
 * [local] `onTaken` is called once the SDK has taken the pushed message and
 * asked for the next one (it writes each message to stdin before asking), or
 * when the stream is released first. A control request that must reach the
 * CLI after the message waits for it.
 *
 * @param {Array<Object>} messages - SDKUserMessage records to send
 * @returns {{ stream: AsyncIterable, release: () => void, push: (message: unknown, onTaken?: () => void) => boolean }}
 */
export function createHeldPromptStream(messages: unknown[]) {
  // Messages pushed while parked, waiting for the CLI to read them.
  const pending: Array<{ message: unknown; onTaken?: () => void }> = [];
  let released = false;
  // Wakes the parked generator for a push or the release.
  let wake: (() => void) | null = null;

  const release = () => {
    released = true;
    // [local] Nothing parked will be taken now.
    for (const entry of pending) {
      entry.onTaken?.();
    }
    wake?.();
  };

  const push = (message: unknown, onTaken?: () => void) => {
    if (released) {
      return false;
    }
    pending.push({ message, onTaken });
    wake?.();
    return true;
  };

  const stream = (async function* () {
    // The turn's own prompt always goes out, as it did before steering existed.
    for (const message of messages) {
      yield message;
    }
    for (;;) {
      while (pending.length > 0 && !released) {
        const entry = pending.shift()!;
        yield entry.message;
        entry.onTaken?.();
      }
      // Keeps stdin open — the CLI stays alive until release() is called.
      if (released) {
        return;
      }
      await new Promise<void>((resolve) => { wake = resolve; });
      wake = null;
    }
  })();

  return { stream, release, push };
}
