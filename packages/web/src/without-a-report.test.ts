/**
 * What the SDK sends when nobody files a report, and which setting stops which
 * call. The table in apps/docs/content/security/what-leaves-the-browser.mdx
 * ("Without a report") says the same: change both together.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Mushi } from './mushi';
import type { MushiConfig } from '@mushi-mushi/core';

const PID = '00000000-0000-0000-0000-0000000000d1';
type Call = 'session' | 'events' | 'discovery' | 'activity';
const ALL_ON: MushiConfig = {
  projectId: PID,
  apiKey: 'mushi_test_key_abcdefghijklmnop',
  capture: { discoverInventory: true },
  rewards: { enabled: true, trackActivity: true, consentMode: 'auto', flushIntervalMs: 30_000 },
};
/** The browser hashes ids off the main thread, which fake timers do not wait for. */
const realTimeout = globalThis.setTimeout;
const hashed = () => new Promise<void>((r) => { realTimeout(r, 40); });
let sent: Array<{ url: string; body: string }> = [];

/** One visit: open, sign in, track, move on, stay for a minute and a half. */
async function visit(config: Partial<MushiConfig> = {}, yes = true): Promise<Call[]> {
  const sdk = Mushi.init({ ...ALL_ON, ...config });
  await vi.advanceTimersByTimeAsync(3_000);
  sdk.identify('user-42', { email: 'kim@example.com', name: 'Kim', plan: 'pro' });
  if (yes) sdk.setRewardsConsent('granted', { textVersion: 't1' });
  await hashed();
  sdk.track('opened');
  history.pushState({}, '', '/account?token=abc');
  await vi.advanceTimersByTimeAsync(95_000);
  await hashed();
  const names = sent.map((c) => /\/v1\/sdk\/(session|events|discovery|activity)$/.exec(c.url)?.[1]).filter(Boolean);
  return [...new Set(names)].sort() as Call[];
}
const bodies = (call: Call) => sent.filter((c) => c.url.endsWith(`/v1/sdk/${call}`)).map((c) => c.body).join('\n');
function browserSays(name: 'doNotTrack' | 'globalPrivacyControl', value: unknown): void {
  Object.defineProperty(navigator, name, { value, configurable: true });
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  sent = [];
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  document.body.innerHTML = '<main><h1>Home</h1><button data-testid="save">Save</button></main>';
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    sent.push({ url: String(input instanceof Request ? input.url : input), body: String(init?.body ?? '') });
    return new Response('{"ok":true,"data":{}}', { status: 200 });
  });
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
  });
});
afterEach(() => {
  try { Mushi.destroy(); } catch { /* none */ }
  for (const name of ['doNotTrack', 'globalPrivacyControl']) delete (navigator as unknown as Record<string, unknown>)[name];
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('without a report', () => {
  it('visits are sent by default; page inventory and activity only when turned on', async () => {
    expect(await visit({ capture: undefined, rewards: undefined })).toEqual(['events', 'session']);
    const others = sent.map((c) => new URL(c.url).pathname.replace(/^.*\/v1/, '/v1')).filter((p) => !/\/sdk\/(events|session)$/.test(p));
    expect([...new Set(others)].sort()).toEqual(['/v1/sdk/config', '/v1/sdk/latest-version']);
  });

  it.each<[string, Partial<MushiConfig>, Call[]]>([
    ['everything on', {}, ['activity', 'discovery', 'events', 'session']],
    ['trackSessions: false', { trackSessions: false }, ['activity', 'discovery', 'events']],
    ['analytics.enabled: false', { analytics: { enabled: false } }, ['activity', 'discovery']],
    ["analytics.consent: 'required', no answer yet", { analytics: { consent: 'required' } }, ['activity']],
  ])('%s', async (_name, config, calls) => {
    expect(await visit(config)).toEqual(calls);
  });

  it.each([['doNotTrack', '1'], ['globalPrivacyControl', true]] as const)('%s stops visits, events and page inventory', async (name, value) => {
    browserSays(name, value);
    expect(await visit()).toEqual(['activity']);
  });

  it('the signals count for nothing when the app says so', async () => {
    browserSays('globalPrivacyControl', true);
    expect(await visit({ analytics: { respectDoNotTrack: false } })).toEqual(['activity', 'discovery', 'events', 'session']);
  });

  it.each([['kept', false], ['blocked by the browser', true]])('page inventory starts and stops with the consent, storage %s', async (_, blocked) => {
    if (blocked) for (const m of ['getItem', 'setItem'] as const) vi.spyOn(Storage.prototype, m).mockImplementation(() => { throw new Error('blocked'); });
    // Its own app: a yes that cannot be stored counts until the page closes, so for the next test too.
    await visit({ projectId: PID.replace('d1', blocked ? 'd2' : 'd1'), analytics: { consent: 'required' } });
    Mushi.getInstance()!.setConsent('granted');
    await hashed();
    const pages = () => sent.filter((c) => c.url.endsWith('/discovery')).length;
    expect(pages()).toBe(1);
    Mushi.getInstance()!.setConsent('denied');
    history.pushState({}, '', '/other');
    await vi.advanceTimersByTimeAsync(95_000);
    await hashed();
    expect(pages()).toBe(1);
  });

  it("activity waits for a yes: 'auto' alone sends none", async () => {
    expect(await visit({}, false)).toEqual(['discovery', 'events', 'session']);
  });

  it('carries what the docs say', async () => {
    await visit();
    const session = bodies('session');
    // Visits: the page without its query, and nothing about the person from identify().
    expect(session).toContain('/account');
    expect(session).not.toMatch(/"user_id_hash":"/);
    expect(session).not.toMatch(/token=abc|user-42|kim@example\.com|Kim/);
    // Events: the user id and every trait, as the app passed them.
    for (const value of ['user-42', 'kim@example.com', 'Kim', 'pro']) expect(bodies('events')).toContain(value);
    expect(bodies('events')).not.toContain('token=abc');
    // Page inventory: a hash of the id. Activity: the id, email and name.
    expect(bodies('discovery')).not.toMatch(/user-42|kim@example\.com|token=abc/);
    for (const value of ['user-42', 'kim@example.com', 'Kim']) expect(bodies('activity')).toContain(value);
  });
});
