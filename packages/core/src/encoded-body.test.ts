import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeBody, ENCODED_BODY_FIELD, ENCODED_BODY_TYPE, refusedByHost, sendJson } from './encoded-body';
import type { MushiReport } from './types';

const TEXTS = ['The page stays white after "Save".', 'Two\nlines\tand a tab', '保存すると画面が白くなる 😀'];
/** A 403 that is not from the API: a page, without CORS headers. */
const hostPage = () => new Response('<!DOCTYPE html><html></html>', { status: 403, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const decode = (body: unknown) => Buffer.from((JSON.parse(String(body)) as Record<string, string>)[ENCODED_BODY_FIELD]!, 'base64').toString('utf8');

const report = (description: string) =>
  ({
    id: 'rpt_1',
    projectId: 'proj_test',
    category: 'bug',
    description,
    environment: { url: 'https://example.com' },
    metadata: { user: { id: 'u1' } },
    reporterToken: 'tok',
    createdAt: new Date().toISOString(),
  }) as unknown as MushiReport;

describe('sendJson', () => {
  const init = { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mushi-Api-Key': 'k' }, body: '{"a":1}' };

  it('sends the same body once more, encoded, to the same address with the same key', async () => {
    const doFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(hostPage()).mockResolvedValueOnce(json({ ok: true }));
    expect((await sendJson('https://x/v1/reports', init, doFetch)).status).toBe(200);
    expect(doFetch.mock.calls[1]).toEqual([
      'https://x/v1/reports',
      { method: 'POST', headers: { 'Content-Type': ENCODED_BODY_TYPE, 'X-Mushi-Api-Key': 'k' }, body: encodeBody('{"a":1}') },
    ]);
  });

  it('gives the refusal back when the encoded body is refused too, after two requests', async () => {
    const doFetch = vi.fn<typeof fetch>().mockImplementation(async () => hostPage());
    expect(refusedByHost(await sendJson('https://x/v1/reports', init, doFetch))).toBe(true);
    expect(doFetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['our own 403', () => json({ ok: false, error: { code: 'INSUFFICIENT_SCOPE' } }, 403)],
    ['our own 401', () => json({ ok: false, error: { code: 'INVALID_API_KEY' } }, 401)],
    ['a page with another status', () => new Response('<html></html>', { status: 502, headers: { 'Content-Type': 'text/html' } })],
  ])('never sends %s a second time', async (_name, answer) => {
    const doFetch = vi.fn<typeof fetch>().mockImplementation(async () => answer());
    await sendJson('https://x/v1/reports', init, doFetch);
    expect(doFetch).toHaveBeenCalledTimes(1);
  });

  it('in a page, where fetch rejects instead, sends the encoded form once; elsewhere the error goes to the caller', async () => {
    const failed = new TypeError('Failed to fetch');
    const doFetch = vi.fn<typeof fetch>().mockRejectedValueOnce(failed).mockResolvedValueOnce(json({ ok: true }));
    vi.stubGlobal('document', {});
    try {
      expect((await sendJson('https://x/v1/reports', init, doFetch)).status).toBe(200);
      expect(doFetch.mock.calls[1]![1]!.body).toBe(encodeBody('{"a":1}'));
      const aborted = vi.fn<typeof fetch>().mockRejectedValue(new DOMException('timeout', 'AbortError'));
      await expect(sendJson('https://x/v1/reports', init, aborted)).rejects.toThrow('timeout');
      expect(aborted).toHaveBeenCalledTimes(1);
      vi.stubGlobal('document', undefined);
      const node = vi.fn<typeof fetch>().mockRejectedValue(failed);
      await expect(sendJson('https://x/v1/reports', init, node)).rejects.toBe(failed);
      expect(node).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([400, 413, 415, 422])('a server that does not understand the encoded form (%i) changes nothing for the caller', async (status) => {
    const old = () => json({ error: { code: 'VALIDATION_ERROR' } }, status);
    const refused = vi.fn<typeof fetch>().mockResolvedValueOnce(hostPage()).mockResolvedValueOnce(old());
    expect(refusedByHost(await sendJson('https://x/v1/reports', init, refused))).toBe(true);
    vi.stubGlobal('document', {});
    try {
      const failed = new TypeError('Failed to fetch');
      const lost = vi.fn<typeof fetch>().mockRejectedValueOnce(failed).mockResolvedValueOnce(old());
      await expect(sendJson('https://x/v1/reports', init, lost)).rejects.toBe(failed);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe('for anything but a report, it asks the server first', () => {
    const API = 'https://x.test/functions/v1/api';
    /** Refuses the plain form; `health` is what the server says about the encoded one. */
    const server = (health: () => Response | Promise<Response>, answer = () => json({ ok: true })) =>
      vi.fn<typeof fetch>().mockImplementation(async (url, i) => {
        if (String(url) === `${API}/health`) return health();
        return (i!.headers as Record<string, string>)['Content-Type'] === ENCODED_BODY_TYPE ? answer() : hostPage();
      });
    const urls = (f: ReturnType<typeof server>) => f.mock.calls.map(([url]) => String(url).slice(API.length));
    let send: typeof sendJson;
    beforeEach(async () => {
      vi.resetModules(); // a yes is remembered
      send = (await import('./encoded-body')).sendJson;
    });

    it('a server that reads the form gets it, and is asked once', async () => {
      const f = server(() => json({ status: 'ok', encoded_body: true }));
      expect((await send(`${API}/v1/admin/a?x=/v1/b`, init, f)).status).toBe(200);
      expect((await send(`${API}/v1/admin/c`, init, f)).status).toBe(200);
      expect(urls(f)).toEqual(['/v1/admin/a?x=/v1/b', '/health', '/v1/admin/a?x=/v1/b', '/v1/admin/c', '/v1/admin/c']);
    });

    it.each([
      ['an older server', async () => json({ status: 'ok' })],
      ['a page instead of an answer', async () => hostPage()],
      ['no answer', async () => Promise.reject(new TypeError('fetch failed'))],
    ])('%s: the form is never sent, because the route could act without what we sent', async (_name, health) => {
      const f = server(health);
      expect(refusedByHost(await send(`${API}/v1/admin/a`, init, f))).toBe(true);
      expect(urls(f)).toEqual(['/v1/admin/a', '/health']);
      await send(`${API}/v1/admin/a`, init, f);
      expect(urls(f)).toHaveLength(4); // only a yes is remembered
    });

    it('the answer of a server that reads the form is the answer, a 400 too', async () => {
      const f = server(() => json({ encoded_body: true }), () => json({ error: { code: 'VALIDATION_ERROR' } }, 400));
      expect((await send(`${API}/v1/admin/a`, init, f)).status).toBe(400);
    });

    it.each([
      [401, 'INVALID_API_KEY'],
      [403, 'INSUFFICIENT_SCOPE'],
    ])('our own %i is final: no question and no second try', async (status, code) => {
      const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ ok: false, error: { code } }, status));
      expect((await send(`${API}/v1/admin/a`, init, f)).status).toBe(status);
      expect(urls(f)).toEqual(['/v1/admin/a']);
    });

    it('a page whose connection fails gets that error, not one about the question', async () => {
      const failed = new TypeError('Failed to fetch');
      const f = vi.fn<typeof fetch>().mockRejectedValueOnce(failed).mockRejectedValue(new TypeError('health'));
      vi.stubGlobal('document', {});
      try {
        await expect(send(`${API}/v1/admin/a`, init, f)).rejects.toBe(failed);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('a report needs no question', async () => {
      const f = server(() => json({}));
      await send(`${API}/v1/reports`, init, f);
      expect(urls(f)).toEqual(['/v1/reports', '/v1/reports']);
    });
  });

  it('where the platform cannot encode, the refusal comes back after one request', async () => {
    vi.stubGlobal('btoa', undefined);
    try {
      const doFetch = vi.fn<typeof fetch>().mockImplementation(async () => hostPage());
      expect(refusedByHost(await sendJson('https://x/v1/reports', init, doFetch))).toBe(true);
      expect(doFetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('encodes a report of several megabytes', () => {
    const big = JSON.stringify({ s: '画'.repeat(1_300_000) });
    expect(decode(encodeBody(big))).toBe(big);
  });
});

describe('the API client', () => {
  const fetchSpy = vi.fn<typeof fetch>();
  let errors: ReturnType<typeof vi.spyOn>;
  let warns: ReturnType<typeof vi.spyOn>;

  async function client(maxRetries = 1) {
    vi.resetModules(); // the one-time console lines start fresh
    const { createApiClient } = await import('./api-client');
    return createApiClient({
      projectId: 'proj_test',
      apiKey: 'k',
      apiEndpoint: 'https://api.test.local',
      maxRetries,
      getUserToken: () => 'signed',
      getUserId: () => 'u1',
      circuitBreaker: { threshold: 1 },
    });
  }
  const sent = (i: number) => {
    const init = fetchSpy.mock.calls[i]![1] as RequestInit & { headers: Record<string, string> };
    return { type: init.headers['Content-Type'], headers: init.headers, body: init.body };
  };

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 200 });
    fetchSpy.mockReset();
    vi.stubGlobal('fetch', fetchSpy);
    errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    warns = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each(TEXTS)('a refusal it can read: the report arrives encoded, with its identity: %s', async (text) => {
    fetchSpy.mockResolvedValueOnce(hostPage()).mockResolvedValueOnce(json({ reportId: 'rpt_1' }));
    const res = await (await client(0)).submitReport(report(text), true);
    expect(res).toEqual({ ok: true, data: { reportId: 'rpt_1' } });
    expect(sent(0).type).toBe('application/json');
    expect(sent(1).type).toBe(ENCODED_BODY_TYPE);
    expect(decode(sent(1).body)).toBe(sent(0).body);
    expect((JSON.parse(String(sent(0).body)) as MushiReport).description).toBe(text);
    expect(sent(1).headers).toMatchObject({ 'X-Mushi-Api-Key': 'k', 'X-Mushi-Project': 'proj_test', 'X-Mushi-User-Token': 'signed' });
    expect(errors).not.toHaveBeenCalled();
  });

  it('a refusal a page cannot read (fetch rejects): the next try is the encoded one', async () => {
    fetchSpy.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(json({ reportId: 'rpt_1' }));
    expect((await (await client()).submitReport(report(TEXTS[0]!))).ok).toBe(true);
    expect(decode(sent(1).body)).toBe(sent(0).body);
  });

  it('outside a page a failed connection is only that: the next try is the same request', async () => {
    vi.stubGlobal('document', undefined);
    fetchSpy.mockRejectedValueOnce(new TypeError('Network request failed')).mockResolvedValueOnce(json({ reportId: 'rpt_1' }));
    await (await client()).submitReport(report('x'));
    expect(sent(1).body).toBe(sent(0).body);
    expect(sent(1).type).toBe('application/json');
  });

  it('refused in both forms: says so, never blames the key, and leaves the way open for other reports', async () => {
    fetchSpy.mockImplementation(async () => hostPage());
    const c = await client();
    const res = await c.submitReport(report(TEXTS[0]!));
    expect(res).toEqual({ ok: false, error: { code: 'HOST_REFUSED', message: expect.stringContaining("not accepted on the way to Mushi Mushi") } });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(warns).toHaveBeenCalledWith(expect.stringContaining("not accepted on the way to Mushi Mushi"));
    expect(errors).not.toHaveBeenCalled();
    // The breaker (threshold 1 here) did not open.
    fetchSpy.mockReset().mockResolvedValueOnce(json({ reportId: 'rpt_2' }));
    expect((await c.submitReport(report('plain'))).ok).toBe(true);
  });

  describe('with a server too old to read the encoded form', () => {
    /** Answers as a release without ADR 0155: `lose` plain sends get no answer, `refuse` get a page. */
    function olderServer(status: number, { lose = 0, refuse = 0 }) {
      const stored: string[] = [];
      fetchSpy.mockImplementation(async (url, init) => {
        const { headers, body } = init as { headers: Record<string, string>; body?: string };
        if (String(url).endsWith('/v1/sdk/config')) return json({ ok: true, data: { enabled: true } });
        if (headers['Content-Type'] === ENCODED_BODY_TYPE) return json({ ok: false, error: { code: 'VALIDATION_ERROR' } }, status);
        if (refuse-- > 0) return hostPage();
        if (lose-- > 0) throw new TypeError('Failed to fetch');
        stored.push(body!);
        return json({ reportId: 'rpt_1' });
      });
      return stored;
    }
    const types = () => fetchSpy.mock.calls.filter(([url]) => String(url).endsWith('/v1/reports')).map((_, i, all) => (all[i]![1]!.headers as Record<string, string>)['Content-Type']);
    const PLAIN = 'application/json';

    it.each([400, 413, 415, 422])('a lost connection: %i to the encoded try is not the end, the next one is plain and arrives', async (status) => {
      const stored = olderServer(status, { lose: 1 });
      expect((await (await client(2)).submitReport(report('x'))).ok).toBe(true);
      expect(types()).toEqual([PLAIN, ENCODED_BODY_TYPE, PLAIN]);
      expect(stored).toHaveLength(1);
    });

    it.each([400, 415])('no try left after the %i: the report counts as not sent, never as a bad one', async (status) => {
      olderServer(status, { lose: 1 });
      const c = await client(1);
      expect((await c.submitReport(report('x'))).error).toEqual({ code: 'NETWORK_ERROR', message: expect.any(String) });
      expect((await c.submitReport(report('x'))).ok).toBe(true);
    });

    it('once the config has answered, it never gets the encoded form', async () => {
      const stored = olderServer(400, { lose: 1 });
      const c = await client();
      await c.getSdkConfig();
      expect((await c.submitReport(report('x'))).ok).toBe(true);
      expect(types()).toEqual([PLAIN, PLAIN]);
      expect(stored).toHaveLength(1);
    });

    it.each([400, 415])('a report that does not get through: %i to the encoded form keeps the report', async (status) => {
      olderServer(status, { refuse: 1 });
      const c = await client();
      expect((await c.submitReport(report(TEXTS[0]!))).error).toEqual({ code: 'HOST_REFUSED', message: expect.any(String) });
      expect((await c.submitReport(report(TEXTS[0]!))).ok).toBe(true);
    });
  });

  it('a server whose config says it reads the form gets it after a failed connection', async () => {
    fetchSpy.mockResolvedValueOnce(json({ ok: true, data: { encodedBody: true } })).mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(json({ reportId: 'rpt_1' }));
    const c = await client();
    await c.getSdkConfig();
    expect((await c.submitReport(report(TEXTS[0]!))).ok).toBe(true);
    expect(sent(2).type).toBe(ENCODED_BODY_TYPE);
  });

  it('before the config has answered, only a report goes out encoded: an older route could act without what we sent', async () => {
    const c = await client(0);
    const reopen = () => c.reopenReporterReport('rpt_1', 'tok', 'note');
    fetchSpy.mockImplementation(async (_url, init) => ((init!.headers as Record<string, string>)['Content-Type'] === ENCODED_BODY_TYPE ? json({ ok: true }) : hostPage()));
    expect((await reopen()).error?.code).toBe('HOST_REFUSED');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    fetchSpy.mockResolvedValueOnce(json({ ok: true, data: { encodedBody: true } }));
    await c.getSdkConfig();
    expect((await reopen()).ok).toBe(true);
  });

  it('before the config has answered, a lost connection is tried again plain, except for a report', async () => {
    fetchSpy.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(json({ ok: true }));
    await (await client()).submitActivity('u1', [{ action: 'x' }] as never);
    expect(fetchSpy.mock.calls.length).toBeGreaterThan(1);
    expect(sent(1).type).toBe('application/json');
  });

  it('our own answers keep their meaning, to an encoded body too', async () => {
    fetchSpy.mockResolvedValueOnce(json({ ok: false, error: { code: 'INSUFFICIENT_SCOPE', message: 'm' } }, 403));
    const c = await client();
    expect((await c.submitReport(report('x'))).error).toEqual({ code: 'INSUFFICIENT_SCOPE', message: 'm', status: 403 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('Credentials rejected (HTTP 403)'));

    fetchSpy.mockReset().mockResolvedValueOnce(hostPage()).mockResolvedValueOnce(json({ ok: false, error: { code: 'INVALID_API_KEY', message: 'm' } }, 401));
    expect((await c.submitReport(report(TEXTS[0]!))).error).toMatchObject({ code: 'INVALID_API_KEY', status: 401 });
  });

  it('a read has nothing to encode', async () => {
    fetchSpy.mockImplementation(async () => hostPage());
    expect((await (await client()).getReportStatus('rpt_1')).error?.code).toBe('HOST_REFUSED');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
