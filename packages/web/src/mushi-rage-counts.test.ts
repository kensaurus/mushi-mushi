/**
 * FILE: packages/web/src/mushi-rage-counts.test.ts
 * PURPOSE: Rage clicks per session, end to end (Mushi.init → detector → session tracker → wire),
 *          review r3 P2-1 / decision D26 (lead, on the owner's delegation). The rage-click prompt
 *          only opened the widget, so nothing reached the server unless the person then sent a
 *          report. Now each session counts them, whether the prompt is on or off, and sends the
 *          number (and nothing else) with its own session requests.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Mushi } from './mushi';
import type { MushiConfig } from '@mushi-mushi/core';

const CONFIG: MushiConfig = {
  projectId: '00000000-0000-0000-0000-000000000078',
  apiKey: 'mushi_test_key_abcdefghijklmnop',
  runtimeConfig: false,
};
const PROMPT_OFF = { rageClick: false, longTask: false, apiCascade: false } as const;
const PROMPT_ON = { rageClick: true, longTask: false, apiCascade: false } as const;

function destroyQuietly(): void {
  try {
    Mushi.destroy();
  } catch {
    /* no instance */
  }
}

function sessionBodies(spy: ReturnType<typeof vi.fn>): Array<Record<string, unknown>> {
  return spy.mock.calls
    .filter(([input]) => (typeof input === 'string' ? input : (input as Request).url).includes('/v1/sdk/session'))
    .map(([, init]) => {
      const raw = (init as RequestInit | undefined)?.body;
      return typeof raw === 'string' ? (JSON.parse(raw) as Record<string, unknown>) : {};
    });
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

function rageBurst(): void {
  const el = document.getElementById('dead')!;
  for (let i = 0; i < 3; i++) {
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 10, clientY: 10 }));
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 10, detail: 1 }));
  }
}

function hide(): void {
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', writable: true, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('rage clicks per session reach the session requests', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    destroyQuietly();
    localStorage.clear();
    sessionStorage.clear();
    document.body.innerHTML = '<button id="dead">Save</button>';
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
      }),
    });
    fetchSpy = vi.fn(async () => new Response(JSON.stringify({ ok: true, data: { accepted: true } }), { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    destroyQuietly();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', writable: true, configurable: true });
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  for (const [label, proactive] of [['off', PROMPT_OFF], ['on', PROMPT_ON]] as const) {
    it(`with the rage-click prompt ${label}, a burst is counted once and sent as a number only`, async () => {
      Mushi.init({ ...CONFIG, proactive });
      await settle();
      rageBurst();
      hide();
      await settle();

      const bodies = sessionBodies(fetchSpy);
      expect(bodies[0]).toMatchObject({ kind: 'session_start', rage_clicks: 0 });
      const end = bodies.find((b) => b.kind === 'session_end');
      expect(end?.rage_clicks).toBe(1);
      // No element, label or position left the page with it.
      expect(JSON.stringify(bodies)).not.toMatch(/BUTTON|"Save"|"dead"/);
    });
  }

  it('page vitals go with the session requests, as numbers, and not when capture.performance is off', async () => {
    const observe = (type: string, entry: object) => {
      vi.stubGlobal('PerformanceObserver', class {
        static supportedEntryTypes = ['layout-shift'];
        constructor(private cb: (list: { getEntries: () => object[] }) => void) {}
        observe(o: { type: string }) {
          if (o.type === type) this.cb({ getEntries: () => [entry] });
        }
        disconnect() {}
      });
    };
    observe('largest-contentful-paint', { startTime: 1234.5, element: document.getElementById('dead') });
    Mushi.init({ ...CONFIG, proactive: PROMPT_OFF });
    await settle();
    hide();
    await settle();
    const bodies = sessionBodies(fetchSpy);
    expect(bodies[0]).not.toHaveProperty('lcp_ms');
    expect(bodies.find((b) => b.kind === 'session_end')).toMatchObject({ lcp_ms: 1235, cls: 0 });
    expect(JSON.stringify(bodies)).not.toMatch(/BUTTON|"dead"/);

    destroyQuietly();
    fetchSpy.mockClear();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', writable: true, configurable: true });
    Mushi.init({ ...CONFIG, proactive: PROMPT_OFF, capture: { performance: false } });
    await settle();
    hide();
    await settle();
    const off = sessionBodies(fetchSpy).find((b) => b.kind === 'session_end');
    expect(off).toBeDefined();
    expect(off).not.toHaveProperty('lcp_ms');
    expect(off).not.toHaveProperty('cls');
  });

  it('two page loads in one session: the clicks add up, the page speed stays the first page\'s', async () => {
    let lcp = 1200;
    vi.stubGlobal('PerformanceObserver', class {
      static supportedEntryTypes = ['layout-shift'];
      constructor(private cb: (list: { getEntries: () => object[] }) => void) {}
      observe(o: { type: string }) {
        if (o.type === 'largest-contentful-paint') this.cb({ getEntries: () => [{ startTime: lcp }] });
      }
      disconnect() {}
    });
    const load = async () => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', writable: true, configurable: true });
      fetchSpy.mockClear();
      Mushi.init({ ...CONFIG, proactive: PROMPT_OFF });
      await settle();
      rageBurst();
      hide();
      await settle();
      const bodies = sessionBodies(fetchSpy);
      destroyQuietly();
      return { start: bodies[0]!, end: bodies.find((b) => b.kind === 'session_end')! };
    };
    const first = await load();
    expect(first.end).toMatchObject({ rage_clicks: 1, lcp_ms: 1200 });

    lcp = 90;
    const second = await load();
    expect(second.start).toMatchObject({ kind: 'session_start', session_id: first.start.session_id, rage_clicks: 1 });
    expect(second.end.rage_clicks).toBe(2);
    expect(second.end).not.toHaveProperty('lcp_ms');
    expect(second.end).not.toHaveProperty('cls');
  });

  it('clicks made while consent was denied are never sent after it is granted again', async () => {
    const sdk = Mushi.init({ ...CONFIG, proactive: PROMPT_OFF });
    await settle();
    sdk.setConsent('denied');
    rageBurst();
    sdk.setConsent('granted');
    hide();
    await settle();

    const bodies = sessionBodies(fetchSpy);
    expect(bodies[0]).toMatchObject({ kind: 'session_start', rage_clicks: 0 });
    expect(bodies.some((b) => typeof b.rage_clicks === 'number' && b.rage_clicks > 0)).toBe(false);
  });

  it('analytics.rageCounts: false counts nothing and says nothing', async () => {
    Mushi.init({ ...CONFIG, proactive: PROMPT_OFF, analytics: { rageCounts: false } });
    await settle();
    rageBurst();
    hide();
    await settle();

    const bodies = sessionBodies(fetchSpy);
    expect(bodies.length).toBeGreaterThan(0);
    expect(bodies.some((b) => 'rage_clicks' in b)).toBe(false);
  });
});
