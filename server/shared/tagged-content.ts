/**
 * The text between `<tag>` and `</tag>` in a Claude transcript string, or
 * null when the tag is absent. Claude wraps local slash-command metadata and
 * output in these lightweight XML-like tags; only that small surface is
 * parsed, never generic XML from untrusted history.
 *
 * Each tag's pattern is compiled once: building and escaping it per call cost
 * more than matching it, and a history read or a search asks four times for
 * every user row.
 */
export function extractTaggedContent(content: string, tagName: string): string | null {
  return patternFor(tagName).exec(content)?.[1] ?? null;
}

const patterns = new Map<string, RegExp>();

function patternFor(tagName: string): RegExp {
  let pattern = patterns.get(tagName);
  if (!pattern) {
    const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    pattern = new RegExp(`<${escaped}>([\\s\\S]*?)<\\/${escaped}>`);
    patterns.set(tagName, pattern);
  }
  return pattern;
}
