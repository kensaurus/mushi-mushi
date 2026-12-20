import { describe, it, expect, afterEach } from 'vitest';
import {
  createDiscoveryCapture,
  deriveRoute,
  normalizeRoute,
  normalizeSegment,
  type DiscoveryEvent,
} from './discovery';

describe('normalizeSegment', () => {
  it('collapses opaque ids, keeps human slugs', () => {
    expect(normalizeSegment('123')).toBe('[id]');
    expect(normalizeSegment('a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d')).toBe('[id]');
    expect(normalizeSegment('thai-language')).toBe('thai-language');
  });
});

describe('deriveRoute (hash-router awareness)', () => {
  it('uses the pathname when there is no hash route', () => {
    expect(deriveRoute('/articles/42', '', undefined)).toBe('/articles/[id]');
  });

  it('ignores pure anchors and keeps the pathname', () => {
    expect(deriveRoute('/docs/setup', '#install', undefined)).toBe('/docs/setup');
  });

  it('derives the route from a RealWorld-style hash route', () => {
    expect(deriveRoute('/', '#/login', undefined)).toBe('/#/login');
    expect(deriveRoute('/', '#/', undefined)).toBe('/#/');
    expect(deriveRoute('/', '#/article/12345', undefined)).toBe('/#/article/[id]');
  });

  it('strips the hash query before templating', () => {
    expect(deriveRoute('/', '#/?tag=dragons', undefined)).toBe('/#/');
    expect(deriveRoute('/', '#/search?q=x', undefined)).toBe('/#/search');
  });

  it('matches host templates authored with or without the /# prefix', () => {
    expect(
      deriveRoute('/', '#/article/how-to-train', ['/#/article/[slug]']),
    ).toBe('/#/article/[slug]');
    expect(
      deriveRoute('/', '#/profile/jake', ['/profile/[username]']),
    ).toBe('/#/profile/[username]');
  });

  it('normalizeRoute is unchanged for path routers', () => {
    expect(normalizeRoute('/practice/abc-123/', ['/practice/[id]'])).toBe('/practice/[id]');
  });
});

describe('createDiscoveryCapture (hashchange subscription)', () => {
  let capture: ReturnType<typeof createDiscoveryCapture> | null = null;

  afterEach(() => {
    capture?.destroy();
    capture = null;
    history.pushState({}, '', '/');
  });

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  /**
   * Poll until `predicate` holds. `createDiscoveryCapture` debounces its first
   * emission by 100ms (see discovery.ts), and these tests used to sleep a flat
   * 150ms. That 50ms margin is not enough when several vitest workers share a
   * loaded machine: the timer fires late, the assertion runs against an empty
   * array, and the suite fails perhaps one run in three. Polling removes the
   * race without weakening a single assertion — every expect() below is
   * unchanged, and a genuine regression still fails: the timeout throws, so
   * the failure names the condition that never held rather than surfacing as
   * a later assertion against an unready state.
   */
  const waitFor = async (predicate: () => boolean, timeoutMs = 3000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await wait(10);
    }
    if (predicate()) return;
    throw new Error(`waitFor timed out after ${timeoutMs}ms: ${predicate.toString()}`);
  };

  it('emits a new inventory event when the hash route changes', async () => {
    history.pushState({}, '', '/#/');
    const events: DiscoveryEvent[] = [];
    capture = createDiscoveryCapture({
      config: { enabled: true, throttleMs: 0 },
      getRecentNetworkPaths: () => [],
      getUserId: () => null,
      getSessionId: () => 'sess-1',
      onEvent: (e) => events.push(e),
    });
    await waitFor(() => events.length > 0); // initial 100ms debounce
    history.pushState({}, '', '/#/article/98765');
    window.dispatchEvent(new Event('hashchange'));
    await waitFor(() => events.some((e) => e.route === '/#/article/[id]'));

    const routes = events.map((e) => e.route);
    expect(routes).toContain('/#/');
    expect(routes).toContain('/#/article/[id]');
  });

  it('collects query-param keys from inside the hash fragment (keys only)', async () => {
    history.pushState({}, '', '/#/?tag=dragons&limit=10');
    const events: DiscoveryEvent[] = [];
    capture = createDiscoveryCapture({
      config: { enabled: true, throttleMs: 0 },
      getRecentNetworkPaths: () => [],
      getUserId: () => null,
      getSessionId: () => 'sess-2',
      onEvent: (e) => events.push(e),
    });
    await waitFor(() => events.length > 0);

    expect(events.length).toBeGreaterThan(0);
    const e = events[events.length - 1]!;
    expect(e.query_param_keys).toEqual(['limit', 'tag']);
    expect(JSON.stringify(e)).not.toContain('dragons');
  });
});

describe('createDiscoveryCapture: private areas and personal data', () => {
  let capture: ReturnType<typeof createDiscoveryCapture> | null = null;
  const title = document.title;
  afterEach(() => {
    capture?.destroy();
    capture = null;
    document.body.innerHTML = '';
    document.title = title;
    history.pushState({}, '', '/');
  });

  async function emitted(paths: string[] = []): Promise<DiscoveryEvent> {
    const events: DiscoveryEvent[] = [];
    // The SDK's defaults: the private floor and core's PII scrubber.
    capture = createDiscoveryCapture({
      config: { enabled: true, throttleMs: 0 },
      getRecentNetworkPaths: () => paths,
      getUserId: () => null,
      getSessionId: () => 'sess-p',
      onEvent: (e) => events.push(e),
    });
    const deadline = Date.now() + 3000;
    while (events.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    expect(events.length).toBeGreaterThan(0);
    return events.at(-1)!;
  }

  it.each(['data-mushi-private', 'data-private', 'data-mushi-mask', 'data-mushi-redact'])(
    'a heading inside %s is skipped: the summary falls back to the title',
    async (attr) => {
      document.title = 'Orders';
      document.body.innerHTML = `<section ${attr}><h1>Balance for Jane Doe</h1></section>`;
      const e = await emitted();
      expect(e.dom_summary).toBe('Orders');
      expect(JSON.stringify(e)).not.toContain('Jane Doe');
    },
  );

  it('the title and the summary lose emails, tokens and sign-in codes', async () => {
    document.title = 'Welcome jake@example.com';
    document.body.innerHTML = '<h1>Token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl for jake@example.com</h1>';
    const e = await emitted();
    const sent = JSON.stringify(e);
    expect(sent).not.toContain('jake@example.com');
    expect(sent).not.toContain('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl');
    expect(e.page_title).toMatch(/^Welcome \[/);
  });

  it('a main area holding a private one gives no text', async () => {
    document.title = '';
    document.body.innerHTML = '<main>Your card <b data-mushi-private>4111 1111 1111 1111</b></main>';
    const e = await emitted();
    expect(e.dom_summary).toBeNull();
  });

  it('test ids inside a private area are left out; the rest are kept', async () => {
    document.body.innerHTML = '<div data-testid="shell"><section data-mushi-private><b data-testid="acct-jane-doe">x</b></section></div>';
    const e = await emitted();
    expect(e.testids).toEqual(['shell']);
  });

  it('network paths are scrubbed; an ID path is kept', async () => {
    const e = await emitted(['/api/users/jake@example.com/orders', '/api/orders/2024-1234-5678']);
    expect(e.network_paths).toEqual(['/api/users/[REDACTED_EMAIL]/orders', '/api/orders/2024-1234-5678']);
  });
});
