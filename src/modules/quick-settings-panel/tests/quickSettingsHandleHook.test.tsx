import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import QuickSettingsHandle from '@/modules/quick-settings-panel/QuickSettingsHandle';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

/**
 * [local] The edge handle carries a stable hook for skins. BP Night drew it as a slim tab
 * by its utility classes (`.fixed.right-0.z-50.rounded-l-md`); when the handle moved to
 * z-40 that selector stopped matching and the handle fell back to the stock 38px block.
 */

// BP Night's structure lives in the night family's stylesheet (docs/fork/THEMING.md, "Theme families").
const nightCss = fs.readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../themes/families/night/night.css'),
  'utf8',
);
const HOOK = '[data-slot="quick-settings-handle"][data-state="closed"]';

describe('QuickSettingsHandle', () => {
  const renderHandle = (isOpen: boolean) => render(
    <QuickSettingsHandle isOpen={isOpen} isDragging={false} style={{ top: '50%' }} onClick={vi.fn()} onMouseDown={vi.fn()} onTouchStart={vi.fn()} />,
  ).container.querySelector('button') as HTMLButtonElement;

  it('exposes its slot and open state, which BP Night styles it by', () => {
    expect(renderHandle(false).matches(HOOK)).toBe(true);
    expect(renderHandle(true).dataset.state).toBe('open');
    expect(nightCss).toContain(`html.dark:where([data-skin-family="night"]) ${HOOK} {`);
  });
});
