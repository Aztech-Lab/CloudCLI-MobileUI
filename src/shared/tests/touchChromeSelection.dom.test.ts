import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * [local] On a touch screen a long-press on app chrome pops no iOS callout and starts no
 * selection, while what people read and copy stays selectable (docs/fork/PWA.md). The
 * rules live in src/index.css; this runs their selectors against a page shaped like
 * the app's. user-select is effectively inherited, so an element is unselectable when
 * it or an ancestor matches the chrome selector, and no field selector re-enables it.
 */

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const indexCss = fs.readFileSync(path.join(SRC, 'index.css'), 'utf8');
const touchBlock = indexCss.slice(indexCss.indexOf('@media (pointer: coarse) {\n    :is('));
// The selector lists inside each :is(), as plain lists: jsdom's matcher mishandles :not() nested in :is().
const [chromeSelector, fieldSelector] = [...touchBlock.matchAll(/:is\(([\s\S]*?)\)\s*\{/g)].slice(0, 2).map((match) => match[1]);

document.body.innerHTML = `
  <header class="pwa-header-safe"><h1 id="session-title">Session</h1><div role="tablist"><button role="tab" id="tab">Chat</button></div></header>
  <div data-surface="sidebar"><input id="sidebar-search"><button id="session-row"><span>Fix the build</span></button></div>
  <div class="chat-messages-pane">
    <div role="status" data-slot="bg-tasks"><button id="strip-stop">Stop</button></div>
    <div class="chat-message assistant"><p id="message-text">Here is the fix.</p><pre><code id="code">npm test</code></pre></div>
  </div>
  <div class="cm-editor"><div class="cm-content" contenteditable="true" id="file-content">const x = 1;</div></div>
  <div data-slot="prompt-input"><textarea id="composer"></textarea><div data-slot="prompt-input-footer"><button id="model-pill">Opus</button></div></div>
`;

const isSelectable = (id: string) => {
  const element = document.getElementById(id)!;
  return element.matches(fieldSelector) || element.closest(chromeSelector) === null;
};

describe('touch chrome selection', () => {
  it('finds both rules in index.css', () => {
    expect(chromeSelector).toContain('button');
    expect(fieldSelector).toContain('textarea');
  });

  it('makes app chrome unselectable', () => {
    expect(['session-title', 'tab', 'session-row', 'strip-stop', 'model-pill'].filter(isSelectable)).toEqual([]);
  });

  it('keeps messages, code, file contents and fields selectable', () => {
    const readable = ['message-text', 'code', 'file-content', 'composer', 'sidebar-search'];
    expect(readable.filter((id) => !isSelectable(id))).toEqual([]);
  });
});
