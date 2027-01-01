/**
 * The rewards question: one answer, kept; nothing sent before a yes; in the
 * widget's languages; by the launcher and never over the page's own controls.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enqueue, flush, forgetRewards, initRewards, setRewardsConsent, teardown, type RewardsContext } from './rewards';
import { answerOf, keepAnswer, noWithReport } from './rewards-answer';
import { CONSENT_COPY, CONSENT_TEXT_VERSION } from './rewards-ui';
import { sha256Hex } from '@mushi-mushi/core';
import { getAvailableLocales } from './i18n';
import { MushiWidget } from './widget';

const PID = 'proj_consent';
/** Until 2026-12-23 one '1' or '0' for the browser. */
const OLD_KEY = `mushi_rewards_consent_${PID}`;
const answer = () => answerOf(PID, 'person');
const said = (yes: boolean) => keepAnswer(PID, 'person', yes ? { yes, proof: { textVersion: 't1', how: 'question' } } : { yes });
const roots = new Map<Element, ShadowRoot>();
const submitActivity = vi.fn();
const getMyTier = vi.fn();
const sendRewardsConsent = vi.fn();
const getRewardsConsent = vi.fn();
const onConsent = vi.fn();

function ctx(config: Partial<RewardsContext['config']> = {}, more: Partial<RewardsContext> = {}): RewardsContext {
  return {
    client: { submitActivity, getMyTier, sendRewardsConsent, getRewardsConsent } as unknown as RewardsContext['client'],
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
  sendRewardsConsent.mockReset().mockResolvedValue({ ok: true, data: { opted_in: true } });
  getRewardsConsent.mockReset().mockResolvedValue({ ok: false, error: { code: 'NO_IDENTITY_PROOF', message: '' } });
});

afterEach(() => {
  forgetRewards(PID);
  vi.restoreAllMocks();
  localStorage.clear();
  document.body.innerHTML = '';
  delete (document as { elementsFromPoint?: unknown }).elementsFromPoint;
});

