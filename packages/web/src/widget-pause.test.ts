/**
 * The widget switch (ADR 0122): a fresh /v1/sdk/config with `paused` for this
 * version unmounts the SDK and keeps it off on this device for up to 24 h; a
 * config without it brings the widget back on the next load; a config that
 * cannot be read never turns anything off.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { MushiConfig } from '@mushi-mushi/core';
import { Mushi } from './mushi';
import { MUSHI_SDK_VERSION } from './version';
import { pausedForVersion, readWidgetPause, writeWidgetPause, WIDGET_PAUSE_MAX_AGE_MS } from './widget-pause';

const PID = '00000000-0000-0000-0000-0000000000e7';
const BASE: MushiConfig = { projectId: PID, apiKey: 'mushi_test_key_abcdefghijklmnop' };

type Serve = { paused?: { versions: string[] | null }; fail?: boolean };

function serveConfig(serve: Serve) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('/v1/sdk/config')) {
      if (serve.fail) return new Response('upstream down', { status: 503 });
      return new Response(JSON.stringify({ ok: true, data: { enabled: true, ...(serve.paused ? { paused: serve.paused } : {}) } }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true, data: {} }), { status: 200 });
  });
}

const settle = () => new Promise((r) => setTimeout(r, 30));

describe('pausedForVersion', () => {
  it('pauses every version without a list, and only the listed ones with one', () => {
    expect(pausedForVersion(undefined, '1.42.0')).toBe(false);
    expect(pausedForVersion({ versions: null }, '1.42.0')).toBe(true);
    expect(pausedForVersion({ versions: [] }, '1.42.0')).toBe(true);
    expect(pausedForVersion({ versions: ['1.42.0'] }, '1.42.0')).toBe(true);
    expect(pausedForVersion({ versions: ['1.42.0'] }, '1.42.1')).toBe(false);
  });

  it('a remembered pause expires after 24 hours', () => {
    localStorage.clear();
    writeWidgetPause(PID, 1_000);
    expect(readWidgetPause(PID, 1_000 + WIDGET_PAUSE_MAX_AGE_MS - 1)).toBe(true);
    expect(readWidgetPause(PID, 1_000 + WIDGET_PAUSE_MAX_AGE_MS + 1)).toBe(false);
    expect(readWidgetPause(PID, 1_000)).toBe(false);
  });
});

describe('the widget switch in Mushi.init', () => {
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

  it('unmounts when a fresh config pauses this version, and remembers it', async () => {
    serveConfig({ paused: { versions: null } });
    Mushi.init(BASE);
    expect(Mushi.getInstance()).not.toBeNull();
    await vi.waitFor(() => expect(Mushi.getInstance()).toBeNull());
    expect(readWidgetPause(PID)).toBe(true);
    expect(localStorage.getItem(`mushi:sdk-config:${PID}`)).toBeNull();
  });

  it('the next page load mounts nothing while paused, and a lifted pause clears it', async () => {
    writeWidgetPause(PID);
    const spy = serveConfig({});
    Mushi.init(BASE);
    expect(Mushi.getInstance()).toBeNull();
    await vi.waitFor(() => expect(readWidgetPause(PID)).toBe(false));
    expect(spy.mock.calls.some(([input]) => String(input instanceof Request ? input.url : input).includes('/v1/sdk/config'))).toBe(true);
    Mushi.init(BASE);
    expect(Mushi.getInstance()).not.toBeNull();
  });

  it('stays mounted when only other versions are paused', async () => {
    serveConfig({ paused: { versions: ['0.0.1-not-this-one'] } });
    Mushi.init(BASE);
    await settle();
    expect(Mushi.getInstance()).not.toBeNull();
    expect(readWidgetPause(PID)).toBe(false);
    expect(MUSHI_SDK_VERSION).not.toBe('0.0.1-not-this-one');
  });

  it('fails open: a config that cannot be read never unmounts', async () => {
    serveConfig({ fail: true });
    Mushi.init(BASE);
    await settle();
    expect(Mushi.getInstance()).not.toBeNull();
    expect(readWidgetPause(PID)).toBe(false);
  });

  it('a remembered pause survives a failed re-read, and the host can opt out with runtimeConfig:false', async () => {
    writeWidgetPause(PID);
    serveConfig({ fail: true });
    Mushi.init(BASE);
    await settle();
    expect(Mushi.getInstance()).toBeNull();
    expect(readWidgetPause(PID)).toBe(true);
    Mushi.init({ ...BASE, runtimeConfig: false });
    expect(Mushi.getInstance()).not.toBeNull();
  });
});
