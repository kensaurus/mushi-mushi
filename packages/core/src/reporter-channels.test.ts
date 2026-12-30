import { describe, it, expect, vi, afterEach } from 'vitest';
import { createApiClient } from './api-client';
import { createReporterUpdateHub, markReporterReportRead, reporterChannels } from './reporter-channels';

const opts = {
  projectId: 'proj_test',
  apiKey: 'mushi_test_key',
  apiEndpoint: 'https://api.test.local',
  timeout: 5000,
  maxRetries: 0,
};

function okFetch(data: unknown = {}) {
  return vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify({ ok: true, data }), { status: 200 }),
  );
}

function call(spy: ReturnType<typeof okFetch>, i = 0) {
  const [url, init] = spy.mock.calls[i] as [string, RequestInit];
  const headers = init.headers as Record<string, string>;
  return { url, method: init.method, body: init.body ? JSON.parse(String(init.body)) : undefined, headers };
}

describe('reporterChannels', () => {
  afterEach(() => vi.restoreAllMocks());

  it('every call is a signed reporter request to the v2 route', async () => {
    const spy = okFetch();
    const rc = reporterChannels(createApiClient(opts));
    await rc.getUpdates('tok');
    await rc.getUpdates('tok', '2026-10-02T00:00:00Z');
    await rc.getReport('r/1', 'tok');
    await rc.markReportRead('r1', 'tok');
    await rc.markAllRead('tok');
    await rc.getPrefs('tok');
    await rc.setPrefs('tok', { email: 'a@b.co', channels: { email: true } });
    await rc.subscribePush('tok', { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'p', auth: 'a' } });
    await rc.unsubscribePush('tok', 'https://fcm.googleapis.com/x');

    const seen = spy.mock.calls.map((_, i) => {
      const c = call(spy, i);
      return `${c.method} ${c.url.replace('https://api.test.local', '')}`;
    });
    expect(seen).toEqual([
      'GET /v1/reporter/updates',
      'GET /v1/reporter/updates?since=2026-10-02T00%3A00%3A00Z',
      'GET /v1/reporter/reports/r%2F1',
      'POST /v1/reporter/reports/r1/read',
      'POST /v1/reporter/notifications/read-all',
      'GET /v1/reporter/notification-prefs',
      'PUT /v1/reporter/notification-prefs',
      'POST /v1/reporter/push-subscriptions',
      'DELETE /v1/reporter/push-subscriptions',
    ]);
    for (let i = 0; i < spy.mock.calls.length; i++) {
      const { headers } = call(spy, i);
      expect(headers['X-Reporter-Token-Hash']).toMatch(/^[0-9a-f]{64}$/);
      expect(headers['X-Reporter-Hmac']).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(call(spy, 6).body).toEqual({ email: 'a@b.co', channels: { email: true } });
    expect(call(spy, 8).body).toEqual({ endpoint: 'https://fcm.googleapis.com/x' });
  });

  it('a refused opt-in surfaces the server code instead of throwing', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({ ok: false, error: { code: 'EMAIL_NOT_AVAILABLE', message: 'not set up', reason: 'not_configured' } }),
        { status: 409 },
      ),
    );
    const res = await reporterChannels(createApiClient(opts)).setPrefs('tok', { email: 'a@b.co' });
    expect(res).toMatchObject({ ok: false, error: { code: 'EMAIL_NOT_AVAILABLE', status: 409 } });
  });

  it('a network failure resolves ok:false', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(reporterChannels(createApiClient(opts)).getUpdates('tok')).resolves.toMatchObject({ ok: false });
  });
});

