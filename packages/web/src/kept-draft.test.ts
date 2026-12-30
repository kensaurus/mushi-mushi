/**
 * Typed words outlive a reload of their tab: kept by the rules of a kept report, and gone once the
 * report is sent, the form or the tab is closed, somebody else signs in, or an hour has passed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { endReporterRun, reporterConfirmed, reporterSettled, resetReporterToken, type MushiConfig } from '@mushi-mushi/core';
import { createKeptDraft } from './kept-draft';
import { Mushi } from './mushi';

const PID = '00000000-0000-0000-0000-0000000000d4';
const KEY = `mushi:draft:${PID}`;
// The test DOM has no IndexedDB, so words can only be kept without encryption.
const PLAIN = { encryptAtRest: false };
const CONFIG: MushiConfig = { projectId: PID, apiKey: 'mushi_test_key_abcdefghijklmnop', runtimeConfig: false, offline: PLAIN };

describe('words typed in the form and not sent', { timeout: 15_000 }, () => {
  let status: number;
  let sent: number;

  beforeEach(() => {
    try { Mushi.destroy(); } catch { /* no instance */ }
    document.body.innerHTML = '';
    localStorage.clear();
    sessionStorage.clear();
    resetReporterToken(PID);
    status = 200;
    sent = 0;
    vi.stubGlobal('indexedDB', undefined);
    Object.defineProperty(window, 'matchMedia', {
      writable: true, configurable: true,
      value: vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const report = new URL(String(input)).pathname.endsWith('/v1/reports');
      if (report) sent++;
      return new Response(JSON.stringify(report && status !== 200
        ? { ok: false, error: { code: 'QUOTA_EXCEEDED', message: 'no' } }
        : { ok: true, data: { reportId: 'r1', reports: [] } }), { status: report ? status : 200 });
    });
  });
  afterEach(() => {
    try { Mushi.destroy(); } catch { /* no instance */ }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const box = (role = 'description') =>
    document.querySelector('#mushi-mushi-widget')!.shadowRoot!.querySelector<HTMLTextAreaElement>(`[data-role="${role}"]`)!;
  function type(text: string, role?: string) {
    const el = box(role);
    el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function start(config: Partial<MushiConfig> = {}) {
    const sdk = Mushi.init({ ...CONFIG, ...config });
    sdk.open();
    return sdk;
  }
  /** The page goes away without a close, and comes back. */
  function reload(config?: Partial<MushiConfig>) {
    Mushi.destroy();
    return start(config);
  }

  it('are in the form again after a reload', async () => {
    start();
    type('Pay with my card', 'trying');
    type('The button does nothing');
    reload();
    await vi.waitFor(() => expect(box().value).toBe('The button does nothing'));
    expect(box('trying').value).toBe('Pay with my card');
  });

  it('are not in a new tab, or in this one after it was closed', async () => {
    start();
    type('The button does nothing');
    expect(sessionStorage.getItem(KEY)).toContain('The button');
    // What the tabs of a browser share has none of it; a new tab has a session storage of its own.
    expect(JSON.stringify({ ...localStorage })).not.toContain('The button');
    expect(localStorage.getItem(KEY)).toBeNull();
    Mushi.destroy();
    sessionStorage.clear();
    start();
    expect(await createKeptDraft(PID, PLAIN).read()).toBeNull();
    expect(box().value).toBe('');
  });

  it('are kept scrubbed, like a report', () => {
    start();
    type('My mail is ann@example.com, nothing works');
    expect(sessionStorage.getItem(KEY)).toContain('nothing works');
    expect(sessionStorage.getItem(KEY)).not.toContain('ann@example.com');
  });

  it.each([['cannot be encrypted', {}], ['the host keeps nothing offline', { ...PLAIN, enabled: false }]])('are not kept when: %s', async (_why, offline) => {
    const draft = createKeptDraft(PID, offline);
    await draft.keep({ description: 'The button does nothing' });
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('are gone after closing the form', () => {
    const sdk = start();
    type('The button does nothing');
    expect(sessionStorage.getItem(KEY)).not.toBeNull();
    sdk.close();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it.each([[200, null], [402, 'The button does nothing']])('after Send with answer %i: %s', async (answer, left) => {
    status = answer;
    start();
    type('The button does nothing');
    document.querySelector('#mushi-mushi-widget')!.shadowRoot!.querySelector<HTMLElement>('[data-action="submit"]')!.click();
    await vi.waitFor(() => expect(sent).toBeGreaterThan(0));
    // The answer is on screen in place of the form.
    await vi.waitFor(() => expect(box()).toBeNull(), { timeout: 3_000 });
    expect(sessionStorage.getItem(KEY)).toEqual(left && expect.stringContaining(left));
  });

  it('do not show to the next person of this browser', async () => {
    const draft = createKeptDraft(PID, PLAIN);
    await draft.keep({ description: 'The button does nothing' });
    expect(await draft.read()).toMatchObject({ description: 'The button does nothing' });
    resetReporterToken(PID);
    expect(await draft.read()).toBeNull();
  });

  it.each([['ann', 'The button does nothing'], ['ben', '']])('of ann, signed in, after a reload where %s signs in with the form open', async (id, words) => {
    const sdk = start();
    sdk.identify('ann');
    await reporterSettled(PID);
    type('The button does nothing');
    expect(sessionStorage.getItem(KEY)).toContain('The button');
    // A new page run: nobody is confirmed until the app says who is here.
    Mushi.destroy();
    endReporterRun(PID);
    const next = start();
    expect(reporterConfirmed(PID)).toBe(false);
    expect(box().value).toBe('');
    next.identify(id);
    await reporterSettled(PID);
    next.open();
    if (words) await vi.waitFor(() => expect(box().value).toBe(words));
    else {
      expect(await createKeptDraft(PID, PLAIN).read()).toBeNull();
      expect(box().value).toBe('');
      expect(sessionStorage.getItem(KEY)).toBeNull();
    }
  });

  // reset() is the sign-out (web.mdx). identifyWithToken(null) is not: apps call it while they look up the session.
  it.each([
    ['reset() with the form open', false, (sdk: ReturnType<typeof Mushi.init>) => sdk.reset(), false],
    ['reset() on the next page, the form never opened', true, (sdk: ReturnType<typeof Mushi.init>) => sdk.reset(), false],
    ['identifyWithToken(null)', false, (sdk: ReturnType<typeof Mushi.init>) => sdk.identifyWithToken(null), true],
  ])('of ann, after %s', async (_how, nextPage, signOut, stay) => {
    let sdk = start();
    sdk.identify('ann');
    await reporterSettled(PID);
    type('The button does nothing');
    expect(sessionStorage.getItem(KEY)).toContain('The button');
    if (nextPage) {
      Mushi.destroy();
      endReporterRun(PID);
      sdk = Mushi.init(CONFIG);
    }
    signOut(sdk);
    expect(sessionStorage.getItem(KEY) !== null).toBe(stay);
    // Either way nobody else can read them.
    expect(await createKeptDraft(PID, PLAIN).read()).toBeNull();
  });

  it('are still there just before an hour', async () => {
    await createKeptDraft(PID, PLAIN).keep({ description: 'The button does nothing' });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_590_000);
    expect(await createKeptDraft(PID, PLAIN).read()).toMatchObject({ description: 'The button does nothing' });
  });

  it('are forgotten after an hour, also when the form is never opened', async () => {
    await createKeptDraft(PID, PLAIN).keep({ description: 'The button does nothing' });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_001);
    createKeptDraft(PID, PLAIN);
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });
});
