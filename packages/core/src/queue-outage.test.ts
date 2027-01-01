/**
 * A report saved on the page while the server has trouble: nothing of that is the report's fault, so
 * only its age ends it. The real API client and the real queue, on a clock that runs by itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from './api-client';
import { createOfflineQueue, type OfflineQueue } from './queue';
import type { MushiReport } from './types';

const HOUR = 60 * 60_000;
type Answer = () => Response;
const answer = (status: number, code: string, message = 'x'): Answer => () =>
  Response.json(status < 300 ? { ok: true, data: { reportId: 'r' } } : { ok: false, error: { code, message } }, { status });
const fine = answer(201, '');
const noConnection: Answer = () => { throw new TypeError('Failed to fetch'); };

const report = (id: string) =>
  ({ id, projectId: 'p1', category: 'bug', description: 'The pay button does nothing', environment: {}, createdAt: new Date().toISOString() }) as unknown as MushiReport;

describe('a saved report while the server has trouble', () => {
  let respond: (id: string) => Response;
  let sent: Array<{ id: string; at: number }>;
  let start: number;
  let queue: OfflineQueue;
  let output: unknown[][];

  /** A page with this queue on it, as the web SDK opens it: a pass at once, then one look every 30 s. */
  function openPage(): OfflineQueue {
    const client = createApiClient({ projectId: 'p1', apiKey: 'k', apiEndpoint: 'https://example.invalid' });
    const q = createOfflineQueue({ encryptAtRest: false }, 'p1');
    q.startAutoSync(client);
    void q.flush(client);
    return q;
  }
  const closePage = () => queue.stopAutoSync();
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(async () => {
    vi.stubGlobal('indexedDB', undefined);
    localStorage.clear();
    vi.useFakeTimers({ now: new Date('2027-01-01T00:00:00Z') });
    output = [];
    for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...a) => void output.push(a));
    sent = [];
    start = Date.now();
    respond = () => fine();
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const body = String(init.body);
      const id = /"id":"([^"]+)"/.exec(body)?.[1] ?? 'encoded';
      sent.push({ id, at: Date.now() - start });
      return respond(id);
    });
    await createOfflineQueue({ encryptAtRest: false }, 'p1').enqueue(report('a'));
  });
  afterEach(() => {
    closePage();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each<[string, Answer]>([
    ['503, the database is down', answer(503, 'AUTH_UNAVAILABLE')],
    ['500', answer(500, 'INTERNAL_ERROR')],
    // A gateway page, and codes that on a 400 mean "never send it again".
    ['502 without a body', () => new Response('', { status: 502 })],
    ['503 with INGEST_ERROR', answer(503, 'INGEST_ERROR', 'validation is not available')],
    // The limiter answers 429 when it can't reach its database.
    ['429', answer(429, 'RATE_LIMITED')],
    ['no connection', noConnection],
  ])('%s for 20 hours: still there, then it arrives', async (_, outage) => {
    respond = outage;
    queue = openPage();
    await wait(20 * HOUR);
    expect(await queue.size()).toBe(1);
    // Each call is one line the browser writes in the page's console. 8 tries every 30 s would be 7,200.
    expect(sent.length).toBeLessThan(260);
    expect(sent.filter((s) => s.at < HOUR).length).toBeLessThan(45);
    expect(output).toEqual([]);

    respond = fine;
    const before = sent.length;
    await wait(31 * 60_000);
    expect(await queue.size()).toBe(0);
    expect(sent.length).toBe(before + 1);
  });

  it('down for 6 minutes: it arrives within 10 more', async () => {
    respond = answer(503, 'AUTH_UNAVAILABLE');
    queue = openPage();
    await wait(6 * 60_000);
    respond = fine;
    await wait(10 * 60_000);
    expect(await queue.size()).toBe(0);
  });

  it('a browser store that can not delete: the console still says it once, not in every pass', async () => {
    respond = answer(503, 'AUTH_UNAVAILABLE');
    queue = openPage();
    await wait(23 * HOUR);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    output.length = 0;
    await wait(3 * HOUR);
    expect(await queue.size()).toBe(1);
    expect(output.filter((line) => JSON.stringify(line).includes('24 hours'))).toHaveLength(1);
  });

  it('still down after 24 hours: dropped, and the console says so once', async () => {
    respond = answer(503, 'AUTH_UNAVAILABLE');
    queue = openPage();
    await wait(23.9 * HOUR);
    expect(await queue.size()).toBe(1);
    await wait(1 * HOUR);
    expect(await queue.size()).toBe(0);
    expect(output).toHaveLength(1);
    expect(JSON.stringify(output)).toContain('24 hours');
  });

  it('a saved report without a readable date gets one, so it ends as well', async () => {
    localStorage.setItem('mushi_offline_queue', JSON.stringify([report('old')]));
    respond = noConnection;
    queue = openPage();
    await wait(25 * HOUR);
    expect(await queue.size()).toBe(0);
  });

  it.each<[number, string]>([[400, 'INGEST_ERROR'], [400, 'PROJECT_MISMATCH'], [413, 'PAYLOAD_TOO_LARGE'], [422, 'VALIDATION_ERROR']])(
    '%i %s: the server will never take it, so one try and it goes',
    async (status, code) => {
      respond = answer(status, code);
      queue = openPage();
      await wait(HOUR);
      expect(sent).toHaveLength(1);
      expect(await queue.size()).toBe(0);
    },
  );

  it('the next page does not ask a server that just answered 503 again', async () => {
    respond = answer(503, 'AUTH_UNAVAILABLE');
    queue = openPage();
    await wait(10_000);
    const first = sent.length;
    for (let i = 0; i < 5; i++) {
      closePage();
      queue = openPage();
      await wait(1_000);
    }
    expect(sent.length).toBe(first);
  });

  it('back online: it goes within a minute and a half, whatever the wait was', async () => {
    respond = noConnection;
    queue = openPage();
    await wait(5 * HOUR);
    respond = fine;
    window.dispatchEvent(new Event('online'));
    // Mostly at once. A try that failed just before leaves the client's own 30 s pause, or a wait of a minute.
    await wait(95_000);
    expect(await queue.size()).toBe(0);
  });

  it('many saved reports: one is tried, not all of them', async () => {
    queue = createOfflineQueue({ encryptAtRest: false }, 'p1');
    for (const id of ['b', 'c', 'd', 'e']) await queue.enqueue(report(id));
    respond = answer(503, 'AUTH_UNAVAILABLE');
    queue = openPage();
    await wait(25_000);
    expect(new Set(sent.map((s) => s.id)).size).toBe(1);
    respond = fine;
    await wait(10 * 60_000);
    expect(await queue.size()).toBe(0);
  });

  it('one report alone makes the server fail: the others still arrive', async () => {
    queue = createOfflineQueue({ encryptAtRest: false }, 'p1');
    for (const id of ['b', 'c']) await queue.enqueue(report(id));
    respond = (id) => (id === 'a' ? answer(500, 'INTERNAL_ERROR')() : fine());
    queue = openPage();
    await wait(5 * 60_000);
    expect(new Set(sent.map((s) => s.id))).toEqual(new Set(['a', 'b', 'c']));
    expect(await queue.size()).toBe(1);
  });
});