describe('markReporterReportRead', () => {
  /** A server without the v2 mark-read route. */
  const noV2 = vi.fn().mockResolvedValue({ ok: false, error: { code: 'NOT_FOUND', message: 'nope', status: 404 } });

  it('uses the one-call v2 route when the server has it', async () => {
    const reporterRequest = vi.fn().mockResolvedValue({ ok: true, data: { marked_read: 3, unread_total: 0 } });
    const listNotifications = vi.fn();
    const client = { reporterRequest, listNotifications, markNotificationRead: vi.fn() };
    await expect(markReporterReportRead(client as never, 'tok', 'r1')).resolves.toEqual({ marked_read: 3, unread_total: 0 });
    expect(reporterRequest).toHaveBeenCalledWith('POST', '/v1/reporter/reports/r1/read', 'tok', {});
    expect(listNotifications).not.toHaveBeenCalled();
  });

  it('does not fall back on a non-404 failure (no N+1 storm against a struggling server)', async () => {
    const reporterRequest = vi.fn().mockResolvedValue({ ok: false, error: { code: 'HTTP_503', message: 'down', status: 503 } });
    const listNotifications = vi.fn();
    const client = { reporterRequest, listNotifications, markNotificationRead: vi.fn() };
    await expect(markReporterReportRead(client as never, 'tok', 'r1')).resolves.toBeNull();
    expect(listNotifications).not.toHaveBeenCalled();
  });

  it('falls back to the per-notification routes on an older server, marking only unread rows for that report', async () => {
    const markNotificationRead = vi.fn().mockResolvedValue({ ok: true });
    const client = {
      reporterRequest: noV2,
      listNotifications: vi.fn().mockResolvedValue({
        ok: true,
        data: {
          notifications: [
            { id: 'n1', read_at: null, payload: { reportId: 'r1' } },
            { id: 'n2', read_at: '2026-10-01T00:00:00Z', payload: { reportId: 'r1' } },
            { id: 'n3', read_at: null, payload: { reportId: 'r2' } },
            { id: 'n4', read_at: null, payload: null },
          ],
        },
      }),
      markNotificationRead,
    };
    await expect(markReporterReportRead(client as never, 'tok', 'r1')).resolves.toEqual({ marked_read: 1 });
    expect(markNotificationRead).toHaveBeenCalledTimes(1);
    expect(markNotificationRead).toHaveBeenCalledWith('n1', 'tok');
  });

  it('never throws, and resolves null on failure', async () => {
    const failing = { reporterRequest: noV2, listNotifications: vi.fn().mockRejectedValue(new Error('down')), markNotificationRead: vi.fn() };
    await expect(markReporterReportRead(failing as never, 'tok', 'r1')).resolves.toBeNull();
    const throwing = { reporterRequest: vi.fn().mockRejectedValue(new Error('boom')), listNotifications: vi.fn(), markNotificationRead: vi.fn() };
    await expect(markReporterReportRead(throwing as never, 'tok', 'r1')).resolves.toBeNull();
    const notOk = { reporterRequest: noV2, listNotifications: vi.fn().mockResolvedValue({ ok: false }), markNotificationRead: vi.fn() };
    await expect(markReporterReportRead(notOk as never, 'tok', 'r1')).resolves.toBeNull();
  });
});

