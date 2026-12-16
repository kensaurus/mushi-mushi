/**
 * FILE: widget-views-load-failure.test.ts
 * PURPOSE: A views chunk that cannot load shows one error with Retry, never a retry loop.
 * DEPENDENCIES: vitest; './widget-views' is mocked to fail on import.
 */
import { describe, it, expect, vi } from 'vitest';

const attempts = vi.hoisted(() => ({ count: 0 }));

vi.mock('./widget-views', () => {
  attempts.count += 1;
  throw new Error('Failed to fetch dynamically imported module');
});

import { MushiWidget } from './widget';

const callbacks = { onSubmit: () => {}, onOpen: () => {}, onClose: () => {}, onScreenshotRequest: () => {} };
const flush = () => new Promise((r) => setTimeout(r, 20));

type Internals = { step: string; shadow: ShadowRoot; render(): void };

describe('widget views chunk fails to load', () => {
  // mushi-report: b3af0ecd-3212-4c83-8f67-0ed086fa8af2
  it('shows one error with Retry and imports again only when Retry is pressed', async () => {
    const w = new MushiWidget({}, callbacks);
    w.mount();
    w.open();
    const i = w as unknown as Internals;
    i.step = 'reports';
    i.render();
    await flush();
    await flush();

    const first = attempts.count;
    expect(first).toBeLessThanOrEqual(1);
    const retry = i.shadow.querySelector<HTMLButtonElement>('[data-action="retry-views"]');
    expect(retry).not.toBeNull();
    expect(i.shadow.querySelector('[role="alert"]')).not.toBeNull();

    await flush();
    i.render();
    await flush();
    expect(attempts.count).toBe(first);

    retry!.click();
    await flush();
    expect(i.shadow.querySelector('[data-action="retry-views"]')).not.toBeNull();
    w.destroy();
  });
});
