/**
 * captureEvent as the end of an app's own form: what the person picked and
 * their picture go along, and a reply reaches them like after our own form.
 * An automatic report (no userCategory) never makes a browser ask for news.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resetReporterToken, type MushiConfig } from '@mushi-mushi/core';
import { getLocale } from './i18n';
import { Mushi } from './mushi';
import { deviceHasReports } from './reporter-inbox';

const PID = '00000000-0000-0000-0000-0000000000c3';
// The test DOM has no IndexedDB, so the queue can only keep a report without encryption.
const CONFIG: MushiConfig = { projectId: PID, apiKey: 'mushi_test_key_abcdefghijklmnop', runtimeConfig: false, offline: { encryptAtRest: false } };
const PICTURE = 'data:image/png;base64,AAAA';
const OWN = { description: 'Please add a dark mode', userCategory: 'feature' };
type Body = { description: string; userCategory?: string; screenshotDataUrl?: string };

describe('captureEvent from an app\'s own form', { timeout: 15_000 }, () => {
  let bodies: Body[];
  let listReads: number;
  /** The server's answer to a report. */
  let answer: (body: Body) => { status: number; code?: string };

  beforeEach(() => {
    try { Mushi.destroy(); } catch { /* no instance */ }
    localStorage.clear();
    sessionStorage.clear();
    resetReporterToken(PID);
    bodies = [];
    listReads = 0;
    answer = () => ({ status: 200 });
    vi.stubGlobal('indexedDB', undefined);
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/v1/reporter/reports')) listReads++;
      if (!path.endsWith('/v1/reports')) return new Response(JSON.stringify({ ok: true, data: {} }), { status: 200 });
      const body = JSON.parse(String(init!.body)) as Body;
      bodies.push(body);
      const { status, code } = answer(body);
      return new Response(JSON.stringify(status < 400 ? { ok: true, data: { reportId: 'r1' } } : { ok: false, error: { code } }), { status });
    });
  });
  afterEach(() => {
    try { Mushi.destroy(); } catch { /* no instance */ }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });
  const queued = () => (JSON.parse(localStorage.getItem('mushi_offline_queue') ?? '[]') as unknown[]).length;
  const offline = () => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);

  it('sends what the person picked and their picture, and this browser asks for news from now on', async () => {
    await expect(Mushi.init(CONFIG).captureEvent({ ...OWN, screenshotDataUrl: PICTURE })).resolves.toBe('r1');
    expect(bodies).toMatchObject([{ ...OWN, screenshotDataUrl: PICTURE }]);
    expect(deviceHasReports(PID)).toBe(true);
    await vi.waitFor(() => expect(listReads).toBe(1));
  });

  it('without userCategory everything stays as it was: no news is asked for', async () => {
    const sdk = Mushi.init(CONFIG);
    await sdk.captureEvent({ description: 'The payment worker stopped' });
    await sdk.captureException(new Error('boom'));
    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(body).not.toHaveProperty('userCategory');
      expect(body).not.toHaveProperty('screenshotDataUrl');
    }
    offline();
    await sdk.captureEvent({ description: 'The payment worker stopped again' });
    expect(queued()).toBe(1);
    expect(deviceHasReports(PID)).toBe(false);
    expect(listReads).toBe(0);
  });

  it('a picture that can not be made small enough stays behind, and the words go', async () => {
    vi.stubGlobal('Image', class { onerror?: () => void; set src(_: string) { setTimeout(() => this.onerror?.()); } });
    await expect(Mushi.init(CONFIG).captureEvent({ ...OWN, screenshotDataUrl: PICTURE + 'A'.repeat(3 * 1024 * 1024) })).resolves.toBe('r1');
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject(OWN);
    expect(bodies[0]).not.toHaveProperty('screenshotDataUrl');
  });

  it('a report that is too large with its picture goes without it', async () => {
    answer = (body) => (body.screenshotDataUrl ? { status: 413, code: 'PAYLOAD_TOO_LARGE' } : { status: 200 });
    await expect(Mushi.init(CONFIG).captureEvent({ ...OWN, screenshotDataUrl: PICTURE })).resolves.toBe('r1');
    expect(bodies.map((b) => b.screenshotDataUrl)).toEqual([PICTURE, undefined]);
  });

  const viaOwnForm = (sdk: ReturnType<typeof Mushi.init>) => sdk.captureEvent(OWN);
  const viaOurForm = async (sdk: ReturnType<typeof Mushi.init>) => {
    sdk.report();
    const shadow = document.getElementById('mushi-mushi-widget')!.shadowRoot!;
    const ta = shadow.querySelector('textarea.mushi-textarea') as HTMLTextAreaElement;
    ta.value = 'The checkout button does nothing';
    ta.dispatchEvent(new Event('input'));
    (shadow.querySelector('[data-action="submit"]') as HTMLButtonElement).click();
  };
  it.each([
    ['no connection', true],
    ['a server that does not take it now', false],
  ])('kept without its picture, which was too large: the receipt says so (%s)', async (_, isOffline) => {
    vi.stubGlobal('Image', class { onerror?: () => void; set src(_: string) { setTimeout(() => this.onerror?.()); } });
    if (isOffline) offline();
    answer = () => ({ status: 401, code: 'INVALID_API_KEY' });
    const picture = PICTURE + 'A'.repeat(3 * 1024 * 1024);
    Mushi.init({ ...CONFIG, capture: { screenshot: 'auto', screenshotProvider: async () => picture } }).report();
    const root = document.getElementById('mushi-mushi-widget')!.shadowRoot!;
    await vi.waitFor(() => expect(root.querySelector('.mushi-screenshot-preview img')).not.toBeNull(), { timeout: 5000 });
    const box = root.querySelector('textarea.mushi-textarea') as HTMLTextAreaElement;
    box.value = 'The checkout button does nothing';
    box.dispatchEvent(new Event('input'));
    (root.querySelector('[data-action="submit"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(root.textContent).toContain(getLocale('en').flows.success.screenshotDropped), { timeout: 5000 });
    expect(queued()).toBe(1);
  });

  it.each([
    ['their own form, offline', viaOwnForm, 'offline'],
    ['their own form, a server that does not take it now', viaOwnForm, 'refused'],
    ['our form, offline', viaOurForm, 'offline'],
    ['our form, a server that does not take it now', viaOurForm, 'refused'],
  ] as const)('kept, and sent on a later page: %s', async (_, send, why) => {
    const online = why === 'offline' ? offline() : null;
    if (!online) answer = () => ({ status: 401, code: 'INVALID_API_KEY' });
    await send(Mushi.init(CONFIG));
    await vi.waitFor(() => expect(queued()).toBe(1), { timeout: 5000 });
    Mushi.destroy();
    online?.mockRestore();
    answer = () => ({ status: 200 });
    bodies = [];
    listReads = 0;

    Mushi.init(CONFIG);
    await vi.waitFor(() => expect(bodies).toHaveLength(1), { timeout: 5000 });
    expect(deviceHasReports(PID)).toBe(true);
    expect(listReads, 'the next page looks for an answer').toBeGreaterThan(0);
  });
});
