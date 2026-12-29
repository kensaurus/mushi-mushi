/**
 * A returning person can send a report before the page has confirmed who they
 * are (seen in an app, 2026-12-30). The report waits for the sign-in for a
 * moment, so that it is theirs and they see the answer. It is never lost, and
 * another person who signs in meanwhile has no part in it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { personMark, reporterSettled, type MushiConfig } from '@mushi-mushi/core';
import { Mushi } from './mushi';

const THEIRS = 'mushi_last_person';
const b64url = (v: unknown) => btoa(JSON.stringify(v)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const realTimeout = globalThis.setTimeout.bind(globalThis);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let n = 0;
let pid: string;
let started: number;
let sent: Array<{ at: number; proof: string | null; body: Record<string, any> }>;
let activity: string[];
const config = (): MushiConfig => ({ projectId: pid, apiKey: 'mushi_test_key_abcdefghijklmnop', runtimeConfig: false, capture: { screenshot: 'off' }, offline: { encryptAtRest: false } }); // gitleaks:allow
const tokenFor = (sub: string) => `${b64url({ alg: 'HS256' })}.${b64url({ projectId: pid, sub })}.sig`;
const storedKey = () => localStorage.getItem(`mushi:reporter-token:${pid}`);
const q = <T extends Element>(sel: string) => document.querySelector('#mushi-mushi-widget')!.shadowRoot!.querySelector(sel) as T | null;

beforeEach(async () => {
  pid = `00000000-0000-0000-0000-0000000001${String(n++).padStart(2, '0')}`;
  localStorage.clear();
  sessionStorage.clear();
  sent = [];
  activity = [];
  Object.defineProperty(window, 'matchMedia', { writable: true, configurable: true, value: vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (String(url).endsWith('/v1/reports')) sent.push({ at: Date.now() - started, proof: new Headers(init?.headers).get('X-Mushi-User-Token'), body: JSON.parse(String(init!.body)) });
    if (String(url).endsWith('/v1/sdk/activity')) activity.push(String(init?.body));
    return new Response(JSON.stringify({ ok: true, data: { reportId: 'r1', reports: [] } }), { status: 200 });
  });
});
afterEach(async () => {
  try { Mushi.destroy(); } catch { /* none */ }
  await reporterSettled(pid);
  vi.restoreAllMocks();
});

/** An earlier page load: person-a signed in here, so the stored key opens their reports. */
function rememberA() {
  localStorage.setItem(`mushi:reporter-token:${pid}`, THEIRS);
  localStorage.setItem(`mushi:reporter-owner:${pid}:i`, personMark('person-a'));
}
const pressSend = () => q<HTMLButtonElement>('[data-action="submit"]')!.click();
/** The page starts and the person writes and presses Send at once. */
function startAndSend() {
  const sdk = Mushi.init({ ...config(), rewards: { enabled: true, consentMode: 'auto' } });
  sdk.open();
  const text = q<HTMLTextAreaElement>('[data-role="description"]')!;
  text.value = 'The pay button does nothing when I press it';
  text.dispatchEvent(new Event('input', { bubbles: true }));
  started = Date.now();
  pressSend();
  return sdk;
}
const theReport = async () => {
  await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0), { timeout: 5_000 });
  await wait(100);
  expect(sent).toHaveLength(1);
  return sent[0]!;
};