describe('the answer', () => {
  it('a no is kept: the next visit does not ask again', async () => {
    initRewards(ctx());
    await asked();
    press('decline');
    expect(question()).toBeNull();
    expect(answer()).toMatchObject({ yes: false });
    teardown();
    initRewards(ctx());
    await settled();
    expect(question()).toBeNull();
  });

  it('a yes from before still counts, unasked', async () => {
    said(true);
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

  it("'auto' is nobody's yes: not asked, nothing recorded, until the app passes one with its text", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    initRewards(ctx({ consentMode: 'auto' }));
    await settled();
    setRewardsConsent(PID, 'granted', {});
    enqueue({ action: 'a' });
    await flush(ctx());
    expect(question()).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(onConsent).not.toHaveBeenCalled();
    expect(submitActivity).not.toHaveBeenCalled();
    setRewardsConsent(PID, 'granted', { textVersion: 'app-1' });
    enqueue({ action: 'b' });
    await flush(ctx());
    expect(submitActivity.mock.calls[0]![2]).toMatchObject({ optedIn: true, consent: { textVersion: 'app-1', how: 'app' } });
  });

  it('a yes names the question they read', async () => {
    initRewards(ctx({}, { place: (el) => { el.lang = 'ja'; } }));
    await asked();
    press('accept');
    const proof = { textVersion: `${CONSENT_TEXT_VERSION}/ja`, how: 'question' };
    await vi.waitFor(() => expect(sendRewardsConsent).toHaveBeenCalledWith('person', true, { consent: proof, hostJwt: undefined }));
    enqueue({ action: 'a' });
    await flush(ctx());
    expect(submitActivity.mock.calls[0]![2]).toMatchObject({ optedIn: true, consent: proof });
  });

  it('from before it was dated: a yes is asked again, a no stays and is sent', async () => {
    localStorage.setItem(OLD_KEY, '1');
    initRewards(ctx());
    await asked();
    teardown();
    localStorage.setItem(OLD_KEY, '0');
    initRewards(ctx());
    await vi.waitFor(() => expect(sendRewardsConsent).toHaveBeenCalledWith('person', false, expect.anything()), { timeout: 2000 });
    await settled();
    expect(question()).toBeNull();
    expect(answer()).toMatchObject({ yes: false });
    expect(localStorage.getItem(OLD_KEY)).toBeNull();
  });

  it('a no stays after a sign-out, under no id; a yes goes', async () => {
    initRewards(ctx());
    await asked();
    press('decline');
    forgetRewards(PID);
    expect(JSON.stringify({ ...localStorage })).not.toContain('person');
    initRewards(ctx({}, { userId: 'other' }));
    await asked();
    press('accept');
    forgetRewards(PID);
    expect(answerOf(PID, 'other')).toBeNull();
    initRewards(ctx());
    await settled();
    expect(question()).toBeNull();
  });

  it.each([['no', false], ['yes', true]] as const)('%s on another device: not asked again', async (said, starts) => {
    getRewardsConsent.mockResolvedValue({ ok: true, data: { answer: said, text_version: 't1' } });
    initRewards(ctx());
    await vi.waitFor(() => expect(onConsent).toHaveBeenCalledWith(starts));
    initRewards(ctx());
    await settled();
    expect(question()).toBeNull();
    expect(getRewardsConsent).toHaveBeenCalledTimes(1);
  });

  it('a no on another device stops this one at its next send', async () => {
    said(true);
    initRewards(ctx());
    enqueue({ action: 'a' });
    submitActivity.mockResolvedValue({ ok: true, data: { accepted: 0, total: 1, reason: 'declined' } });
    await flush(ctx());
    enqueue({ action: 'b' });
    await flush(ctx());
    expect(submitActivity).toHaveBeenCalledTimes(1);
    expect(onConsent).toHaveBeenLastCalledWith(false);
    expect(answer()).toMatchObject({ yes: false });
  });

  it('is sent again at the next visit when the server was away, and once only when it took it', async () => {
    sendRewardsConsent.mockResolvedValueOnce({ ok: false, error: { code: 'NETWORK_ERROR', message: '' } });
    initRewards(ctx());
    setRewardsConsent(PID, 'denied');
    await vi.waitFor(() => expect(sendRewardsConsent).toHaveBeenCalledTimes(1), { timeout: 2000 });
    await settled();
    for (let visit = 0; visit < 2; visit++) {
      teardown();
      initRewards(ctx());
      await vi.waitFor(() => expect(sendRewardsConsent).toHaveBeenCalledTimes(2), { timeout: 2000 });
      await settled();
    }
    expect(sendRewardsConsent).toHaveBeenCalledTimes(2);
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
    said(true);
    initRewards(ctx());
    enqueue({ action: 'waiting' });
    setRewardsConsent(PID, 'denied');
    enqueue({ action: 'later' });
    await flush(ctx());
    expect(submitActivity).not.toHaveBeenCalled();
    expect(onConsent).toHaveBeenLastCalledWith(false);
    setRewardsConsent(PID, 'granted', { textVersion: 'app-1' });
    await flush(ctx());
    expect(submitActivity).not.toHaveBeenCalled();
  });

  it("a no while the app's token loads stops that send", async () => {
    said(true);
    const sayNo = vi.fn(() => setRewardsConsent(PID, 'denied'));
    const running = ctx({ verifyUserToken: async () => { if (!sayNo.mock.calls.length) sayNo(); return 't'; } });
    initRewards(running);
    enqueue({ action: 'a' });
    await flush(running);
    expect(submitActivity).not.toHaveBeenCalled();
  });

  it('a no while a send fails puts nothing back', async () => {
    said(true);
    initRewards(ctx());
    enqueue({ action: 'a' });
    submitActivity.mockImplementationOnce(async () => {
      setRewardsConsent(PID, 'denied');
      return { ok: false, error: { code: 'HTTP_500', message: '' } };
    });
    await flush(ctx());
    setRewardsConsent(PID, 'granted', { textVersion: 'app-1' });
    await flush(ctx());
    expect(submitActivity).toHaveBeenCalledTimes(1);
  });

  it("'ask' shows the question again; the old answer counts until a new one", async () => {
    said(false);
    initRewards(ctx());
    setRewardsConsent(PID, 'ask');
    await asked();
    expect(answer()).toMatchObject({ yes: false });
    press('accept');
    expect(answer()).toMatchObject({ yes: true });
  });

  it('works before anybody signs in, and starts nothing then', async () => {
    setRewardsConsent(PID, 'granted', { textVersion: 'app-1' });
    enqueue({ action: 'a' });
    expect(onConsent).not.toHaveBeenCalled();
    initRewards(ctx());
    await flush(ctx());
    expect(submitActivity).not.toHaveBeenCalled();
    expect(onConsent).toHaveBeenCalledWith(true);
  });
});

describe('a no goes with each report', () => {
  const NO = { rewardsAnswer: 'no' };
  it("theirs, also after signing out and in, never somebody else's", () => {
    said(false);
    forgetRewards(PID);
    expect(noWithReport(PID, 'person')).toEqual(NO);
    expect(noWithReport(PID, 'another')).toEqual({});
    expect(noWithReport(PID)).toEqual({});
  });
  it('given before the sign-in, it counts for reports sent before and after', () => {
    keepAnswer(PID, null, { yes: false });
    expect(noWithReport(PID)).toEqual(NO);
    expect(noWithReport(PID, 'person')).toEqual(NO);
  });
  it('nothing after a yes, or without an answer', () => {
    expect(noWithReport(PID, 'person')).toEqual({});
    said(false);
    said(true);
    expect(noWithReport(PID, 'person')).toEqual({});
  });
});

describe('the words', () => {
  // A new text gets a new version; then write the new pair here.
  it('have the version they are stored with', async () => {
    const digest = (await sha256Hex(JSON.stringify(CONSENT_COPY))).slice(0, 12);
    expect({ [CONSENT_TEXT_VERSION]: digest }).toEqual({ 'mushi-2026-12-23c': 'bff076ac16ec' });
  });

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

  it('are those of a language the app imported', async () => {
    await import('./locales/ko');
    initRewards(ctx({}, { place: (el) => { el.lang = 'ko'; } }));
    const el = await asked();
    expect(el.lang).toBe('ko');
    expect(root().getElementById('accept')!.textContent).toBe('참여하기');
    delete (globalThis as Record<symbol, unknown>)[Symbol.for('mushi-mushi.locales')];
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
    expect(answer()).toBeNull();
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

  it('leaves a control that a scroll brings under it, and otherwise stays put', async () => {
    const button = pageWithButtonAt(300, 344);
    initRewards(ctx());
    const el = await asked();
    const wait = () => new Promise((r) => setTimeout(r, 400));
    button.move(760, 804);
    window.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(el.dataset.corner).toBe('top-right'), { timeout: 2000 });
    // Free below again: no reason to jump back while they read.
    button.move(300, 344);
    window.dispatchEvent(new Event('scroll'));
    await wait();
    expect(el.dataset.corner).toBe('top-right');
    button.move(0, 844);
    window.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(el.style.visibility).toBe('hidden'), { timeout: 2000 });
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
    said(false);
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
