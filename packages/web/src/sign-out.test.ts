/**
 * On a shared browser the next person must not see the last one's reports,
 * rewards, community sign-in or Ask conversation: after a sign-out, and after a
 * change from one person to another. A token refresh changes nothing, and a
 * visitor who never signed in keeps their reporter token.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MushiConfig } from '@mushi-mushi/core';
import { Mushi } from './mushi';
import { loadAssistantSession, saveAssistantSession } from './widget-helpers';

const PID = '00000000-0000-0000-0000-0000000000d1';
const CONFIG: MushiConfig = {
  projectId: PID,
  apiKey: 'mushi_test_key_abcdefghijklmnop', // gitleaks:allow
  runtimeConfig: false,
  rewards: { enabled: true, consentMode: 'auto', showInWidget: true },
};
const b64url = (v: unknown) => btoa(JSON.stringify(v)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const tokenFor = (sub: string, jti = 1) => `${b64url({ alg: 'HS256' })}.${b64url({ projectId: PID, sub, jti })}.sig`;
const stored = () => localStorage.getItem(`mushi:reporter-token:${PID}`);
const badge = () => document.getElementById('mushi-tier-badge');

let calls: Array<{ url: string; headers: Headers; body: Record<string, any> }>;

beforeEach(() => {
  try { Mushi.destroy(); } catch { /* none */ }
  localStorage.clear();
  sessionStorage.clear();
  calls = [];
  Object.defineProperty(window, 'matchMedia', { writable: true, configurable: true, value: vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init?.headers), body: init?.body ? JSON.parse(String(init.body)) : {} });
    const data = String(url).includes('/me/tier') ? { id: 't', slug: 'gold', display_name: 'Gold', points_threshold: 5, perks: {} } : String(url).includes('/v1/reports') ? { reportId: 'r1' } : { reports: [] };
    return new Response(JSON.stringify({ ok: true, data }), { status: 200 });
  });
});
afterEach(() => {
  try { Mushi.destroy(); } catch { /* none */ }
  vi.restoreAllMocks();
});

/** The token digest the inbox asks with. */
async function inboxDigest(sdk: ReturnType<typeof Mushi.init>): Promise<string | null> {
  await sdk.listMyReports();
  return calls.filter((c) => c.url.includes('/v1/reporter/reports')).at(-1)!.headers.get('X-Reporter-Token-Hash');
}
async function lastReport(sdk: ReturnType<typeof Mushi.init>) {
  await sdk.captureEvent({ description: 'The page did not load after I pressed save' });
  return calls.filter((c) => c.url.endsWith('/v1/reports')).at(-1)!;
}

async function signedInAsA() {
  const sdk = Mushi.init(CONFIG);
  localStorage.setItem(`mushi:tester-jwt:${PID}`, 'community-token');
  sdk.identify('person-a', { email: 'a@example.com', plan: 'pro' });
  sdk.identifyWithToken(tokenFor('person-a'));
  document.body.insertAdjacentHTML('beforeend', '<button id="a-did" data-testid="x">Account of person-a</button>');
  document.getElementById('a-did')!.click();
  document.getElementById('a-did')!.remove();
  saveAssistantSession({ turns: [{ role: 'user', text: 'my private question' }], threadId: 'th' });
  await vi.waitFor(() => expect(badge()).not.toBeNull());
  return sdk;
}

async function nothingOfALeft(sdk: ReturnType<typeof Mushi.init>, before: string | null) {
  expect(await inboxDigest(sdk)).not.toBe(before);
  expect(localStorage.getItem(`mushi:tester-jwt:${PID}`)).toBeNull();
  expect(loadAssistantSession()).toBeNull();
  expect(JSON.stringify((await lastReport(sdk)).body)).not.toMatch(/person-a|a@example\.com|user\.plan/);
}

describe('after a sign-out', () => {
  it('identifyWithToken(null): a new reporter token, and nothing of the last person stays', async () => {
    const sdk = await signedInAsA();
    const before = await inboxDigest(sdk);
    sdk.identifyWithToken(null);
    expect(badge()).toBeNull();
    await nothingOfALeft(sdk, before);
    expect((await lastReport(sdk)).headers.get('X-Mushi-User-Token')).toBeNull();
  });

  it('reset() does the same for an app that uses identify()', async () => {
    const sdk = Mushi.init(CONFIG);
    sdk.identify('person-a');
    const before = stored();
    sdk.reset();
    expect(stored()).not.toBe(before);
    expect((await lastReport(sdk)).body.metadata.user).toBeUndefined();
  });
});

describe('a yes to rewards', () => {
  const CONSENT = `mushi_rewards_consent_${PID}`;
  const asking = { ...CONFIG, rewards: { enabled: true, consentMode: 'explicit' as const } };

  it('is not the next person\'s: they are asked', async () => {
    localStorage.setItem(CONSENT, '1');
    const sdk = Mushi.init(asking);
    sdk.identify('person-a');
    expect(localStorage.getItem(CONSENT)).toBe('1');
    sdk.identify('person-b');
    expect(localStorage.getItem(CONSENT)).toBeNull();
    await vi.waitFor(() => expect(document.getElementById('mushi-consent-banner')).not.toBeNull());
  });

  it('goes with a sign-out', () => {
    localStorage.setItem(CONSENT, '1');
    const sdk = Mushi.init(asking);
    sdk.identify('person-a');
    sdk.reset();
    expect(localStorage.getItem(CONSENT)).toBeNull();
  });
});

describe('when another person signs in', () => {
  it('by token: B starts afresh and is sent as B', async () => {
    const sdk = await signedInAsA();
    const before = await inboxDigest(sdk);
    sdk.identifyWithToken(tokenFor('person-b'));
    await nothingOfALeft(sdk, before);
    const sent = await lastReport(sdk);
    expect(sent.headers.get('X-Mushi-User-Token')).toBe(tokenFor('person-b'));
    expect(sent.body.metadata.user.id).toBe('person-b');
  });

  it('by identify() or setUser(), also after a page reload with no sign-out call', () => {
    Mushi.init(CONFIG).identify('person-a');
    const a = stored();
    Mushi.destroy();
    const sdk = Mushi.init(CONFIG);
    expect(stored()).toBe(a);
    sdk.identify('person-b');
    const b = stored();
    expect(b).not.toBe(a);
    sdk.setUser({ id: 'anonymous' });
    expect(stored()).not.toBe(b);
  });
});

describe('what does not start a new reporter', () => {
  it('a visitor who signs in, a refreshed token, the same person after a reload, and both ways of naming one person', () => {
    let sdk = Mushi.init(CONFIG);
    sdk.identifyWithToken(null);
    void sdk.listMyReports();
    const visitor = stored();
    expect(visitor).toMatch(/^mushi_/);
    sdk.identify('internal-id-of-a');
    sdk.identifyWithToken(tokenFor('a@example.com'));
    sdk.identifyWithToken(tokenFor('a@example.com', 2));
    expect(stored()).toBe(visitor);
    Mushi.destroy();
    sdk = Mushi.init(CONFIG);
    sdk.identifyWithToken(null);
    sdk.identify('internal-id-of-a');
    sdk.identifyWithToken(tokenFor('a@example.com', 3));
    expect(stored()).toBe(visitor);
  });
});

describe('the mark of the last person', () => {
  it('does not hold their id', () => {
    Mushi.init(CONFIG).identify('a@example.com');
    expect(JSON.stringify({ ...localStorage })).not.toContain('a@example.com');
  });
});
