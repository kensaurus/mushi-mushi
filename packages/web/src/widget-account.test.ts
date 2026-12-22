/**
 * The widget offered an email sign-in that never sent an email (2026-12-22).
 * It is gone from the menu and from the leaderboard; a person who is already
 * signed in keeps their account view, and it closes when their session does.
 */
import { describe, expect, it, vi } from 'vitest';
import { MushiWidget } from './widget';

const shadow = (w: MushiWidget) => (w as unknown as { shadow: ShadowRoot }).shadow;
const find = (w: MushiWidget, sel: string) => shadow(w).querySelector<HTMLElement>(sel);
const click = (w: MushiWidget, action: string) => find(w, `[data-action="${action}"]`)!.click();
const REWARDS = { tier: null, points: 0 } as never;
const ALICE = { id: 'u1', public_handle: '@alice', display_name: null };

function widget(callbacks: Record<string, unknown> = {}): MushiWidget {
  const w = new MushiWidget({}, { onSubmit: vi.fn(), onOpen: vi.fn(), onClose: vi.fn(), onScreenshotRequest: vi.fn(), ...callbacks } as never);
  w.mount();
  w.setRewardsState(REWARDS);
  w.open();
  return w;
}

describe('the reporter account in the widget', () => {
  it('offers no sign-in to a visitor, in the menu or under the leaderboard', async () => {
    const w = widget({ onLeaderboardOpen: () => w.setLeaderboard([{ display_name: 'Bo', tier_name: null, total_points: 5, points_30d: 5 }]) });
    click(w, 'toggle-more-nav');
    expect(find(w, '[data-action="open-leaderboard"]')).not.toBeNull();
    expect(find(w, '[data-action="open-account"]')).toBeNull();
    click(w, 'open-leaderboard');
    await vi.waitFor(() => expect(find(w, '.mushi-lb')).not.toBeNull());
    expect(find(w, '[data-action="open-account"]')).toBeNull();
    expect(shadow(w).querySelector('input[type="email"]')).toBeNull();
    w.destroy();
  });

  it('keeps the account of a person who is signed in, and leaves it when their session closes', async () => {
    const w = widget();
    w.setTesterSession('jwt', ALICE);
    click(w, 'toggle-more-nav');
    expect(find(w, '[data-action="open-account"]')!.textContent).toBe('@alice');
    click(w, 'open-account');
    await vi.waitFor(() => expect(find(w, '[data-action="sign-out-tester"]')).not.toBeNull());
    w.closePerson();
    expect(find(w, '[data-action="sign-out-tester"]')).toBeNull();
    expect(find(w, '[data-role="description"]')).not.toBeNull();
    w.destroy();
  });
});
