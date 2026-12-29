import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Mushi } from './mushi';
import type { MushiConfig } from '@mushi-mushi/core';

const CONFIG: MushiConfig = {
  projectId: '00000000-0000-0000-0000-000000000001',
  apiKey: 'mushi_test_key_abcdefghijklmnop',
  // Skip the runtime-config network fetch so the SDK is fully self-contained.
  runtimeConfig: false,
};

function destroyQuietly(): void {
  try {
    Mushi.destroy();
  } catch {
    /* no instance */
  }
}

describe('Mushi.init SSR / non-DOM guard', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    destroyQuietly();
  });

  it('returns a no-op instance (never throws) when document is undefined', () => {
    destroyQuietly();
    vi.stubGlobal('document', undefined);

    const sdk = Mushi.init(CONFIG);

    expect(sdk).toBeDefined();
    expect(sdk.report).toBeTypeOf('function');
    expect(() => sdk.report()).not.toThrow();
    expect(() => sdk.open()).not.toThrow();
    expect(sdk.isOpen()).toBe(false);
    expect(Array.isArray(sdk.getBreadcrumbs())).toBe(true);
  });
});

describe('Mushi public API error isolation', () => {
  beforeEach(() => {
    destroyQuietly();
    // jsdom doesn't implement matchMedia — the widget render() needs it.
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
    // Keep the SDK fully offline/self-contained: any network call resolves to
    // an empty envelope so nothing escapes to the real network.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ data: {} }), { status: 200 }),
    );
  });
  afterEach(() => {
    destroyQuietly();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('synchronous public methods never throw into the host', () => {
    const sdk = Mushi.init(CONFIG);

    expect(() => {
      sdk.open();
      sdk.close();
      sdk.show();
      sdk.hide();
      sdk.setMetadata('lessonId', 'abc');
      sdk.setTag('plan', 'pro');
      sdk.setTags({ a: '1', b: '2' });
      sdk.clearTag('plan');
      sdk.addBreadcrumb({ category: 'custom', message: 'hi' });
      sdk.publishPageContext({ route: '/home' });
      sdk.identify('user-1', { email: 'a@b.com' });
      // Re-identifying the same user is a deduped no-op (and must not throw).
      sdk.identify('user-1', { email: 'a@b.com' });
    }).not.toThrow();

    expect(sdk.isOpen()).toBeTypeOf('boolean');
    expect(Array.isArray(sdk.getBreadcrumbs())).toBe(true);
  });

  it('on() returns a callable unsubscribe even if wiring is unusual', () => {
    const sdk = Mushi.init(CONFIG);
    const unsub = sdk.on('report:sent', () => {});
    expect(unsub).toBeTypeOf('function');
    expect(() => unsub()).not.toThrow();
  });

  it('diagnose() resolves to a structurally-valid result (never undefined)', async () => {
    const sdk = Mushi.init(CONFIG);
    const result = await sdk.diagnose();
    // The isolation layer must hand back a real MushiDiagnosticsResult even on
    // the error path — not `undefined`, which a host would choke on.
    expect(result).toBeTypeOf('object');
    expect(result).not.toBeNull();
  });

  it('a screenshotProvider refused permission surfaces the permission reason in the widget', async () => {
    const denied = Object.assign(new Error('Permission denied by user'), { name: 'NotAllowedError' });
    const sdk = Mushi.init({
      ...CONFIG,
      capture: { screenshot: 'on-report', screenshotProvider: () => Promise.reject(denied) },
    });
    sdk.report({ featureRequest: true });
    const shadow = document.getElementById('mushi-mushi-widget')!.shadowRoot!;
    (shadow.querySelector('[data-action="screenshot"]') as HTMLButtonElement).click();

    await vi.waitFor(() => {
      expect(shadow.querySelector('[data-role="screenshot-reason"]')?.textContent).toContain('Allow it');
    });
    expect(shadow.querySelector('[data-action="screenshot"]')?.getAttribute('aria-label')).toContain('Try again');
  });

  it('a screenshotProvider that resolves to a file:// URI attaches nothing', async () => {
    const sdk = Mushi.init({
      ...CONFIG,
      capture: { screenshot: 'on-report', screenshotProvider: () => Promise.resolve('file:///data/shot.png') },
    });
    sdk.report({ featureRequest: true });
    const shadow = document.getElementById('mushi-mushi-widget')!.shadowRoot!;
    (shadow.querySelector('[data-action="screenshot"]') as HTMLButtonElement).click();

    await vi.waitFor(() => {
      expect(shadow.querySelector('[data-action="screenshot"]')?.getAttribute('aria-label')).toContain('Try again');
    });
    expect(shadow.querySelector('.mushi-screenshot-preview img')).toBeNull();
  });

  it('a report the user opened themselves keeps the proactive dismissal streak', async () => {
    localStorage.setItem('mushi:consecDismiss', '2');
    const posts: string[] = [];
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      if (init?.method === 'POST') posts.push(String(input));
      return new Response(JSON.stringify({ ok: true, data: { reportId: 'r-1' } }), { status: 200 });
    });
    // A project of its own: a test above signed someone in on the other one, and their report waits for them.
    const sdk = Mushi.init({ ...CONFIG, projectId: '00000000-0000-0000-0000-000000000002', proactive: { rageClick: true } });
    sdk.report({ featureRequest: true });
    const shadow = document.getElementById('mushi-mushi-widget')!.shadowRoot!;
    const ta = shadow.querySelector('textarea.mushi-textarea') as HTMLTextAreaElement;
    ta.value = 'The export button does nothing';
    ta.dispatchEvent(new Event('input'));
    (shadow.querySelector('[data-action="submit"]') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(posts.some((u) => u.endsWith('/v1/reports'))).toBe(true));
    expect(localStorage.getItem('mushi:consecDismiss')).toBe('2');
    localStorage.removeItem('mushi:consecDismiss');
  });
});
