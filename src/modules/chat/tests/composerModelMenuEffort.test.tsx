import assert from 'node:assert/strict';

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, test } from 'vitest';

import '@/modules/i18n';
import ComposerModelMenu from '@/modules/chat/composer/ComposerModelMenu';
import { DEFAULT_EFFORT_VALUE } from '@/shared/constants';
import type { ProviderModelOption } from '@/shared/types';

/**
 * The model pill always says what effort the next turn runs at — on a phone
 * too — and Default names the model's own default level rather than nothing.
 */

afterEach(cleanup);

const OPUS: ProviderModelOption = {
  value: 'claude-opus-5-5',
  label: 'Opus 5.5',
  effort: { default: 'high', values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
};
const PLAIN: ProviderModelOption = { value: 'some-model', label: 'Some model' };

const pill = (model: ProviderModelOption, effort: string) => {
  render(
    <ComposerModelMenu
      effort={effort}
      effortOptions={model.effort?.values ?? []}
      onSelectEffort={() => undefined}
      model={model.value}
      modelOptions={[OPUS, PLAIN]}
      onSelectModel={() => undefined}
      modelsLoading={false}
    />,
  );
  return screen.getByRole('button', { name: 'Select model and reasoning effort' }).textContent;
};

test('Default shows the model\'s own default effort', () => {
  assert.equal(pill(OPUS, DEFAULT_EFFORT_VALUE), 'Opus 5.5· high');
});

test('a chosen effort is shown as chosen', () => {
  assert.equal(pill(OPUS, 'low'), 'Opus 5.5· low');
});

test('a model without effort levels shows its name alone', () => {
  assert.equal(pill(PLAIN, DEFAULT_EFFORT_VALUE), 'Some model');
});

test('the pill names the model family and the effort it runs at, for the theme to colour', () => {
  pill(OPUS, DEFAULT_EFFORT_VALUE);
  const button = screen.getByRole('button', { name: 'Select model and reasoning effort' });
  assert.equal(button.dataset.modelFamily, 'opus');
  assert.equal(button.querySelector<HTMLElement>('[data-slot="composer-effort"]')?.dataset.effort, 'high');
  cleanup();

  pill(PLAIN, DEFAULT_EFFORT_VALUE);
  assert.equal(screen.getByRole('button', { name: 'Select model and reasoning effort' }).dataset.modelFamily, undefined);
});
