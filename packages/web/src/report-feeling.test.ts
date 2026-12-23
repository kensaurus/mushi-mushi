/**
 * End to end through the SDK (ADR 0131): the reporter's optional "What
 * happened?" choice reaches POST /v1/reports as `feeling`, and a report sent
 * without a choice carries no `feeling` key at all.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Mushi } from './mushi';
import { keepAnswer } from './rewards-answer';
import type { MushiConfig } from '@mushi-mushi/core';

const CONFIG: MushiConfig = {
  projectId: '00000000-0000-0000-0000-000000000001',
  apiKey: 'mushi_test_key_abcdefghijklmnop',
  runtimeConfig: false,
  capture: { screenshot: 'off' },
};
// The widget mounts lazily; give a loaded runner a real deadline (see screenshot-submit.test.ts).
const WAIT = { timeout: 12_000 };

const shadow = (): ShadowRoot => document.getElementById('mushi-mushi-widget')!.shadowRoot!;

describe('reporter feeling on the wire', { timeout: 30_000 }, () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  const reports = () => posts.filter((p) => p.url.endsWith('/v1/reports'));

  beforeEach(() => {
    try { Mushi.destroy(); } catch { /* no instance */ }
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    });
    if (typeof requestAnimationFrame !== 'function') {
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
    }
    posts = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST' && typeof init.body === 'string') {
        posts.push({ url, body: JSON.parse(init.body) as Record<string, unknown> });
      }
      const data = url.endsWith('/v1/reports') ? { reportId: 'r-1' } : {};
      return new Response(JSON.stringify({ ok: true, data }), { status: 200 });
    });
  });

  afterEach(() => {
    try { Mushi.destroy(); } catch { /* no instance */ }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function describeAndSend(feeling?: string): Promise<Record<string, unknown>> {
    const sdk = Mushi.init(CONFIG);
    sdk.report();
    await vi.waitFor(() => expect(shadow().querySelector('textarea.mushi-textarea')).not.toBeNull(), WAIT);
    if (feeling) (shadow().querySelector(`[data-action="feeling"][data-value="${feeling}"]`) as HTMLButtonElement).click();
    const ta = shadow().querySelector('textarea.mushi-textarea') as HTMLTextAreaElement;
    ta.value = 'The save button spins and nothing is saved';
    ta.dispatchEvent(new Event('input'));
    (shadow().querySelector('[data-action="submit"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(reports()).toHaveLength(1), WAIT);
    return reports()[0]!.body;
  }

  it('sends the chosen value as feeling', async () => {
    const body = await describeAndSend('nothing_happened');
    expect(body.feeling).toBe('nothing_happened');
  });

  it('sends no feeling key when the reporter skipped the step', async () => {
    const body = await describeAndSend();
    expect(body).not.toHaveProperty('feeling');
    expect(body.metadata).not.toHaveProperty('rewardsAnswer');
  });

  it('sends the no to rewards that was given on this device', async () => {
    keepAnswer(CONFIG.projectId, null, { yes: false });
    const body = await describeAndSend();
    localStorage.clear();
    expect(body.metadata).toMatchObject({ rewardsAnswer: 'no' });
  });
});