describe('createReporterUpdateHub (onReporterUpdate)', () => {
  const answer = (report_id: string) => ({ report_id, kind: 'comment', preview: 'x', at: '2026-12-30T00:00:00Z' });
  const updates = { unread_total: 2, latest: [answer('r1'), answer('r2')], server_time: 'x' };
  const zero = { unread_total: 0, latest: [], server_time: expect.any(String) };

  /** A phone or page: who is here (null: their reports are closed) and a server that answers when told to. */
  function setup(token: string | null = 'a') {
    const here = { token };
    const asked: Array<{ path: string; token: string; answer: (data: unknown, ok?: boolean) => Promise<void> }> = [];
    const reporterRequest = vi.fn((_method: string, path: string, by: string) => new Promise((resolve) => {
      asked.push({
        path,
        token: by,
        answer: async (data, ok = true) => {
          resolve(ok ? { ok, data } : { ok, error: { status: 503 } });
          await tick();
        },
      });
    }));
    const hub = createReporterUpdateHub(async () => here.token, () => ({ reporterRequest, listNotifications: vi.fn(), markNotificationRead: vi.fn() }) as never);
    const cb = vi.fn();
    return { here, asked, hub, cb };
  }
  const tick = () => new Promise<void>((r) => setTimeout(r));

  it('hands a new listener the current updates, then each emit; unsubscribe stops it', async () => {
    const { asked, hub, cb } = setup();
    const off = hub.subscribe(cb);
    await tick();
    await asked[0]!.answer(updates);
    expect(cb.mock.calls).toEqual([[updates]]);
    void hub.emit();
    await tick();
    await asked[1]!.answer(updates);
    expect(cb).toHaveBeenCalledTimes(2);
    off();
    expect(hub.listenerCount()).toBe(0);
    void hub.emit();
    await tick();
    await asked[2]!.answer(updates);
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it('two asks at the same moment are one request, and each listener hears it once', async () => {
    const { asked, hub, cb } = setup();
    hub.subscribe(cb);
    const both = [hub.emit(), hub.emit()];
    await tick();
    expect(asked).toHaveLength(1);
    await asked[0]!.answer(updates);
    expect(await Promise.all(both)).toEqual([updates, updates]);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('a throwing listener does not stop the others', async () => {
    const { asked, hub, cb } = setup();
    hub.subscribe(() => { throw new Error('host bug'); });
    hub.subscribe(cb);
    await tick();
    await asked[0]!.answer(updates);
    expect(cb).toHaveBeenCalledWith(updates);
  });

  it.each([
    ['a failed request', undefined, false],
    ['an answer without a count', {}, true],
  ])('%s tells nobody, and the next ask is a new request', async (_, data, ok) => {
    const { asked, hub, cb } = setup();
    hub.subscribe(cb);
    const asking = hub.emit();
    await tick();
    await asked[0]!.answer(data, ok);
    await expect(asking).resolves.toBeNull();
    expect(cb).not.toHaveBeenCalled();
    void hub.emit();
    await tick();
    expect(asked).toHaveLength(2);
  });

  it('never throws: not without a client, and not when the client throws', async () => {
    const throwing = () => ({ reporterRequest: () => { throw new Error('boom'); } }) as never;
    for (const client of [() => null, throwing]) {
      const hub = createReporterUpdateHub(async () => 'a', client);
      await expect(hub.emit()).resolves.toBeNull();
      await expect(hub.emit()).resolves.toBeNull();
      await expect(hub.read('r1')).resolves.toBeNull();
    }
  });

  it('while the reports are closed it asks for nothing', async () => {
    const { asked, hub, cb } = setup(null);
    hub.subscribe(cb);
    await expect(hub.emit()).resolves.toBeNull();
    await expect(hub.read('r1')).resolves.toBeNull();
    expect(asked).toHaveLength(0);
    expect(cb).not.toHaveBeenCalled();
  });

  it('what was asked for the last person reaches nobody, also when it comes after the next answer', async () => {
    const { here, asked, hub, cb } = setup();
    hub.subscribe(cb);
    const last = hub.emit();
    await tick();
    here.token = 'b';
    hub.clear();
    expect(cb.mock.calls).toEqual([[zero]]);
    const next = hub.emit();
    await tick();
    expect(asked.map((a) => a.token)).toEqual(['a', 'b']);
    const own = { ...updates, unread_total: 1 };
    await asked[1]!.answer(own);
    await asked[0]!.answer(updates);
    expect(await Promise.all([last, next])).toEqual([null, own]);
    expect(cb.mock.calls).toEqual([[zero], [own]]);
  });

  it('a report that was read: the new total from the same answer, without asking again', async () => {
    const { asked, hub, cb } = setup();
    hub.subscribe(cb);
    await tick();
    await asked[0]!.answer(updates);
    const read = hub.read('r1');
    await tick();
    await asked[1]!.answer({ marked_read: 1, unread_total: 1 });
    await expect(read).resolves.toEqual({ marked_read: 1, unread_total: 1 });
    expect(cb).toHaveBeenLastCalledWith({ unread_total: 1, latest: [answer('r2')], server_time: expect.any(String) });
    expect(asked).toHaveLength(2);
  });

  it('a total the server could not count is asked for, and only while somebody listens', async () => {
    const { asked, hub, cb } = setup();
    void hub.read('r1');
    await tick();
    await asked[0]!.answer({ marked_read: 1, unread_total: null });
    expect(asked).toHaveLength(1);
    hub.subscribe(cb);
    await tick();
    await asked[1]!.answer(updates);
    void hub.read('r1');
    await tick();
    await asked[2]!.answer({ marked_read: 1, unread_total: null });
    expect(asked.map((a) => a.path)[3]).toBe('/v1/reporter/updates');
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('an answer on its way when a report was read may still count it: asked again', async () => {
    const { asked, hub, cb } = setup();
    hub.subscribe(cb);
    await tick();
    void hub.read('r1');
    await tick();
    await asked[1]!.answer({ marked_read: 1, unread_total: 1 });
    await asked[0]!.answer(updates);
    const now = { ...updates, unread_total: 1, latest: [answer('r2')] };
    await asked[2]!.answer(now);
    expect(cb.mock.calls.map(([u]) => u.unread_total)).toEqual([1, 1]);
  });

  it('a "read" of the last person changes nothing for the next one', async () => {
    const { here, asked, hub, cb } = setup();
    void hub.read('r1');
    await tick();
    here.token = 'b';
    hub.subscribe(cb);
    await tick();
    await asked[1]!.answer(updates);
    await asked[0]!.answer({ marked_read: 1, unread_total: 5 });
    expect(cb.mock.calls).toEqual([[updates]]);
  });
});
