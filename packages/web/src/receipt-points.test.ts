/** The points line on the receipt: only when a report earns points. */
import { describe, expect, it, vi } from 'vitest';
import { MushiWidget } from './widget';

const shadow = (w: MushiWidget) => (w as unknown as { shadow: ShadowRoot }).shadow;
const NEXT = { displayName: 'Contributor', pointsThreshold: 100 };

async function receipt(pointsForReport: number, nextTier: typeof NEXT | null): Promise<ShadowRoot> {
  const w = new MushiWidget({}, { onSubmit: vi.fn(async () => ({ status: 'sent', reportId: 'r1' })), onOpen: vi.fn(), onClose: vi.fn(), onScreenshotRequest: vi.fn() } as never);
  w.mount();
  w.setRewardsState({ tier: null, nextTier, totalPoints: 40, pointsForReport });
  w.open();
  const text = shadow(w).querySelector<HTMLTextAreaElement>('textarea.mushi-textarea')!;
  text.value = 'The save button does nothing when I tap it';
  text.dispatchEvent(new Event('input'));
  shadow(w).querySelector<HTMLButtonElement>('[data-action="submit"]')!.click();
  await vi.waitFor(() => expect(shadow(w).querySelector('.mushi-success')).not.toBeNull(), { timeout: 5000 });
  return shadow(w);
}

describe('points on the receipt', () => {
  it('shows what the report earns', async () => {
    const s = await receipt(10, NEXT);
    expect(s.querySelector('.mushi-success-pts-award')!.textContent).toBe('+10 pts');
    expect(s.querySelector('.mushi-success-rewards .mushi-note')!.textContent).toBe('50 pts to Contributor');
  });

  it('has no points line when it earns nothing, and keeps the way to the next tier', async () => {
    const s = await receipt(0, NEXT);
    expect(s.querySelector('.mushi-success-pts-award')).toBeNull();
    expect(s.querySelector('.mushi-success-rewards .mushi-note')!.textContent).toBe('60 pts to Contributor');
  });

  it('has no rewards part at all when there is no next tier either', async () => {
    expect((await receipt(0, null)).querySelector('.mushi-success-rewards')).toBeNull();
  });
});
