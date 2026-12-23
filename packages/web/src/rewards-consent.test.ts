/**
 * The rewards question: one answer, kept; nothing sent before a yes; in the
 * widget's languages; by the launcher and never over the page's own controls.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enqueue, flush, forgetRewards, initRewards, setRewardsConsent, teardown, type RewardsContext } from './rewards';
import { CONSENT_COPY } from './rewards-ui';
import { getAvailableLocales } from './i18n';
import { MushiWidget } from './widget';

const PID = 'proj_consent';
const KEY = `mushi_rewards_consent_${PID}`;
const roots = new Map<Element, ShadowRoot>();
const submitActivity = vi.fn();
const getMyTier = vi.fn();
const onConsent = vi.fn();

function ctx(config: Partial<RewardsContext['config']> = {}, more: Partial<RewardsContext> = {}): RewardsContext {
  return {
    client: { submitActivity, getMyTier } as unknown as RewardsContext['client'],
    config: { enabled: true, showInWidget: true, consentMode: 'explicit', ...config },
    projectId: PID,
    userId: 'person',
    onConsent,
    ...more,
  };
}
const question = () => document.getElementById('mushi-consent-banner');
const root = () => roots.get(question()!)!;
const press = (id: string) => (root().getElementById(id) as HTMLButtonElement).click();
async function asked(): Promise<HTMLElement> {
  await vi.waitFor(() => expect(question()).not.toBeNull());
  return question()!;
}
/** Long enough for the on-demand part to load, had it been asked for. */
const settled = () => new Promise((r) => setTimeout(r, 30));

beforeEach(() => {
  const attach = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element, init) {
    const shadow = attach.call(this, init);
    roots.set(this, shadow);
    return shadow;
  });
  submitActivity.mockReset().mockResolvedValue({ ok: true, data: { accepted: 1, total: 1 } });
  getMyTier.mockReset().mockResolvedValue({ ok: false, error: { code: 'NONE', message: '' } });
  onConsent.mockReset();
});

afterEach(() => {
  forgetRewards(PID);
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  delete (document as { elementsFromPoint?: unknown }).elementsFromPoint;
});

describe('the answer', () => {
  it('a no is kept: the next visit does not ask again', async () => {
    initRewards(ctx());
    await asked();
    press('decline');
    expect(question()).toBeNull();
    expect(localStorage.getItem(KEY)).toBe('0');
    teardown();
    initRewards(ctx());
    await settled();
    expect(question()).toBeNull();
  });

  it('a yes from before still counts, unasked', async () => {
    localStorage.setItem(KEY, '1');
    initRewards(ctx());
    enqueue({ action: 'a' });
    await flush(ctx());
    expect(submitActivity).toHaveBeenCalledTimes(1);
    expect(question()).toBeNull();
  });

  it('nothing is queued or sent before a yes; then the program starts', async () => {
    initRewards(ctx());
    await asked();
    enqueue({ action: 'before' });
    await flush(ctx());
    expect(submitActivity).not.toHaveBeenCalled();
    expect(getMyTier).not.toHaveBeenCalled();
    expect(onConsent).not.toHaveBeenCalled();
    press('accept');
    expect(getMyTier).toHaveBeenCalledTimes(1);
    expect(onConsent).toHaveBeenCalledWith(true);
    enqueue({ action: 'after' });
    await flush(ctx());
    expect(submitActivity.mock.calls[0]![1].map((e: { action: string }) => e.action)).toEqual(['after']);
  });

  it("'auto' keeps a no too", () => {
    localStorage.setItem(KEY, '0');
    initRewards(ctx({ consentMode: 'auto' }));
    expect(localStorage.getItem(KEY)).toBe('0');
    expect(onConsent).not.toHaveBeenCalled();
  });

  it('counts for this page when the browser stores nothing', async () => {
    initRewards(ctx());
    await asked();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('off'); });
    press('accept');
    initRewards(ctx());
    enqueue({ action: 'a' });
    await flush(ctx());
    expect(submitActivity).toHaveBeenCalledTimes(1);
  });
});

describe('setRewardsConsent', () => {
  it("'denied' drops what was waiting and sends nothing more", async () => {
    localStorage.setItem(KEY, '1');
    initRewards(ctx());
    enqueue({ action: 'waiting' });
    setRewardsConsent(PID, 'denied');
    enqueue({ action: 'later' });
    await flush(ctx());
    expect(submitActivity).not.toHaveBeenCalled();
    expect(onConsent).toHaveBeenLastCalledWith(false);
    setRewardsConsent(PID, 'granted');
    await flush(ctx());
    expect(submitActivity).not.toHaveBeenCalled();
  });

  it("a no while the app's token loads stops that send", async () => {
    localStorage.setItem(KEY, '1');
    const running = ctx({ verifyUserToken: async () => { setRewardsConsent(PID, 'denied'); return 't'; } });
    initRewards(running);
    enqueue({ action: 'a' });
    await flush(running);
    expect(submitActivity).not.toHaveBeenCalled();
  });

  it('a no while a send fails puts nothing back', async () => {
    localStorage.setItem(KEY, '1');
    initRewards(ctx());
    enqueue({ action: 'a' });
    submitActivity.mockImplementationOnce(async () => {
      setRewardsConsent(PID, 'denied');
      return { ok: false, error: { code: 'HTTP_500', message: '' } };
    });
    await flush(ctx());
    setRewardsConsent(PID, 'granted');
    await flush(ctx());
    expect(submitActivity).toHaveBeenCalledTimes(1);
  });

  it("'ask' shows the question again; the old answer counts until a new one", async () => {
    localStorage.setItem(KEY, '0');
    initRewards(ctx());
    setRewardsConsent(PID, 'ask');
    await asked();
    expect(localStorage.getItem(KEY)).toBe('0');
    press('accept');
    expect(localStorage.getItem(KEY)).toBe('1');
  });

  it('works before anybody signs in, and starts nothing then', async () => {
    setRewardsConsent(PID, 'granted');
    enqueue({ action: 'a' });
    expect(onConsent).not.toHaveBeenCalled();
    initRewards(ctx());
    await flush(ctx());
    expect(submitActivity).not.toHaveBeenCalled();
    expect(onConsent).toHaveBeenCalledWith(true);
  });
});

