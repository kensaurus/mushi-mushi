/** An answer about rewards leaves the device only with proof of the person, and a yes names its text. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from './api-client';
import { consentTextVersion, personKey } from './reporter-token';

afterEach(() => vi.restoreAllMocks());

describe('rewards answer', () => {
  let calls: Array<{ url: string; method?: string; headers: Headers; body: unknown }>;
  beforeEach(() => {
    calls = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      calls.push({ url: String(url), method: init?.method, headers: new Headers(init?.headers), body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response('{"ok":true,"data":{}}', { status: 200 });
    });
  });
  const client = (token: string | null) => createApiClient({ projectId: 'p', apiKey: 'k', getUserToken: () => token });

  it('makes no call without proof', async () => {
    const api = client(null);
    expect((await api.sendRewardsConsent('ann', false)).error?.code).toBe('NO_IDENTITY_PROOF');
    expect((await api.getRewardsConsent('ann')).error?.code).toBe('NO_IDENTITY_PROOF');
    expect(calls).toEqual([]);
  });

  it('sends a yes with its text, on either kind of proof', async () => {
    await client('signed').sendRewardsConsent('ann', true, { consent: { textVersion: 'v1', how: 'app' } });
    await client(null).sendRewardsConsent('ann', false, { hostJwt: 'host' });
    expect(calls.map((c) => c.headers.get('X-Mushi-User-Token') ?? c.headers.get('X-Mushi-Host-Jwt'))).toEqual(['signed', 'host']);
    expect(calls[0]).toMatchObject({ method: 'POST', body: { user_id: 'ann', opted_in: true, consent: { text_version: 'v1', how: 'app' } } });
    expect(calls[1]!.body).toMatchObject({ user_id: 'ann', opted_in: false });
  });
});

it('a yes needs the version of its text; a no does not', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect(consentTextVersion(true, ' v1 ')).toBe('v1');
  expect(consentTextVersion(false)).toBeUndefined();
  expect(warn).not.toHaveBeenCalled();
  expect(consentTextVersion(true, '  ')).toBeUndefined();
  expect(warn).toHaveBeenCalledTimes(1);
});

it('the key for a kept no is stable and does not carry the id', () => {
  expect(personKey('ann@example.com')).toBe(personKey('ann@example.com'));
  expect(personKey('ann@example.com')).not.toBe(personKey('bob@example.com'));
  expect(personKey('ann@example.com')).not.toContain('ann');
});
