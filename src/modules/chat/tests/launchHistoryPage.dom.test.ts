import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sessionMessagesUrl } from '@/shared/api';
import {
  LAUNCH_PAGE_MAX_AGE_MS,
  prefetchLaunchHistoryPage,
  takeLaunchHistoryPage,
} from '@/modules/chat/utils/launchHistoryPage';

const base64url = (value: object) => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const token = (expiresInSeconds: number) => {
  const now = Math.floor(Date.now() / 1000);
  return `${base64url({ alg: 'HS256' })}.${base64url({ iat: now, exp: now + expiresInSeconds })}.c2ln`;
};

const FIRST = { limit: 20, offset: 0 };
const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue(new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  localStorage.setItem('auth-token', token(3600));
});

afterEach(async () => {
  await takeLaunchHistoryPage('', FIRST);
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('the launch history page', () => {
  it("requests the open session's first page with the stored token, and hands it over once", async () => {
    prefetchLaunchHistoryPage('/session/abc-1', 1_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(sessionMessagesUrl('abc-1', FIRST));
    expect(init.headers.Authorization).toBe(`Bearer ${localStorage.getItem('auth-token')}`);

    const page = await takeLaunchHistoryPage('abc-1', FIRST, 2_000);
    expect(page?.requestedAt).toBe(1_000);
    expect(page?.response.ok).toBe(true);
    expect(await takeLaunchHistoryPage('abc-1', FIRST, 2_000)).toBeNull();
  });

  it('requests nothing off a session route, or without a usable token, and leaves the token alone', () => {
    prefetchLaunchHistoryPage('/', 0);
    prefetchLaunchHistoryPage('/session/abc-1/extra', 0);
    localStorage.setItem('auth-token', token(-3600));
    prefetchLaunchHistoryPage('/session/abc-1', 0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(localStorage.getItem('auth-token')).not.toBeNull();
    localStorage.removeItem('auth-token');
    prefetchLaunchHistoryPage('/session/abc-1', 0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is not used for another page, once it is too old, or when it failed; the first read ends it', async () => {
    prefetchLaunchHistoryPage('/session/abc-1', 0);
    expect(await takeLaunchHistoryPage('other', FIRST, 0)).toBeNull();
    expect(await takeLaunchHistoryPage('abc-1', FIRST, 0)).toBeNull();

    prefetchLaunchHistoryPage('/session/abc-1', 0);
    expect(await takeLaunchHistoryPage('abc-1', { limit: 20, offset: 20 }, 0)).toBeNull();
    expect(await takeLaunchHistoryPage('abc-1', FIRST, 0)).toBeNull();

    prefetchLaunchHistoryPage('/session/abc-1', 0);
    expect(await takeLaunchHistoryPage('abc-1', FIRST, LAUNCH_PAGE_MAX_AGE_MS + 1)).toBeNull();

    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 401 }));
    prefetchLaunchHistoryPage('/session/abc-1', 0);
    expect(await takeLaunchHistoryPage('abc-1', FIRST, 0)).toBeNull();

    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    prefetchLaunchHistoryPage('/session/abc-1', 0);
    expect(await takeLaunchHistoryPage('abc-1', FIRST, 0)).toBeNull();
  });
});