describe('a report sent before the sign-in is confirmed', () => {
  it.each([
    ['identifyWithToken()', (sdk: ReturnType<typeof Mushi.init>) => sdk.identifyWithToken(tokenFor('person-a')), true],
    ['identify()', (sdk: ReturnType<typeof Mushi.init>) => sdk.identify('person-a', { plan: 'pro' }), false],
    ['setUser()', (sdk: ReturnType<typeof Mushi.init>) => sdk.setUser({ id: 'person-a' }), false],
    ['a null token first, as while an app looks up the session', (sdk: ReturnType<typeof Mushi.init>) => { sdk.identifyWithToken(null); sdk.identifyWithToken(tokenFor('person-a')); }, true],
  ])('the same person, confirmed after 1 s by %s: it is theirs', async (_, signIn, byToken) => {
    rememberA();
    const sdk = startAndSend();
    await wait(1_000);
    signIn(sdk);
    const { body, proof } = await theReport();
    expect(body.reporterToken).toBe(THEIRS);
    expect(body.metadata.user?.id).toBe('person-a');
    expect(proof).toBe(byToken ? tokenFor('person-a') : null);
  });

  it('nobody is confirmed: it goes out after about 3 s, as nobody\'s', async () => {
    rememberA();
    startAndSend();
    const { body, at, proof } = await theReport();
    expect(at).toBeGreaterThan(2_500);
    expect(at).toBeLessThan(4_000);
    expect(body.reporterToken).toMatch(/^mushi_/);
    expect(body.reporterToken).not.toBe(THEIRS);
    expect(body.metadata.user).toBeUndefined();
    expect(proof).toBeNull();
    expect(storedKey()).toBe(THEIRS);
  });

  it.each([
    ['another person signs in', (sdk: ReturnType<typeof Mushi.init>) => { sdk.identify('person-b', { plan: 'pro' }); sdk.identifyWithToken(tokenFor('person-b')); }],
    ['the same person, then another one', (sdk: ReturnType<typeof Mushi.init>) => { sdk.identify('person-a'); sdk.identify('person-b', { plan: 'pro' }); }],
    ['reset()', (sdk: ReturnType<typeof Mushi.init>) => sdk.reset()],
  ])('%s meanwhile: it is nobody\'s, and they get nothing of the last person', async (_, change) => {
    rememberA();
    const sdk = startAndSend();
    await wait(1_000);
    change(sdk);
    const { body, proof } = await theReport();
    await reporterSettled(pid);
    expect(storedKey()).not.toBe(THEIRS);
    expect([THEIRS, storedKey()]).not.toContain(body.reporterToken);
    expect(JSON.stringify(body)).not.toMatch(/person-a|person-b|user\.plan/);
    expect(proof).toBeNull();
    await wait(1_200);
    expect(activity.join()).not.toContain('report_submit');
  });

  it('a new guest: no wait, and the key they keep', async () => {
    startAndSend();
    const { body, at } = await theReport();
    expect(at).toBeLessThan(800);
    expect(body.reporterToken).toBe(storedKey());
  });

  it('pressing Send again while it waits sends one report, and the form says it is being sent', async () => {
    rememberA();
    const sdk = startAndSend();
    expect(q('[data-action="submit"]')!.getAttribute('aria-busy')).toBe('true');
    pressSend();
    await wait(700);
    q<HTMLButtonElement>('[data-action="submit"]')?.click();
    sdk.identify('person-a');
    expect((await theReport()).body.reporterToken).toBe(THEIRS);
  });

  it('without a connection: kept as theirs, and it goes out as theirs', async () => {
    rememberA();
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const sdk = startAndSend();
    await wait(1_000);
    sdk.identifyWithToken(tokenFor('person-a'));
    await wait(500);
    expect(sent).toHaveLength(0);
    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    const { body, proof } = await theReport();
    expect(body.reporterToken).toBe(THEIRS);
    expect(body.metadata.user?.id).toBe('person-a');
    expect(proof).toBe(tokenFor('person-a'));
  });

  it('from the app\'s own form: the same', async () => {
    rememberA();
    const sdk = Mushi.init(config());
    started = Date.now();
    void sdk.captureEvent({ description: 'The pay button does nothing', userCategory: 'bug' });
    await wait(1_000);
    sdk.identifyWithToken(tokenFor('person-a'));
    const { body } = await theReport();
    expect(body.reporterToken).toBe(THEIRS);
    expect(body.metadata.user?.id).toBe('person-a');
  });

  // Last: once left, the SDK takes this page as left. A browser says "hidden" for both.
  it.each([
    ['another tab or app comes to the front', () => {}],
    ['the page is left', () => { window.dispatchEvent(new Event('pagehide')); }],
  ])('%s while it waits: it goes out at once, with every timer stopped', async (_, leave) => {
    rememberA();
    startAndSend();
    await wait(500);
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      await new Promise((r) => { realTimeout(r, 200); });
      expect(sent).toHaveLength(0);
      leave();
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
      for (let i = 0; i < 50; i++) await Promise.resolve();
      expect(sent).toHaveLength(1);
      expect(sent[0]!.body.reporterToken).not.toBe(THEIRS);
    } finally {
      vi.useRealTimers();
    }
  });
});
