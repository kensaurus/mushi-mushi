/**
 * The console's "Count visits" switch, off (`countVisits: false` in the runtime
 * config): no visits, events or found pages leave the page; reports still do.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Mushi } from './mushi';
import type { MushiConfig } from '@mushi-mushi/core';

const PID = '00000000-0000-0000-0000-0000000000c5';
const CONFIG: MushiConfig = { projectId: PID, apiKey: 'mushi_test_key_abcdefghijklmnop' };
const CACHE = `mushi:sdk-config:${PID}`;
let urls: string[] = [];
let serve: Record<string, unknown> | null = {};

const counted = () => urls.filter((u) => /\/v1\/sdk\/(session|events|discovery)/.test(u));
const configRead = () => vi.waitFor(() => expect(urls.some((u) => u.includes('/v1/sdk/config'))).toBe(true));
const settle = () => new Promise((r) => setTimeout(r, 30));

beforeEach(() => {
  urls = [];
  serve = {};
  localStorage.clear();
  sessionStorage.clear();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    urls.push(url);
    if (!url.includes('/v1/sdk/config')) return new Response('{"ok":true,"data":{}}', { status: 200 });
    if (!serve) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify({ ok: true, data: { enabled: true, ...serve } }), { status: 200 });
  });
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

describe('countVisits: false', () => {
  it('counts as before without it', async () => {
    Mushi.init(CONFIG);
    await vi.waitFor(() => expect(counted()).not.toEqual([]));
  });

  it('is kept for the next visit, which sends nothing from its first moment', async () => {
    serve = { countVisits: false };
    Mushi.init(CONFIG);
    await vi.waitFor(() => expect(JSON.parse(localStorage.getItem(CACHE)!).config.countVisits).toBe(false));
    Mushi.destroy();
    urls = [];
    const sdk = Mushi.init(CONFIG);
    sdk.identify('person');
    sdk.track('opened');
    history.pushState({}, '', '/next');
    await configRead();
    await settle();
    window.dispatchEvent(new Event('pagehide'));
    await settle();
    expect(counted()).toEqual([]);
  });

  it('turned on again: this visit is counted, from its start', async () => {
    localStorage.setItem(CACHE, JSON.stringify({ config: { enabled: true, countVisits: false } }));
    Mushi.init(CONFIG);
    await vi.waitFor(() => expect(counted().some((u) => u.includes('/session'))).toBe(true));
  });

  it('a config that cannot be read keeps the last answer', async () => {
    localStorage.setItem(CACHE, JSON.stringify({ config: { enabled: true, countVisits: false } }));
    serve = null;
    Mushi.init(CONFIG);
    await configRead();
    await settle();
    expect(counted()).toEqual([]);
  });
});
