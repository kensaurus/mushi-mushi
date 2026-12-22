// @vitest-environment jsdom
/**
 * The on-demand views chunk cannot load (offline, CSP, a deploy that removed
 * it): one try per need, then Try again. It used to ask and render forever.
 */
import { describe, expect, it, vi } from 'vitest';
import type * as WidgetViews from './widget-views';

let blocked = true;
let tries = 0;
vi.mock('./widget-views', async (original) => {
  const real = await original<typeof WidgetViews>();
  return {
    ...real,
    initViews: (kit: Parameters<typeof real.initViews>[0]) => {
      tries++;
      if (blocked) throw new Error('Failed to fetch dynamically imported module');
      real.initViews(kit);
    },
  };
});

const { MushiWidget } = await import('./widget');

const settle = () => new Promise((r) => setTimeout(r, 60));
const find = (w: unknown, sel: string) => (w as { shadow: ShadowRoot }).shadow.querySelector<HTMLElement>(sel);

describe('views chunk that does not load', () => {
  it('asks once, offers Try again, and opens the view when it works', async () => {
    const w = new MushiWidget({}, { onSubmit: vi.fn(), onOpen: vi.fn(), onClose: vi.fn(), onScreenshotRequest: vi.fn(), onReporterReportsRequest: async () => [] } as never);
    w.mount();
    w.open();
    find(w, '[data-action="reports"]')!.click();
    await vi.waitFor(() => expect(find(w, '[data-action="retry-views"]')).not.toBeNull());
    const afterFirst = tries;
    expect(find(w, '.mushi-skeleton')).toBeNull();
    await settle();
    expect(tries).toBe(afterFirst);

    blocked = false;
    find(w, '[data-action="retry-views"]')!.click();
    await vi.waitFor(() => expect(find(w, '.mushi-empty')).not.toBeNull());
    expect(find(w, '[data-action="retry-views"]')).toBeNull();
    w.destroy();
  });
});