describe('the words', () => {
  it('exist in every language of the widget', () => {
    expect(Object.keys(CONSENT_COPY).sort()).toEqual(getAvailableLocales().sort());
    for (const copy of Object.values(CONSENT_COPY)) expect(Object.values(copy).every(Boolean)).toBe(true);
  });

  it.each(['ja', 'de'])('are the widget\'s: %s', async (lang) => {
    initRewards(ctx({}, { place: (el) => { el.lang = lang; } }));
    const el = await asked();
    const used = CONSENT_COPY[lang] ? lang : 'en';
    expect(el.lang).toBe(used);
    expect(root().getElementById('accept')!.textContent).toBe(CONSENT_COPY[used]!.yes);
  });
});

describe('the keyboard', () => {
  it('Escape inside closes it without an answer and gives the focus back', async () => {
    const field = document.body.appendChild(document.createElement('input'));
    field.focus();
    initRewards(ctx());
    await asked();
    expect(document.activeElement).toBe(field);
    const page = vi.fn();
    document.addEventListener('keydown', page);
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    expect(question()).not.toBeNull();
    expect(page).toHaveBeenCalledTimes(1);

    const yes = root().getElementById('accept')!;
    yes.focus();
    yes.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    document.removeEventListener('keydown', page);
    expect(page).toHaveBeenCalledTimes(1);
    expect(question()).toBeNull();
    expect(document.activeElement).toBe(field);
    expect(localStorage.getItem(KEY)).toBeNull();
    initRewards(ctx());
    await settled();
    expect(question()).toBeNull();
  });
});

describe('the place', () => {
  /** The question is 280 x 180 at its corner of a 390 x 844 screen; a button covers `y1..y2`. */
  function pageWithButtonAt(y1: number, y2: number): { move: (a: number, b: number) => void } {
    const button = document.body.appendChild(document.createElement('button'));
    let at = [y1, y2];
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const top = this.dataset.corner?.startsWith('top') ? 24 : 640;
      return new DOMRect(86, top, 280, 180);
    });
    (document as { elementsFromPoint?: unknown }).elementsFromPoint = (_x: number, y: number) =>
      y >= at[0]! && y <= at[1]! ? [question()!, button, document.body] : [question()!, document.body];
    return { move: (a, b) => { at = [a, b]; } };
  }

  it('stays by the launcher when nothing is under it', async () => {
    pageWithButtonAt(300, 344);
    initRewards(ctx());
    expect((await asked()).dataset.corner).toBe('bottom-right');
  });

  it("goes to the other edge when it would cover the page's button", async () => {
    pageWithButtonAt(760, 804);
    initRewards(ctx());
    const el = await asked();
    expect(el.dataset.corner).toBe('top-right');
    expect(el.style.visibility).toBe('');
  });

  it('waits when both places cover a control, and shows once one is free', async () => {
    const button = pageWithButtonAt(0, 844);
    initRewards(ctx());
    const el = await asked();
    expect(el.style.visibility).toBe('hidden');
    button.move(300, 344);
    window.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(el.style.visibility).toBe(''), { timeout: 2000 });
    expect(el.dataset.corner).toBe('bottom-right');
  });

  it('follows the launcher when that moves clear of a late bar', async () => {
    let bottom = '80px';
    initRewards(ctx({}, { place: (el) => { el.style.setProperty('--mushi-bottom', bottom); } }));
    const el = await asked();
    bottom = '128px';
    await vi.waitFor(() => expect(el.style.getPropertyValue('--mushi-bottom')).toBe('128px'), { timeout: 3000 });
  });

  it('shows anyway when the app asked for it', async () => {
    pageWithButtonAt(0, 844);
    localStorage.setItem(KEY, '0');
    initRewards(ctx());
    setRewardsConsent(PID, 'ask');
    expect((await asked()).style.visibility).toBe('');
  });

  it.each(['auto', 'edge-tab'] as const)("takes the launcher's corner, offsets and language, past the launcher: %s", (trigger) => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(300, 640, 52, 52));
    const widget = new MushiWidget(
      { trigger, position: 'bottom-left', locale: 'ja', inset: { left: 40 } },
      { onSubmit: vi.fn(), onOpen: vi.fn(), onClose: vi.fn(), onScreenshotRequest: vi.fn(), onElementSelectorRequest: vi.fn() } as never,
    );
    const el = document.createElement('div');
    widget.placeByLauncher(el);
    expect(el.dataset.corner).toBe('bottom-left');
    expect(el.lang).toBe('ja');
    expect(el.style.getPropertyValue('--mushi-left')).toBe('40px');
    expect(el.style.getPropertyValue('--mushi-bottom')).toBe('');
    widget.mount();
    widget.placeByLauncher(el);
    expect(el.style.getPropertyValue('--mushi-bottom')).toBe(`${window.innerHeight - 640 + 8}px`);
    widget.destroy();
  });
});
