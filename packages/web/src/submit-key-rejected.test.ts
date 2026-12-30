/**
 * UW-KEY: a report sent while the page still has a revoked or changed key gets a 401
 * INVALID_API_KEY. The reporter is told the key changed and that the report is kept, never a
 * quota or billing problem, and the report waits in the offline queue instead of being dropped.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { MushiConfig } from '@mushi-mushi/core';
import { getLocale } from './i18n';
import { Mushi } from './mushi';

const CONFIG: MushiConfig = {
  projectId: '00000000-0000-0000-0000-000000000001',
  apiKey: 'mushi_test_key_abcdefghijklmnop',
  runtimeConfig: false,
  // The test DOM has no IndexedDB, so the queue can't encrypt here, and a report it can't encrypt is
  // not stored (see the last test). This test is about the key message, as for an app that turned
  // encryption off itself.
  offline: { encryptAtRest: false },
};
const WAIT = { timeout: 5000 };

function shadow(): ShadowRoot {
  return document.getElementById('mushi-mushi-widget')!.shadowRoot!;
}

function typeAndSend(text: string): void {
  const ta = shadow().querySelector('textarea.mushi-textarea') as HTMLTextAreaElement;
  ta.value = text;
  ta.dispatchEvent(new Event('input'));
  (shadow().querySelector('[data-action="submit"]') as HTMLButtonElement).click();
}

function queuedRows(): number {
  const raw = localStorage.getItem('mushi_offline_queue');
  return raw ? (JSON.parse(raw) as unknown[]).length : 0;
}

describe('a revoked key', { timeout: 15_000 }, () => {
  beforeEach(() => {
    try { Mushi.destroy(); } catch { /* no instance */ }
    localStorage.clear();
    vi.stubGlobal('indexedDB', undefined);
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (init?.method === 'POST' && String(input).endsWith('/v1/reports')) {
        return new Response(
          JSON.stringify({ ok: false, error: { code: 'INVALID_API_KEY', message: 'Invalid or revoked API key' } }),
          { status: 401 },
        );
      }
      return new Response(JSON.stringify({ ok: true, data: {} }), { status: 200 });
    });
  });

  afterEach(() => {
    try { Mushi.destroy(); } catch { /* no instance */ }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('says the key changed, keeps the report queued, and never says quota, billing or Sent', async () => {
    Mushi.init(CONFIG).report();
    typeAndSend('The checkout button does nothing');
    await vi.waitFor(() => {
      expect(shadow().querySelector('.mushi-success-receipt')?.textContent).toContain(
        "This app's Mushi key was revoked or changed; your report is saved and will be sent when it's fixed.",
      );
    }, WAIT);
    const text = shadow().textContent ?? '';
    expect(text).not.toMatch(/quota|Billing/);
    expect(shadow().querySelector('#mushi-title')?.textContent).not.toBe('Sent');
    expect(shadow().querySelector('.mushi-success-receipt-id')).toBeNull();
    expect(queuedRows()).toBe(1);
  });

  it('when the browser cannot keep it encrypted: says it was not sent, keeps the text, stores nothing', async () => {
    Mushi.init({ ...CONFIG, offline: undefined }).report();
    typeAndSend('The checkout button does nothing for jane@example.com');
    await vi.waitFor(() => {
      expect(shadow().querySelector('[data-role="not-sent"]')?.textContent).toContain("This browser can't keep it safely to send later.");
    }, WAIT);
    expect((shadow().querySelector('textarea.mushi-textarea') as HTMLTextAreaElement).value).toContain('The checkout button does nothing');
    expect(queuedRows()).toBe(0);
    expect(localStorage.getItem('mushi_offline_queue') ?? '').not.toContain('jane@example.com');
  });

  // The queue deletes these at its first try, so "saved, will be sent" would be untrue.
  it.each([
    [400, 'INGEST_ERROR'],
    [413, 'HTTP_413'],
    [422, 'HTTP_422'],
  ])('a report the server will never take (%i %s) is not called saved', async (status, code) => {
    vi.mocked(globalThis.fetch).mockImplementation(async (input) => String(input).endsWith('/v1/reports')
      ? new Response(JSON.stringify({ ok: false, error: { code, message: 'no' } }), { status })
      : new Response(JSON.stringify({ ok: true, data: {} }), { status: 200 }));
    Mushi.init(CONFIG).report();
    typeAndSend('The checkout button does nothing');
    await vi.waitFor(() => {
      expect(shadow().querySelector('.mushi-success-receipt')?.textContent).toContain(getLocale('en').flows.success.permanentFailedHint);
    }, WAIT);
    expect(queuedRows()).toBe(0);
  });
});
