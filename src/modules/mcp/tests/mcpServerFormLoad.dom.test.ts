import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { test } from 'vitest';

import '@/modules/i18n';
import { useMcpServerForm } from '@/modules/mcp/hooks/useMcpServerForm';
import type { ProviderMcpServer } from '@/shared/types';

/**
 * The form modal mounts with the server it edits already loaded (no blank first
 * frame), and another edit target reloads it, dropping what was typed.
 */

const server = (name: string, args: string[]): ProviderMcpServer => ({
  provider: 'claude',
  name,
  scope: 'user',
  transport: 'stdio',
  command: 'npx',
  args,
});

const renderForm = (editingServer: ProviderMcpServer | null, renderedNames: string[] = []) => renderHook(
  ({ target }: { target: ProviderMcpServer | null }) => {
    const form = useMcpServerForm({
      provider: 'claude',
      editingServer: target,
      currentProjects: [],
      onSubmit: async () => {},
    });
    renderedNames.push(form.formData.name);
    return form;
  },
  { initialProps: { target: editingServer } },
);

test('the edited server is in the form from the first render', () => {
  const renderedNames: string[] = [];
  const view = renderForm(server('github', ['-y', 'server-github']), renderedNames);

  assert.equal(renderedNames[0], 'github', 'no blank form before the server loads');
  assert.equal(view.result.current.formData.name, 'github');
  assert.equal(view.result.current.multilineText.args, '-y\nserver-github');
  assert.equal(view.result.current.isEditing, true);
});

test('another edit target reloads the form; a blank target resets it', () => {
  const view = renderForm(server('github', ['-y']));

  act(() => {
    view.result.current.updateForm('name', 'typed');
  });
  assert.equal(view.result.current.formData.name, 'typed');

  view.rerender({ target: server('slack', ['--port', '3000']) });
  assert.equal(view.result.current.formData.name, 'slack');
  assert.equal(view.result.current.multilineText.args, '--port\n3000');

  view.rerender({ target: null });
  assert.equal(view.result.current.formData.name, '');
  assert.equal(view.result.current.isEditing, false);
});
