import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

import '@/modules/i18n';
import PermissionsContent from '@/modules/settings/tabs/agents-settings/sections/content/PermissionsContent';

// Claude's tools and Cursor's commands share one rule list; the Cursor variant
// exercises it without the Claude settings-file request.
const renderCursor = (allowedCommands: string[], onAllowedCommandsChange = vi.fn()) => {
  render(
    <PermissionsContent
      agent="cursor"
      skipPermissions={false}
      onSkipPermissionsChange={() => {}}
      allowedCommands={allowedCommands}
      onAllowedCommandsChange={onAllowedCommandsChange}
      disallowedCommands={[]}
      onDisallowedCommandsChange={() => {}}
    />,
  );
  return onAllowedCommandsChange;
};

describe('permissions rule list', () => {
  it('adds a typed rule trimmed, on Enter, and ignores one already listed', () => {
    const onChange = renderCursor(['Shell(ls)']);
    const input = screen.getByPlaceholderText('e.g., "Shell(ls)" or "Shell(git status)"');

    fireEvent.change(input, { target: { value: '  Shell(pwd)  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith(['Shell(ls)', 'Shell(pwd)']);

    fireEvent.change(input, { target: { value: 'Shell(ls)' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('removes a rule from its row and disables the preset it came from', () => {
    const onChange = renderCursor(['Shell(ls)', 'Shell(cat)']);

    expect((screen.getByRole('button', { name: 'Shell(ls)' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Shell(echo)' }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Shell(ls)' }));
    expect(onChange).toHaveBeenLastCalledWith(['Shell(cat)']);
  });

  it('shows the empty line inside the card when nothing is listed', () => {
    renderCursor([]);
    expect(screen.getByText('No allowed commands configured')).toBeTruthy();
  });
});
