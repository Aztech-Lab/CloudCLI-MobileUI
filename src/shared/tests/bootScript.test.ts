import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  applyAssistantBubble,
  ASSISTANT_BUBBLE_ATTRIBUTE,
  readStoredAssistantBubble,
} from '@/shared/assistantBubble';
import { applySkin, readStoredSkin, SKIN_ATTRIBUTE, SKIN_IDS } from '@/shared/skin';
import { resetUserPreferences, writeUserPreferences } from '@/shared/userSettings';

/**
 * [local] index.html applies the skin and the agent-bubble style from the
 * preference mirror before React mounts, with its own copy of the defaults
 * (DEFAULT_SKIN, SKIN_ASSISTANT_BUBBLE). If the copies drift, the first paint
 * shows one look and React then switches to another. This runs the real boot
 * script and React's own resolution on the same stored preferences and requires
 * the same attributes.
 */

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const html = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
const bootScript = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map((match) => match[1])
  .find((code) => code.includes('DEFAULT_SKIN'));

const ATTRIBUTES = [SKIN_ATTRIBUTE, ASSISTANT_BUBBLE_ATTRIBUTE];

const clearAttributes = () => ATTRIBUTES.forEach((name) => document.documentElement.removeAttribute(name));
const readAttributes = () => ATTRIBUTES.map((name) => document.documentElement.getAttribute(name));

/** The attributes the boot script sets for `stored`, then the ones React sets. */
function bothResolutions(stored: Record<string, unknown>) {
  resetUserPreferences();
  writeUserPreferences(stored);

  clearAttributes();
  new Function(bootScript ?? '')();
  const boot = readAttributes();

  clearAttributes();
  applySkin(readStoredSkin());
  applyAssistantBubble(readStoredAssistantBubble());
  const react = readAttributes();

  return { boot, react };
}

beforeEach(() => {
  localStorage.clear();
  resetUserPreferences();
  clearAttributes();
});

afterEach(clearAttributes);

describe('index.html boot script', () => {
  it('is found in index.html', () => {
    expect(bootScript).toBeDefined();
  });

  it('gives a user with no stored preferences the default skin, as React does', () => {
    const { boot, react } = bothResolutions({});
    expect(boot).toEqual(react);
    expect(boot).toEqual(['night', 'off']);
  });

  it.each(SKIN_IDS.map((skin) => [skin]))('agrees with React on skin %s and its unset bubble style', (skin) => {
    const { boot, react } = bothResolutions({ skin });
    expect(boot).toEqual(react);
  });

  it.each([
    [{ skin: 'night', assistantBubble: 'solid' }],
    [{ skin: 'night', assistantBubble: 'translucent' }],
    [{ skin: 'default', assistantBubble: 'off' }],
    [{ assistantBubble: 'from-a-newer-client' }],
    [{ skin: 'otsr', assistantBubble: 'from-a-newer-client' }],
  ])('agrees with React on %j', (stored) => {
    const { boot, react } = bothResolutions(stored);
    expect(boot).toEqual(react);
  });

  it('applies the defaults when the mirror is unreadable', () => {
    localStorage.setItem('user-preferences', '{not json');
    clearAttributes();
    new Function(bootScript ?? '')();
    expect(readAttributes()).toEqual(['night', 'off']);
  });
});
