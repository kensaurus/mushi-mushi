/**
 * On a shared browser the next person must not see the last one's reports,
 * rewards, community sign-in or Ask conversation: after a sign-out, and after a
 * change from one person to another. A token refresh changes nothing, and a
 * visitor who never signed in keeps their reporter token.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { personMark, reporterSettled, sha256Hex, type MushiConfig } from '@mushi-mushi/core';
import { Mushi } from './mushi';
import { answerOf, keepAnswer } from './rewards-answer';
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

beforeEach(async () => {
  try { Mushi.destroy(); } catch { /* none */ }
  await reporterSettled(PID); // the last test's sign-in checks write to storage: let them finish first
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
  keepAnswer(PID, null, { yes: true, proof: { textVersion: 't1', how: 'app' } });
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
  it('identifyWithToken(null): their reports close and their identity goes; a refreshed token opens them again', async () => {
    const sdk = await signedInAsA();
    const before = await inboxDigest(sdk);
    const token = stored();
    sdk.identifyWithToken(null);
    expect(await inboxDigest(sdk)).not.toBe(before);
    // Nothing of theirs shows while closed: tier badge, community session, Ask conversation.
    expect(badge()).toBeNull();
    expect(loadAssistantSession()).toBeNull();
    // Never forgets: glot calls this when a token refresh fails, for the same person.
    expect(stored()).toBe(token);
    expect(localStorage.getItem(`mushi:tester-jwt:${PID}`)).toBe('community-token');
    const sent = await lastReport(sdk);
    expect(sent.headers.get('X-Mushi-User-Token')).toBeNull();
    expect(JSON.stringify(sent.body)).not.toMatch(/a@example\.com|user\.plan/);
    sdk.identifyWithToken(tokenFor('person-a', 2));
    await vi.waitFor(async () => expect(await inboxDigest(sdk)).toBe(before));
  });

  it('identifyWithToken(null) then another person: nothing of the last person stays', async () => {
    const sdk = await signedInAsA();
    const before = await inboxDigest(sdk);
    sdk.identifyWithToken(null);
    sdk.identifyWithToken(tokenFor('person-b'));
    await nothingOfALeft(sdk, before);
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
  const asking = { ...CONFIG, rewards: { enabled: true, consentMode: 'explicit' as const } };
  const asked = () => vi.waitFor(() => expect(document.getElementById('mushi-consent-banner')).not.toBeNull());

  it('is not the next person\'s: they are asked', async () => {
    const sdk = Mushi.init(asking);
    sdk.identify('person-a');
    sdk.setRewardsConsent('granted', { textVersion: 't1' });
    expect(answerOf(PID, 'person-a')?.yes).toBe(true);
    sdk.identify('person-b');
    expect(answerOf(PID, 'person-a')).toBeNull();
    expect(answerOf(PID, 'person-b')).toBeNull();
    await asked();
  });

  it('comes before any request about their points', async () => {
    const sdk = Mushi.init(asking);
    const about = () => calls.filter((c) => /\/me\/(points|tier)/.test(c.url));
    sdk.identify('person-a');
    await asked();
    expect(about()).toEqual([]);
    sdk.setRewardsConsent('granted', { textVersion: 't1' });
    await vi.waitFor(() => expect(about()).not.toEqual([]));
    expect(document.getElementById('mushi-consent-banner')).toBeNull();
  });

  it('goes with a sign-out', () => {
    const sdk = Mushi.init(asking);
    sdk.identify('person-a');
    sdk.setRewardsConsent('granted', { textVersion: 't1' });
    sdk.reset();
    expect(answerOf(PID, 'person-a')).toBeNull();
  });

  it('a no goes with each report they send, without proof, and with nobody else\'s', async () => {
    const sdk = Mushi.init(asking);
    const sent = async () => (await lastReport(sdk)).body.metadata.rewardsAnswer;
    sdk.identify('person-a');
    expect(await sent()).toBeUndefined();
    sdk.setRewardsConsent('denied');
    expect(await sent()).toBe('no');
    sdk.identify('person-b');
    expect(await sent()).toBeUndefined();
    sdk.identify('person-a');
    expect(await sent()).toBe('no');
    sdk.setRewardsConsent('granted', { textVersion: 't1' });
    expect(await sent()).toBeUndefined();
  });

  it('reaches the server only with proof of who they are', async () => {
    const sdk = Mushi.init(asking);
    const about = () => calls.filter((c) => c.url.includes('/me/consent'));
    sdk.identify('person-a');
    sdk.setRewardsConsent('denied');
    await asked().catch(() => {});
    expect(about()).toEqual([]);
    sdk.identifyWithToken(tokenFor('person-a'));
    sdk.setRewardsConsent('denied');
    await vi.waitFor(() => expect(about().map((c) => [c.body, c.headers.get('X-Mushi-User-Token')])).toEqual([
      [{ user_id: 'person-a', opted_in: false }, tokenFor('person-a')],
    ]));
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

  it('by identify() or setUser(), also after a page reload with no sign-out call', async () => {
    Mushi.init(CONFIG).identify('person-a');
    const a = stored();
    Mushi.destroy(); // even before the sign-in was checked: it is still recorded
    const sdk = Mushi.init(CONFIG);
    expect(stored()).toBe(a);
    sdk.identify('person-b');
    // Across a reload the check is hashed; the first report or read waits for it.
    expect((await lastReport(sdk)).body.reporterToken).not.toBe(a);
    const b = stored();
    expect(b).not.toBe(a);
    sdk.setUser({ id: 'anonymous' });
    expect(stored()).not.toBe(b);
  });
});

describe('what does not start a new reporter', () => {
  it('a visitor who signs in, a refreshed token, the same person after a reload, and both ways of naming one person', async () => {
    let sdk = Mushi.init(CONFIG);
    sdk.identifyWithToken(null);
    await sdk.listMyReports(); // reads wait for any sign-in being checked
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

describe('a new run on a device the last person used', () => {
  // A page load after their session expired: the token and an old-style mark are stored.
  async function lastPersonWas(pid: string, id: string) {
    localStorage.setItem(`mushi:reporter-token:${pid}`, 'mushi_last_person');
    localStorage.setItem(`mushi:reporter-owner:${pid}:i`, personMark(id));
    return sha256Hex('mushi_last_person');
  }

  it('never opens their reports for someone else, also before the check ends', async () => {
    const pid = '00000000-0000-0000-0000-0000000000d2';
    const theirs = await lastPersonWas(pid, 'person-a');
    const sdk = Mushi.init({ ...CONFIG, projectId: pid });
    expect(await inboxDigest(sdk)).not.toBe(theirs);
    sdk.identify('person-b');
    expect(await inboxDigest(sdk)).not.toBe(theirs);
    await vi.waitFor(() => expect(localStorage.getItem(`mushi:reporter-marks:${pid}`)).toMatch(/^s2:/));
    expect(await inboxDigest(sdk)).not.toBe(theirs);
    expect(localStorage.getItem(`mushi:reporter-token:${pid}`)).not.toBe('mushi_last_person');
  });

  it('keeps their community session closed too, and opens it for them', async () => {
    const pid = '00000000-0000-0000-0000-0000000000d5';
    await lastPersonWas(pid, 'person-a');
    localStorage.setItem(`mushi:tester-jwt:${pid}`, 'their-community-token');
    const usedIt = () => calls.some((c) => JSON.stringify([...c.headers]).includes('their-community-token'));
    const sdk = Mushi.init({ ...CONFIG, projectId: pid });
    await new Promise((r) => setTimeout(r, 30));
    expect(usedIt()).toBe(false);
    sdk.identify('person-a');
    await vi.waitFor(() => expect(usedIt()).toBe(true));
  });

  it('a person named the other way: the last token is gone before their first report', async () => {
    const pid = '00000000-0000-0000-0000-0000000000d3';
    const theirs = await lastPersonWas(pid, 'person-a');
    const sdk = Mushi.init({ ...CONFIG, projectId: pid });
    sdk.identifyWithToken(tokenFor('person-b'));
    // No waiting: the report itself waits for the check.
    const sent = await lastReport(sdk);
    expect(sent.body.reporterToken).not.toBe('mushi_last_person');
    expect(localStorage.getItem(`mushi:reporter-token:${pid}`)).not.toBe('mushi_last_person');
    expect(sent.body.reporterToken).toBe(localStorage.getItem(`mushi:reporter-token:${pid}`));
    expect(await inboxDigest(sdk)).not.toBe(theirs);
  });

  it('the same person named the other way gets their reports back', async () => {
    const pid = '00000000-0000-0000-0000-0000000000d6';
    const theirs = await lastPersonWas(pid, 'person-a');
    const sdk = Mushi.init({ ...CONFIG, projectId: pid });
    sdk.identifyWithToken(tokenFor('person-a'));
    expect((await lastReport(sdk)).body.reporterToken).toBe('mushi_last_person');
    expect(await inboxDigest(sdk)).toBe(theirs);
  });

  it('opens them again when the same person signs in', async () => {
    const pid = '00000000-0000-0000-0000-0000000000d4';
    const theirs = await lastPersonWas(pid, 'person-a');
    const sdk = Mushi.init({ ...CONFIG, projectId: pid });
    sdk.identify('person-a');
    await vi.waitFor(async () => expect(await inboxDigest(sdk)).toBe(theirs));
  });
});

describe('a host that opens the inbox right after another person signs in', () => {
  it('shows nothing of the last person, also while the sign-in is being checked', async () => {
    let clock = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const sdk = Mushi.init(CONFIG);
    sdk.identify('person-a');
    await vi.waitFor(() => expect(localStorage.getItem(`mushi:reporter-marks:${PID}`)).toMatch(/^s2:/));
    const before = await inboxDigest(sdk);
    clock += 31_000; // past the link window, and no reset(): another person
    sdk.identifyWithToken(tokenFor('person-b'));
    // No waiting: the inbox read is the first thing the host does.
    expect(await inboxDigest(sdk)).not.toBe(before);
    expect(stored()).not.toBe(null);
    expect(await sha256Hex(stored()!)).toBe(await inboxDigest(sdk));
  });
});

describe('a sign-in check that finishes after destroy()', () => {
  it('clears the last person\'s stored consent and community session, and starts no rewards', async () => {
    const pid = '00000000-0000-0000-0000-0000000000d7';
    localStorage.setItem(`mushi:reporter-token:${pid}`, 'mushi_last_person');
    localStorage.setItem(`mushi:reporter-owner:${pid}:i`, personMark('person-a'));
    localStorage.setItem(`mushi_rewards_consent_${pid}`, '1');
    localStorage.setItem(`mushi:tester-jwt:${pid}`, 'their-community-token');
    const sdk = Mushi.init({ ...CONFIG, projectId: pid });
    sdk.identify('person-b');
    Mushi.destroy();
    const after = calls.length;
    await reporterSettled(pid);
    await new Promise((r) => setTimeout(r, 30));
    expect(localStorage.getItem(`mushi:reporter-token:${pid}`)).not.toBe('mushi_last_person');
    expect(localStorage.getItem(`mushi_rewards_consent_${pid}`)).toBeNull();
    expect(localStorage.getItem(`mushi:tester-jwt:${pid}`)).toBeNull();
    expect(calls.slice(after).filter((c) => /rewards|\/me\/|activity|tester/.test(c.url))).toEqual([]);
    expect(badge()).toBeNull();
  });
});

describe('the mark of the last person', () => {
  it('does not hold their id', () => {
    Mushi.init(CONFIG).identify('a@example.com');
    expect(JSON.stringify({ ...localStorage })).not.toContain('a@example.com');
  });
});
