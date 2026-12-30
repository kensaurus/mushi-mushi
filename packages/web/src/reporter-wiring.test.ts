/**
 * The widget's reporter surfaces on the real SDK: the v2 routes when the
 * server has them, the older routes when it doesn't, and opt-in controls only
 * for channels both the host and the project turned on (Plan 018 §2.3, §4.1).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resetReporterToken, type MushiConfig } from '@mushi-mushi/core';
import { Mushi } from './mushi';
import { markDeviceHasReports, recordToastShown, toastAllowed } from './reporter-inbox';

const PID = '00000000-0000-0000-0000-0000000000b7';
const BASE: MushiConfig = { projectId: PID, apiKey: 'mushi_test_key_abcdefghijklmnop', runtimeConfig: false };
const ROW = { id: 'r1', status: 'classified', title: 'Save does nothing', unread_count: 1, created_at: '2026-10-01T00:00:00Z' };

type Reply = { status?: number; data?: unknown };
function stubFetch(routes: Record<string, () => Reply>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
    const key = Object.keys(routes).find((k) => k.startsWith(`${method} `) && path.endsWith(k.slice(method.length + 1)));
    const { status = 200, data = {} } = key ? routes[key]() : {};
    return new Response(JSON.stringify(status < 400 ? { ok: true, data } : { error: { code: 'NOT_FOUND' } }), { status });
  });
}
const hits = (spy: ReturnType<typeof stubFetch>, method: string, suffix: string) =>
  spy.mock.calls.filter(([input, init]) => (init?.method ?? 'GET').toUpperCase() === method
    && new URL(String(input instanceof Request ? input.url : input)).pathname.endsWith(suffix)).length;
const shadow = () => document.querySelector('#mushi-mushi-widget')!.shadowRoot!;
const q = <T extends Element = HTMLElement>(sel: string) => shadow().querySelector(sel) as T | null;

describe('reporter surfaces on the SDK', () => {
  beforeEach(() => {
    try { Mushi.destroy(); } catch { /* none */ }
    localStorage.clear();
    sessionStorage.clear();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    });
  });
  afterEach(() => {
    try { Mushi.destroy(); } catch { /* none */ }
    vi.restoreAllMocks();
  });

  async function openThread() {
    const sdk = Mushi.init(BASE);
    sdk.openMyReports();
    await vi.waitFor(() => expect(q('[data-report-id="r1"]')).not.toBeNull());
    q<HTMLButtonElement>('[data-report-id="r1"]')!.click();
  }

  it('a page load on a device with unread updates reads the list once, and still shows the toast', async () => {
    markDeviceHasReports(PID);
    const spy = stubFetch({
      'GET /v1/reporter/reports': () => ({ data: { reports: [ROW] } }),
      'GET /v1/reporter/updates': () => ({ data: { unread_total: 1, latest: [{ report_id: 'r1', kind: 'status', at: ROW.created_at }] } }),
    });
    Mushi.init(BASE);
    await vi.waitFor(() => expect(hits(spy, 'GET', '/v1/reporter/updates')).toBe(1), { timeout: 6000 });
    await vi.waitFor(() => expect(toastAllowed(PID)).toBe(false), { timeout: 4000 });
    expect(hits(spy, 'GET', '/v1/reporter/reports')).toBe(1);
  }, 12_000);

  describe('the update toast: a person\'s answer always shows, until it is opened or closed', () => {
    const REPLIED = 'The developer replied to your report';
    const answer = { report_id: 'r1', kind: 'comment', preview: 'Which browser?', at: '2026-12-30T02:00:00.5+00:00' };
    const fix = { report_id: 'r2', kind: 'fixed', preview: 'Fixed', at: '2026-12-30T03:00:00+00:00' };
    const answered = { ...ROW, last_admin_reply_at: '2026-12-30T02:00:00.4+00:00' };
    let rows: unknown[];
    let latest: unknown[];
    let spy: ReturnType<typeof stubFetch>;
    const feedReads = () => hits(spy, 'GET', '/v1/reporter/updates');
    const listReads = () => hits(spy, 'GET', '/v1/reporter/reports');
    const toastText = () => q('.mushi-toast')?.textContent ?? null;
    const settle = () => new Promise((r) => setTimeout(r, 100));
    const comeBack = () => document.dispatchEvent(new Event('visibilitychange'));

    beforeEach(() => {
      vi.stubGlobal('requestIdleCallback', (cb: () => void) => setTimeout(cb, 0));
      markDeviceHasReports(PID);
      rows = [answered];
      latest = [answer];
      spy = stubFetch({
        'GET /v1/reporter/reports': () => ({ data: { reports: rows } }),
        'GET /v1/reporter/updates': () => ({ data: { unread_total: latest.length, latest, server_time: 'x' } }),
      });
    });
    afterEach(() => vi.unstubAllGlobals());

    it('shows an answer after an automatic notice the same day, and names the answered report', async () => {
      recordToastShown(PID);
      latest = [fix, answer];
      Mushi.init(BASE);
      await vi.waitFor(() => expect(toastText()).toContain(REPLIED));
      expect(toastText()).toContain(ROW.title);
    });

    it('shows an answer again on the next page when nobody opened or closed it', async () => {
      const sdk = Mushi.init(BASE);
      await vi.waitFor(() => expect(toastText()).toContain(REPLIED));
      // Not twice on the same page, not even when the form took its place.
      sdk.open();
      sdk.close();
      expect(toastText()).toBeNull();
      const reads = listReads();
      comeBack();
      await vi.waitFor(() => expect(listReads()).toBeGreaterThan(reads));
      await settle();
      expect(toastText()).toBeNull();

      Mushi.destroy();
      Mushi.init(BASE);
      await vi.waitFor(() => expect(toastText()).toContain(REPLIED));
    });

    it.each([
      ['closed', '.mushi-icon-btn'],
      ['opened', '.mushi-btn'],
    ])('never shows an answer again once it was %s, not even in a new visit a day later', async (_, button) => {
      Mushi.init(BASE);
      await vi.waitFor(() => expect(toastText()).toContain(REPLIED));
      q<HTMLButtonElement>(`.mushi-toast ${button}`)!.click();
      expect(toastText()).toBeNull();
      Mushi.destroy();
      sessionStorage.clear();
      localStorage.setItem(`mushi_toast_at_${PID}`, '1');
      expect(toastAllowed(PID)).toBe(true);
      Mushi.init(BASE);
      await vi.waitFor(() => expect(feedReads()).toBe(2));
      await settle();
      expect(toastText()).toBeNull();

      // Other news may show then, and it does not count the old answer again.
      Mushi.destroy();
      latest = [fix, answer];
      Mushi.init(BASE);
      await vi.waitFor(() => expect(toastText()).toContain('A fix for your bug is ready'));
    });

    it('a second fix the same day still shows nothing', async () => {
      recordToastShown(PID);
      latest = [fix];
      Mushi.init(BASE);
      await vi.waitFor(() => expect(feedReads()).toBe(1));
      await settle();
      expect(toastText()).toBeNull();
    });

    it('notifications.toast: false shows nothing and asks for no feed', async () => {
      Mushi.init({ ...BASE, notifications: { toast: false } });
      await vi.waitFor(() => expect(listReads()).toBe(1));
      comeBack();
      await vi.waitFor(() => expect(listReads()).toBe(2));
      await settle();
      expect(toastText()).toBeNull();
      expect(feedReads()).toBe(0);
    });

    it('shows an answer that arrives while the page is open, and then leaves the feed alone', async () => {
      rows = [];
      latest = [];
      Mushi.init(BASE);
      await vi.waitFor(() => expect(feedReads()).toBe(1));
      comeBack();
      await vi.waitFor(() => expect(listReads()).toBe(2));
      await settle();
      expect(feedReads()).toBe(1);

      rows = [answered];
      latest = [answer];
      comeBack();
      await vi.waitFor(() => expect(toastText()).toContain(REPLIED));
      q<HTMLButtonElement>('.mushi-toast .mushi-icon-btn')!.click();
      comeBack();
      await vi.waitFor(() => expect(listReads()).toBe(4));
      await settle();
      expect(feedReads()).toBe(2);
      expect(toastText()).toBeNull();
    });

    it('a fix that arrives while the page is open waits for the next visit', async () => {
      rows = [];
      latest = [];
      Mushi.init(BASE);
      await vi.waitFor(() => expect(feedReads()).toBe(1));
      rows = [ROW];
      latest = [fix];
      comeBack();
      await vi.waitFor(() => expect(listReads()).toBe(2));
      await settle();
      expect(toastText()).toBeNull();
    });

    describe('of the person here', () => {
      type Sdk = ReturnType<typeof Mushi.init>;
      const tokenFor = (sub: string) => `x.${btoa(JSON.stringify({ projectId: PID, sub }))}.x`;
      const byId = (sdk: Sdk, id: string) => sdk.identify(id);
      const byToken = (sdk: Sdk, id: string) => sdk.identifyWithToken(tokenFor(id));
      const bySetUser = (sdk: Sdk, id: string) => sdk.setUser({ id });
      const changes: Array<[string, (sdk: Sdk) => void]> = [
        ['a sign-out', (sdk) => sdk.reset()],
        ['a null token', (sdk) => sdk.identifyWithToken(null)],
        ['another person', (sdk) => byId(sdk, 'person-b')],
      ];
      // A new visitor: the SDK keeps in memory that somebody signed in on this page.
      beforeEach(() => void resetReporterToken(PID));
      const totals = (cb: ReturnType<typeof vi.fn>) => cb.mock.calls.map(([u]) => (u as { unread_total: number }).unread_total);
      /** An earlier page where this person signed in. The server only knows their token. */
      async function earlierVisit() {
        const sdk = Mushi.init(BASE);
        byId(sdk, 'person-a');
        // Its last request, however slow: a late one would be counted for the page under test.
        await vi.waitFor(() => expect(feedReads()).toBe(1), { timeout: 4000 });
        await settle();
        Mushi.destroy();
        sessionStorage.clear();
        localStorage.removeItem(`mushi_toast_at_${PID}`);
        spy.mockClear();
      }

      it.each([['identify()', byId], ['identifyWithToken()', byToken], ['setUser()', bySetUser]])('signed in by %s after the page was idle: the answer shows, asked for once', async (_, signIn) => {
        await earlierVisit();
        const sdk = Mushi.init(BASE);
        await settle();
        expect(toastText()).toBeNull();
        expect(feedReads()).toBe(0);
        signIn(sdk, 'person-a');
        await vi.waitFor(() => expect(toastText()).toContain(REPLIED));
        await settle();
        expect(feedReads()).toBe(1);
      });

      it('signed in at once: the list this person opens is read, not the one from before', async () => {
        await earlierVisit();
        recordToastShown(PID);
        rows = [];
        const sdk = Mushi.init(BASE);
        await vi.waitFor(() => expect(listReads()).toBe(1));
        rows = [answered];
        byId(sdk, 'person-a');
        await vi.waitFor(() => expect(toastText()).toContain(REPLIED));
        await settle();
        expect(feedReads()).toBe(1);
      });

      describe('this browser does not know of their reports yet', () => {
        const HAS = `mushi_has_reports_${PID}`;
        const DAY = 24 * 60 * 60 * 1000;
        /** The page is loaded again. */
        async function nextVisit() {
          Mushi.destroy();
          sessionStorage.clear();
          spy.mockClear();
          const sdk = Mushi.init(BASE);
          await settle();
          return sdk;
        }
        beforeEach(() => localStorage.removeItem(HAS));

        it.each([
          ['a sign-out', async (sdk: Sdk) => { byToken(sdk, 'person-a'); await settle(); sdk.reset(); await settle(); return nextVisit(); }],
          ['another browser', async (sdk: Sdk) => sdk],
          ['their name only, at first', async (sdk: Sdk) => { byId(sdk, 'person-a'); await settle(); return sdk; }],
        ])('signed in with a token after %s: asked for once, and the answer shows', async (_, before) => {
          const sdk = await before(Mushi.init(BASE));
          await settle();
          expect(listReads()).toBe(0);
          expect(toastText()).toBeNull();
          byToken(sdk, 'person-a');
          await vi.waitFor(() => expect(toastText()).toContain(REPLIED));
          await settle();
          expect([listReads(), feedReads()]).toEqual([1, 1]);
          expect(localStorage.getItem(HAS)).toBe('1');
          comeBack();
          await vi.waitFor(() => expect(listReads()).toBe(2));
        });

        it('named both ways at once: still one request', async () => {
          const sdk = Mushi.init(BASE);
          byId(sdk, 'person-a');
          byToken(sdk, 'person-a');
          await vi.waitFor(() => expect(toastText()).toContain(REPLIED));
          await settle();
          expect([listReads(), feedReads()]).toEqual([1, 1]);
        });

        it('no reports: not asked again before 24 hours have passed', async () => {
          rows = [];
          latest = [];
          byToken(Mushi.init(BASE), 'person-a');
          await vi.waitFor(() => expect(listReads()).toBe(1));
          await settle();
          expect(feedReads()).toBe(0);
          comeBack();
          byToken(await nextVisit(), 'person-a');
          await settle();
          expect(listReads()).toBe(0);
          localStorage.setItem(HAS, String(Date.now() - DAY));
          byToken(await nextVisit(), 'person-a');
          await vi.waitFor(() => expect(listReads()).toBe(1));
        });

        it('a request that failed does not count as asked', async () => {
          const real = spy.getMockImplementation()!;
          spy.mockImplementation(async (input, init) => {
            if (String(input).includes('/v1/reporter/')) throw new TypeError('offline');
            return real(input, init);
          });
          // No retry: it would land in the next test.
          byToken(Mushi.init({ ...BASE, maxRetries: 0 }), 'person-a');
          await settle();
          spy.mockImplementation(real);
          byToken(await nextVisit(), 'person-a');
          await vi.waitFor(() => expect(toastText()).toContain(REPLIED));
        });

        it('a guest, and a person who is only named: nothing is asked for', async () => {
          const sdk = Mushi.init(BASE);
          await settle();
          byId(sdk, 'person-a');
          await settle();
          comeBack();
          await settle();
          expect([listReads(), feedReads()]).toEqual([0, 0]);
        });

        it('someone else is named without a sign-out in between: nothing is asked for, nothing of the last person stays', async () => {
          const sdk = Mushi.init(BASE);
          byToken(sdk, 'person-a');
          await vi.waitFor(() => expect(toastText()).toContain(REPLIED));
          await settle();
          spy.mockClear();
          vi.spyOn(performance, 'now').mockReturnValue(1e9);
          byId(sdk, 'person-b');
          await settle();
          expect([listReads(), feedReads()]).toEqual([0, 0]);
          expect(toastText()).toBeNull();
          expect(localStorage.getItem(HAS)).toBeFalsy();
        });

        it.each([
          ['has reports', () => [ROW], '1'],
          ['has none', () => [], expect.stringMatching(/^\d{13}$/)],
        ])('the next person signs in after a sign-out: they are asked for themselves, also when the last one %s', async (_, lastRows, stored) => {
          rows = lastRows();
          latest = [];
          const sdk = Mushi.init(BASE);
          byToken(sdk, 'person-b');
          await vi.waitFor(() => expect(localStorage.getItem(HAS)).toEqual(stored));
          await settle();
          sdk.reset();
          await settle();
          spy.mockClear();
          comeBack();
          await settle();
          expect(listReads(), 'a guest now').toBe(0);
          rows = [answered];
          latest = [answer];
          byToken(sdk, 'person-a');
          await vi.waitFor(() => expect(toastText()).toContain(REPLIED));
          await settle();
          expect([listReads(), feedReads()]).toEqual([1, 1]);
        });

        it('signed out while the request is on its way: nothing of the last person is shown or kept', async () => {
          const real = spy.getMockImplementation()!;
          let answerNow = () => {};
          spy.mockImplementation(async (input, init) => {
            const res = await real(input, init);
            if (String(input).endsWith('/v1/reporter/reports')) await new Promise<void>((r) => { answerNow = r; });
            return res;
          });
          const sdk = Mushi.init(BASE);
          byToken(sdk, 'person-a');
          await vi.waitFor(() => expect(listReads()).toBe(1));
          await settle();
          sdk.reset();
          answerNow();
          await settle();
          expect(toastText()).toBeNull();
          expect(feedReads()).toBe(0);
          expect(localStorage.getItem(HAS)).toBeFalsy();
        });
      });

      it('a browser that can not store anything: the list is asked for once, not again and again', async () => {
        const sdk = Mushi.init(BASE);
        await vi.waitFor(() => expect(feedReads()).toBe(1));
        localStorage.clear();
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
        const reads = listReads();
        sdk.openMyReports();
        // The ask itself, however slow the machine; then nothing may follow it.
        await vi.waitFor(() => expect(listReads()).toBeGreaterThan(reads), { timeout: 4000 });
        await settle();
        expect(listReads()).toBe(reads + 1);
      });

      it('a guest: asked for once, also when the page names them later', async () => {
        const sdk = Mushi.init(BASE);
        await vi.waitFor(() => expect(toastText()).toContain(REPLIED));
        byId(sdk, 'person-a');
        byToken(sdk, 'person-a');
        await settle();
        expect(toastText()).toContain(REPLIED);
        expect(feedReads()).toBe(1);
      });

      it.each(changes)('%s while the request is on its way: nothing of the last person is shown', async (_, change) => {
        await earlierVisit();
        const sdk = Mushi.init(BASE);
        const cb = vi.fn();
        const real = spy.getMockImplementation()!;
        let answerNow = () => {};
        spy.mockImplementation(async (input, init) => {
          const res = await real(input, init);
          if (String(input).endsWith('/v1/reporter/updates')) await new Promise<void>((r) => { answerNow = r; });
          return res;
        });
        byId(sdk, 'person-a');
        await vi.waitFor(() => expect(feedReads()).toBe(1));
        await settle();
        spy.mockImplementation(real);
        rows = [];
        latest = [];
        sdk.onReporterUpdate(cb);
        change(sdk);
        answerNow();
        await settle();
        expect(toastText()).toBeNull();
        expect(totals(cb).filter(Boolean)).toEqual([]);
      });

      it.each([
        ...changes,
        ['another person, named the other way much later', (sdk: Sdk) => { vi.spyOn(performance, 'now').mockReturnValue(1e9); byToken(sdk, 'person-b'); }] as (typeof changes)[number],
      ])('%s: the open notice goes, and a listener hears 0', async (_, change) => {
        const sdk = Mushi.init(BASE);
        byId(sdk, 'person-a');
        const cb = vi.fn();
        sdk.onReporterUpdate(cb);
        await vi.waitFor(() => expect(toastText()).toContain(REPLIED));
        const before = cb.mock.calls.length;
        expect(before).toBeGreaterThan(0);
        rows = [];
        latest = [];
        change(sdk);
        await settle();
        expect(toastText()).toBeNull();
        expect(cb.mock.calls[before]).toEqual([{ unread_total: 0, latest: [], server_time: expect.any(String) }]);
        expect(totals(cb).slice(before).every((n) => n === 0)).toBe(true);
      });

      it('a listener hears the total when the person is confirmed, in the request the notice makes', async () => {
        await earlierVisit();
        const sdk = Mushi.init(BASE);
        const cb = vi.fn();
        sdk.onReporterUpdate(cb);
        await settle();
        expect(cb).not.toHaveBeenCalled();
        byId(sdk, 'person-a');
        await vi.waitFor(() => expect(toastText()).toContain(REPLIED));
        await settle();
        expect(totals(cb)).toEqual([1]);
        expect(feedReads()).toBe(1);
        rows = [{ ...answered, last_admin_reply_at: '2026-12-31T00:00:00+00:00' }];
        comeBack();
        await vi.waitFor(() => expect(totals(cb)).toEqual([1, 1]));
        await settle();
        expect(feedReads()).toBe(2);
      });

      it('after a sign-out a listener hears 0 at once, and the next person\'s total once they are confirmed', async () => {
        const sdk = Mushi.init({ ...BASE, notifications: { toast: false } });
        byId(sdk, 'person-a');
        const cb = vi.fn();
        sdk.onReporterUpdate(cb);
        await vi.waitFor(() => expect(totals(cb)).toEqual([1]));
        sdk.reset();
        expect(totals(cb)).toEqual([1, 0]);
        latest = [answer, fix];
        byId(sdk, 'person-b');
        await vi.waitFor(() => expect(totals(cb)).toEqual([1, 0, 2]));
      });

      it('an answer that was read, by the page or in our own list: the new total, without another request', async () => {
        const real = spy.getMockImplementation()!;
        spy.mockImplementation(async (input, init) => (String(input).endsWith('/r1/read')
          ? new Response(JSON.stringify({ ok: true, data: { marked_read: 1, unread_total: 0 } }), { status: 200 })
          : real(input, init)));
        const sdk = Mushi.init({ ...BASE, notifications: { toast: false } });
        const cb = vi.fn();
        sdk.onReporterUpdate(cb);
        await vi.waitFor(() => expect(totals(cb)).toEqual([1]));
        await expect(sdk.markReportRead('r1')).resolves.toBe(0);
        expect(cb).toHaveBeenLastCalledWith({ unread_total: 0, latest: [], server_time: expect.any(String) });
        sdk.openMyReports();
        await vi.waitFor(() => expect(q('[data-report-id="r1"]')).not.toBeNull());
        q<HTMLButtonElement>('[data-report-id="r1"]')!.click();
        await vi.waitFor(() => expect(totals(cb)).toEqual([1, 0, 0]));
        expect(feedReads()).toBe(1);
      });

      it('a failed request tells nobody', async () => {
        const sdk = Mushi.init({ ...BASE, notifications: { toast: false } });
        const cb = vi.fn();
        spy.mockImplementation(async () => new Response(JSON.stringify({ error: { code: 'NO' } }), { status: 400 }));
        sdk.onReporterUpdate(cb);
        await settle();
        await expect(sdk.markReportRead('r1')).resolves.toBeNull();
        await expect(sdk.getReporterUpdates()).resolves.toBeNull();
        expect(cb).not.toHaveBeenCalled();
      });
    });
  });

  it('uses the v2 detail and read routes when the server has them', async () => {
    const spy = stubFetch({
      'GET /v1/reporter/reports': () => ({ data: { reports: [ROW] } }),
      'GET /v1/reporter/reports/r1': () => ({ data: { report: ROW, timeline: [{ kind: 'received', at: ROW.created_at, text: 'You reported this' }], can_verify: false } }),
      'POST /v1/reporter/reports/r1/read': () => ({ data: { marked_read: 1, unread_total: 0 } }),
    });
    await openThread();
    await vi.waitFor(() => expect(q('.mushi-timeline')?.textContent).toContain('You reported this'));
    await vi.waitFor(() => expect(hits(spy, 'POST', '/v1/reporter/reports/r1/read')).toBe(1));
    expect(hits(spy, 'GET', '/v1/reporter/reports/r1/comments')).toBe(0);
    expect(hits(spy, 'GET', '/v1/notifications')).toBe(0);
  });

  it('falls back to the comments and notification routes on an older server', async () => {
    const spy = stubFetch({
      'GET /v1/reporter/reports': () => ({ data: { reports: [ROW] } }),
      'GET /v1/reporter/reports/r1': () => ({ status: 404 }),
      'POST /v1/reporter/reports/r1/read': () => ({ status: 404 }),
      'GET /v1/reporter/reports/r1/comments': () => ({ data: { comments: [{ id: 1, author_kind: 'admin', body: 'Which browser?', created_at: '2026-10-01T01:00:00Z' }] } }),
      'GET /v1/notifications': () => ({ data: { notifications: [{ id: 'n1', read_at: null, payload: { reportId: 'r1' } }, { id: 'n2', read_at: null, payload: { reportId: 'other' } }] } }),
    });
    await openThread();
    await vi.waitFor(() => expect(q('.mushi-thread')?.textContent).toContain('Which browser?'));
    await vi.waitFor(() => expect(hits(spy, 'POST', '/v1/notifications/n1/read')).toBe(1));
    expect(hits(spy, 'POST', '/v1/notifications/n2/read')).toBe(0);
  });

  it('offers email and push only for channels the project offers and the host allows', async () => {
    const spy = stubFetch({
      'GET /v1/sdk/config': () => ({ data: { version: 7, reporter: { emailEnabled: true, pushEnabled: true, vapidPublicKey: 'BPub' } } }),
      'POST /v1/reports': () => ({ data: { reportId: 'abc12345-0000-0000-0000-000000000000' } }),
    });
    const fill = async (config: MushiConfig) => {
      try { Mushi.destroy(); } catch { /* none */ }
      const sdk = Mushi.init(config);
      sdk.open();
      const ta = q<HTMLTextAreaElement>('textarea.mushi-textarea')!;
      ta.value = 'The export button does nothing';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      q<HTMLButtonElement>('[data-action="submit"]')!.click();
      await vi.waitFor(() => expect(q('.mushi-success')).not.toBeNull(), { timeout: 4000 });
    };

    // Project offers both; host enables push with a service worker.
    await fill({ ...BASE, runtimeConfig: true, notifications: { webPush: { serviceWorkerPath: '/sw.js' } } });
    await vi.waitFor(() => expect(q('[data-action="email-optin"]')).not.toBeNull());
    expect(q<HTMLInputElement>('[data-action="email-optin"]')!.checked).toBe(false);
    expect(q('[data-action="notify-me"]')).not.toBeNull();

    // Host turns email off and gives no service worker: neither control.
    await fill({ ...BASE, runtimeConfig: true, notifications: { email: false } });
    // The second instance has read the project's offer before we check.
    await vi.waitFor(() => expect(hits(spy, 'GET', '/v1/sdk/config')).toBeGreaterThanOrEqual(2));
    await new Promise((r) => setTimeout(r, 50));
    expect(q('[data-action="email-optin"]')).toBeNull();
    expect(q('[data-action="notify-me"]')).toBeNull();
  });
});
