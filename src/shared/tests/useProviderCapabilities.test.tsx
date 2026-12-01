import assert from 'node:assert/strict';

import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

/**
 * The capability matrix has one owner: the chat composer and every sidebar row
 * read it through this module, so a page asks the server for it once, and a
 * caller mounted after it has loaded has it on its first render.
 */

const capabilities = vi.fn();

vi.mock('@/shared/api', () => ({
  api: { providers: { capabilities: () => capabilities() } },
}));

const MATRIX = {
  success: true,
  data: {
    providers: [
      { provider: 'claude', permissionModes: ['default'], defaultPermissionMode: 'default', supportsSessionForking: true },
      { provider: 'cursor', permissionModes: ['default'], defaultPermissionMode: 'default' },
    ],
  },
};

const jsonResponse = (body: unknown) => Promise.resolve({ ok: true, json: async () => body });

beforeEach(() => {
  capabilities.mockReset();
});

afterEach(() => {
  vi.resetModules();
});

test('every caller shares one request, and a later caller has the matrix on its first render', async () => {
  capabilities.mockReturnValue(jsonResponse(MATRIX));
  const { useProviderCapabilities, useSessionForkingProviders } = await import('@/shared/hooks/useProviderCapabilities');

  const composer = renderHook(() => useProviderCapabilities());
  const row = renderHook(() => useSessionForkingProviders());
  assert.equal(composer.result.current, null, 'null until loaded');
  assert.equal(row.result.current.size, 0);

  await waitFor(() => assert.equal(composer.result.current?.claude?.supportsSessionForking, true));
  await waitFor(() => assert.deepEqual([...row.result.current], ['claude']));
  assert.equal(capabilities.mock.calls.length, 1);

  const laterRow = renderHook(() => useSessionForkingProviders());
  assert.deepEqual([...laterRow.result.current], ['claude']);
  assert.equal(capabilities.mock.calls.length, 1);
});

test('a failed read is not kept: the next caller asks again', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  capabilities.mockReturnValueOnce(jsonResponse({ success: false }));
  capabilities.mockReturnValue(jsonResponse(MATRIX));
  const { useProviderCapabilities } = await import('@/shared/hooks/useProviderCapabilities');

  const first = renderHook(() => useProviderCapabilities());
  await waitFor(() => assert.equal(capabilities.mock.calls.length, 1));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(first.result.current, null);

  const second = renderHook(() => useProviderCapabilities());
  await waitFor(() => assert.equal(second.result.current?.cursor?.provider, 'cursor'));
  assert.equal(capabilities.mock.calls.length, 2);
});
