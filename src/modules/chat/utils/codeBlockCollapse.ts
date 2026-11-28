/**
 * [local] Long code blocks in the transcript open collapsed (docs/fork/TRANSCRIPT.md): a
 * 140-line block was about 13 phone screens to scroll past.
 */

/** Blocks longer than this many lines open collapsed. */
export const CODE_COLLAPSE_MIN_LINES = 30;
/** A collapsed block shows this many lines, fading out, then an Expand control. */
export const CODE_COLLAPSED_LINES = 20;

/** The lines a collapsed block shows, or null when the block is short enough to show whole. */
export function collapsedPreview(code: string): string | null {
  const lines = code.split('\n');
  return lines.length > CODE_COLLAPSE_MIN_LINES ? lines.slice(0, CODE_COLLAPSED_LINES).join('\n') : null;
}

/**
 * The block's `useDisclosure` key, so an expanded block stays expanded when its row
 * unmounts and comes back. A code block has no id of its own, so the key is a hash of
 * its text (FNV-1a) and its length; identical blocks share their state.
 */
export function codeDisclosureKey(code: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < code.length; index += 1) {
    hash ^= code.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `code:${(hash >>> 0).toString(36)}:${code.length}`;
}
