/**
 * FILE: packages/web/src/launcher.test.ts
 * PURPOSE: The floating launcher's footprint rules (owner report 2026-10-16:
 *          the launcher covered content and the host's bottom tab bar).
 *          - phones draw a slim edge tab for `trigger: 'auto'`
 *          - the launcher lifts above fixed / sticky host bars at the bottom
 *          - safe-area insets and reduced motion in the stylesheet
 *          - scroll tuck toggles a class on the live element (no rebuild)
 *          - the edge tab drags along its edge; position persists per site
 *            and survives blocked storage
 *          - "Hide the bug button for this visit"
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MushiWidget, type WidgetCallbacks } from './widget';
import { getWidgetStyles } from './styles';

const noopCallbacks: WidgetCallbacks = {
  onSubmit: () => {},
  onOpen: () => {},
  onClose: () => {},
  onScreenshotRequest: () => {},
};

const getShadow = (w: MushiWidget): ShadowRoot => (w as unknown as { shadow: ShadowRoot }).shadow;
const q = <T extends Element = HTMLElement>(w: MushiWidget, sel: string): T | null =>
  getShadow(w).querySelector<T>(sel);
const trigger = (w: MushiWidget) => q<HTMLButtonElement>(w, '.mushi-trigger');
/** sessionStorage key behind "Hide the bug button for this visit" (widget-helpers.ts). */
const LAUNCHER_DISMISSED_STORAGE_KEY = 'mushi-launcher-hidden';

/** Viewport width the stubbed matchMedia reports (only max-width queries are evaluated). */
function stubViewport(width: number): void {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn((query: string) => {
      const max = /max-width:\s*(\d+)px/.exec(query);
      return { matches: max ? width <= Number(max[1]) : false, addEventListener() {}, removeEventListener() {} };
    }),
  });
}

function rect(top: number, height: number, left = 0, width = window.innerWidth): DOMRect {
  return { top, height, left, width, bottom: top + height, right: left + width, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

/** A host element pinned to the viewport bottom that `document.elementsFromPoint` reports. */
function mountBottomBar(height: number, position = 'fixed', top = window.innerHeight - height): HTMLElement {
  const bar = document.createElement('nav');
  bar.style.position = position;
  bar.getBoundingClientRect = () => rect(top, height);
  document.body.appendChild(bar);
  const child = document.createElement('a');
  bar.appendChild(child);
  // jsdom has no layout, so hit-testing is stubbed: the bar's child is under every bottom pixel.
  Object.defineProperty(document, 'elementsFromPoint', {
    configurable: true,
    value: (_x: number, y: number) => (y >= top ? [child, bar, document.body, document.documentElement] : [document.body]),
  });
  return bar;
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

beforeEach(() => {
  stubViewport(1024);
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  document.body.innerHTML = '';
  delete (document as unknown as Record<string, unknown>).elementsFromPoint;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('launcher shape', () => {
  it('draws the round FAB on desktop and a slim edge tab on phones', () => {
    const desk = new MushiWidget({}, noopCallbacks);
    desk.mount();
    expect(trigger(desk)!.classList.contains('edge-tab')).toBe(false);
    expect(q(desk, '.mushi-trigger-face')).toBeNull();
    desk.destroy();

    stubViewport(390);
    const phone = new MushiWidget({}, noopCallbacks);
    phone.mount();
    const t = trigger(phone)!;
    expect(t.classList.contains('edge-tab')).toBe(true);
    // Only the face is drawn; the button keeps its accessible name and glyph.
    expect(t.querySelector('.mushi-trigger-face')!.textContent).toBe('🐛');
    expect(t.getAttribute('aria-label')).toBeTruthy();
    expect(t.getAttribute('aria-haspopup')).toBe('dialog');
    phone.destroy();
  });

  it('keeps the FAB on phones with mobileTrigger: "auto", and never reshapes an explicit trigger', () => {
    stubViewport(390);
    const fab = new MushiWidget({ mobileTrigger: 'auto' }, noopCallbacks);
    fab.mount();
    expect(trigger(fab)!.classList.contains('edge-tab')).toBe(false);
    fab.destroy();

    // A host that placed the FAB itself keeps it, unless it opts in.
    for (const config of [{ inset: { right: 16 } }, { anchor: { left: '12px' } }, { draggable: true }]) {
      const placed = new MushiWidget(config, noopCallbacks);
      placed.mount();
      expect(trigger(placed)!.classList.contains('edge-tab')).toBe(false);
      placed.destroy();
    }
    const optIn = new MushiWidget({ inset: { right: 16 }, mobileTrigger: 'edge-tab' }, noopCallbacks);
    optIn.mount();
    expect(trigger(optIn)!.classList.contains('edge-tab')).toBe(true);
    optIn.destroy();
    // A word label doesn't fit a 22px face: auto keeps the FAB; an explicit tab reads it vertically.
    const label = new MushiWidget({ triggerText: 'Report bug' }, noopCallbacks);
    label.mount();
    expect(trigger(label)!.classList.contains('edge-tab')).toBe(false);
    // The button grows around the words, and they are its accessible name.
    expect(trigger(label)!.classList.contains('text')).toBe(true);
    expect(trigger(label)!.hasAttribute('aria-label')).toBe(false);
    expect(trigger(label)!.textContent).toBe('Report bug');
    label.destroy();
    const labelTab = new MushiWidget({ trigger: 'edge-tab', triggerText: 'Report bug' }, noopCallbacks);
    labelTab.mount();
    expect(trigger(labelTab)!.classList.contains('text')).toBe(true);
    labelTab.destroy();
    const glyph = new MushiWidget({ triggerText: '\u{1F41E}' }, noopCallbacks);
    glyph.mount();
    expect(trigger(glyph)!.classList.contains('edge-tab')).toBe(true);
    expect(trigger(glyph)!.classList.contains('text')).toBe(false);
    glyph.destroy();
    // A bottom offset alone (clearing a tab bar) is not a placement choice.
    const bottomOnly = new MushiWidget({ inset: { bottom: 96 } }, noopCallbacks);
    bottomOnly.mount();
    expect(trigger(bottomOnly)!.classList.contains('edge-tab')).toBe(true);
    bottomOnly.destroy();

    stubViewport(1440);
    const tab = new MushiWidget({ trigger: 'edge-tab' }, noopCallbacks);
    tab.mount();
    expect(trigger(tab)!.classList.contains('edge-tab')).toBe(true);
    tab.destroy();
  });

  it('switches shape when the viewport crosses the phone breakpoint', async () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    expect(trigger(w)!.classList.contains('edge-tab')).toBe(false);
    stubViewport(390);
    window.dispatchEvent(new Event('resize'));
    await nextFrame();
    expect(trigger(w)!.classList.contains('edge-tab')).toBe(true);
    w.destroy();
  });
});

describe('fixed bottom bars', () => {
  it('lifts the launcher, and the panel with it, above a fixed tab bar', async () => {
    mountBottomBar(64);
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    await nextFrame();
    const clearance = 64 + 8;
    expect(trigger(w)!.style.getPropertyValue('--mushi-bottom'))
      .toBe(`max(calc(24px + env(safe-area-inset-bottom, 0px)), ${clearance}px)`);
    w.open();
    expect(q(w, '.mushi-panel')!.style.getPropertyValue('--mushi-bottom')).toContain(`${clearance}px`);
    w.destroy();
  });

  it('treats an explicit anchor or inset as the base and only raises it', async () => {
    mountBottomBar(64);
    const anchored = new MushiWidget({ anchor: { bottom: 'calc(80px + 1rem)', right: '8px' } }, noopCallbacks);
    anchored.mount();
    await nextFrame();
    expect(trigger(anchored)!.style.getPropertyValue('--mushi-bottom')).toBe('max(calc(80px + 1rem), 72px)');
    anchored.destroy();

    const inset = new MushiWidget({ inset: { bottom: 120 } }, noopCallbacks);
    inset.mount();
    await nextFrame();
    expect(trigger(inset)!.style.getPropertyValue('--mushi-bottom')).toBe('max(120px, 72px)');
    inset.destroy();
  });

  it('an open update toast clears a bar that mounts after it', async () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    await nextFrame();
    expect(w.showUpdateToast({ text: 'The developer replied to your report' })).toBe(true);
    const toast = trigger(w)!.getRootNode() as ShadowRoot;
    const bottom = () => toast.querySelector<HTMLElement>('.mushi-toast')!.style.getPropertyValue('--mushi-bottom');
    expect(bottom()).toBe('');
    mountBottomBar(64);
    window.dispatchEvent(new Event('resize'));
    await nextFrame();
    expect(bottom()).toContain('72px');
    w.destroy();
  });

  it('sticky bars count; full-height layers, static elements and avoidFixedBars: false do not', async () => {
    mountBottomBar(56, 'sticky');
    const sticky = new MushiWidget({}, noopCallbacks);
    sticky.mount();
    await nextFrame();
    expect(trigger(sticky)!.style.getPropertyValue('--mushi-bottom')).toContain('64px');
    sticky.destroy();

    for (const [height, position] of [[window.innerHeight, 'fixed'], [64, 'static']] as const) {
      document.body.innerHTML = '';
      mountBottomBar(height, position);
      const w = new MushiWidget({}, noopCallbacks);
      w.mount();
      await nextFrame();
      expect(trigger(w)!.style.getPropertyValue('--mushi-bottom')).toBe('');
      w.destroy();
    }

    document.body.innerHTML = '';
    mountBottomBar(64);
    const off = new MushiWidget({ avoidFixedBars: false }, noopCallbacks);
    off.mount();
    await nextFrame();
    expect(trigger(off)!.style.getPropertyValue('--mushi-bottom')).toBe('');
    off.destroy();
  });

  /**
   * Ionic / Capacitor shape: a fixed full-height shell, the tab bar a
   * normal-flow child at its bottom, and only <main> scrolls.
   */
  function mountShell(): { main: HTMLElement; dock: HTMLElement } {
    const H = window.innerHeight;
    const shell = document.createElement('div');
    shell.style.position = 'fixed';
    shell.getBoundingClientRect = () => rect(0, H);
    const main = document.createElement('main');
    main.style.overflowY = 'auto';
    main.getBoundingClientRect = () => rect(0, H - 64);
    const dock = document.createElement('nav');
    dock.getBoundingClientRect = () => rect(H - 64, 64);
    const tab = document.createElement('a');
    tab.getBoundingClientRect = () => rect(H - 64, 64, 0, 80);
    dock.appendChild(tab);
    shell.append(main, dock);
    document.body.appendChild(shell);
    Object.defineProperty(document, 'elementsFromPoint', {
      configurable: true,
      value: () => [tab, dock, shell, document.body, document.documentElement],
    });
    return { main, dock };
  }

  it('lifts above a tab bar that is a normal-flow child of a fixed app shell', async () => {
    mountShell();
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    await nextFrame();
    expect(trigger(w)!.style.getPropertyValue('--mushi-bottom')).toContain('72px');
    w.destroy();
  });

  it('does not lift for scrolling content that happens to end at the bottom', async () => {
    const { main } = mountShell();
    const card = document.createElement('div');
    card.getBoundingClientRect = () => rect(window.innerHeight - 120, 120);
    main.appendChild(card);
    // No tab bar: the bottom pixel is a card inside the scrolling <main>.
    Object.defineProperty(document, 'elementsFromPoint', {
      configurable: true,
      value: () => [card, main, main.parentElement!, document.body, document.documentElement],
    });
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    await nextFrame();
    expect(trigger(w)!.style.getPropertyValue('--mushi-bottom')).toBe('');
    w.destroy();
  });

  it('drops the lift when the bar goes away', async () => {
    const bar = mountBottomBar(64);
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    await nextFrame();
    expect(trigger(w)!.style.getPropertyValue('--mushi-bottom')).not.toBe('');
    bar.remove();
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [document.body] });
    window.dispatchEvent(new Event('resize'));
    await nextFrame();
    expect(trigger(w)!.style.getPropertyValue('--mushi-bottom')).toBe('');
    w.destroy();
  });
});

/** What is pinned over the page: each box is hit only where it is, as in a browser. */
function mountBoxes(...boxes: Array<{ top: number; height: number; left?: number; width?: number; position?: string; id?: string }>): void {
  const els = boxes.map(({ top, height, left = 0, width = window.innerWidth, position = 'fixed', id = '' }) => {
    const el = document.body.appendChild(document.createElement('nav'));
    el.style.position = position;
    el.id = id;
    el.getBoundingClientRect = () => rect(top, height, left, width);
    return el;
  });
  Object.defineProperty(document, 'elementsFromPoint', {
    configurable: true,
    value: (x: number, y: number) => [
      ...els.filter((el) => {
        const r = el.getBoundingClientRect();
        return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
      }),
      document.body,
    ],
  });
}

const notice = (w: MushiWidget) => q(w, '.mushi-toast')!;
const offset = (el: HTMLElement) => el.style.getPropertyValue('--mushi-bottom');

/** A phone with a dock that floats above the bottom edge (lets-talk): 62 px high, 12 px up plus the phone's own strip. */
describe('a floating dock', () => {
  const size = { w: window.innerWidth, h: window.innerHeight };
  const viewport = (w: number, h: number) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: w });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: h });
    stubViewport(w);
  };
  beforeEach(() => viewport(360, 740));
  afterEach(() => viewport(size.w, size.h));

  const dock = (gap: number, width = 328) => ({ top: 740 - gap - 62, height: 62, left: (window.innerWidth - width) / 2, width });
  const shown = async (config: ConstructorParameters<typeof MushiWidget>[0]) => {
    const w = new MushiWidget(config, noopCallbacks);
    w.mount();
    await nextFrame();
    expect(w.showUpdateToast({ text: 'The developer replied to your report' })).toBe(true);
    return w;
  };

  it.each([[0, 12], [24, 32], [48, 56]])('the notice stands clear of it: strip %i px', async (_strip, gap) => {
    mountBoxes(dock(gap));
    const w = await shown({ trigger: 'manual' });
    expect(offset(notice(w))).toContain(`${gap + 62 + 8}px`);
    w.destroy();
  });

  it('so does the launcher', async () => {
    mountBoxes(dock(12));
    const w = await shown({});
    expect(offset(trigger(w)!)).toContain('82px');
    w.destroy();
  });

  it('also when it is drawn small in the middle of a wider phone', async () => {
    viewport(620, 740);
    mountBoxes(dock(12, 216));
    const w = await shown({ trigger: 'manual' });
    expect(offset(notice(w))).toContain('82px');
    w.destroy();
  });

  it('one that came after the widget is seen when the notice comes', async () => {
    const w = new MushiWidget({ trigger: 'manual' }, noopCallbacks);
    w.mount();
    await nextFrame();
    mountBoxes(dock(12));
    w.showUpdateToast({ text: 'The developer replied to your report' });
    expect(offset(notice(w))).toContain('82px');
    w.destroy();
  });

  it.each([
    ['a round button in the corner', { top: 660, height: 56, left: 288, width: 56 }],
    ['a bar further up', { top: 500, height: 62 }],
    ['a list heading that scrolls by', { top: 660, height: 40, position: 'sticky' }],
    ['our own question about rewards', { top: 600, height: 116, left: 56, width: 280, id: 'mushi-consent-banner' }],
  ])('%s lifts nothing', async (_, box) => {
    mountBoxes(box);
    const w = await shown({ trigger: 'manual' });
    expect(offset(notice(w))).toBe('');
    w.destroy();
  });

  it('a form with a field named "id" does not break it', async () => {
    const form = document.createElement('form');
    form.innerHTML = '<input type="hidden" name="id" value="7">';
    // In a browser `form.id` is then that field, not a text; jsdom does not do this.
    Object.defineProperty(form, 'id', { value: form.firstElementChild });
    document.body.append(form);
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [form, document.body] });
    const w = await shown({ trigger: 'manual' });
    expect(offset(notice(w))).toBe('');
    w.destroy();
  });

  it('nor does a small dock far from the corner of a wide screen', async () => {
    viewport(1280, 740);
    mountBoxes(dock(12, 216));
    const w = await shown({ trigger: 'manual' });
    expect(offset(notice(w))).toBe('');
    w.destroy();
  });
});

describe('the room the notice keeps for the launcher', () => {
  const gap = (w: MushiWidget) => notice(w).style.getPropertyValue('--_gap');
  const say = (w: MushiWidget) => w.showUpdateToast({ text: 'The developer replied to your report' });

  it('is there with a launcher and gone without one', async () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    say(w);
    expect(gap(w)).toBe('');
    // It goes with the launcher, under an open notice too.
    w.updateConfig({ trigger: 'manual' });
    expect(trigger(w)).toBeNull();
    expect(gap(w)).toBe('0px');
    w.updateConfig({ trigger: 'auto' });
    expect(gap(w)).toBe('');
    w.destroy();
  });

  // Apps that place the notice themselves took the 64 px into account (The Wanting Mind, lets-talk).
  it('stays where the app set the place itself', () => {
    for (const config of [{ anchor: { bottom: '40px' } }, { inset: { bottom: 40 } }, { position: 'top-right', inset: { top: 8 } }] as const) {
      const w = new MushiWidget({ trigger: 'manual', ...config }, noopCallbacks);
      w.mount();
      say(w);
      expect(gap(w), JSON.stringify(config)).toBe('');
      w.destroy();
    }
    // Only for the edge it set.
    const side = new MushiWidget({ trigger: 'manual', anchor: { right: '8px' } }, noopCallbacks);
    side.mount();
    say(side);
    expect(gap(side)).toBe('0px');
    side.destroy();

    document.documentElement.style.setProperty('--mushi-bottom', '40px');
    const byCss = new MushiWidget({ trigger: 'manual' }, noopCallbacks);
    byCss.mount();
    say(byCss);
    expect(gap(byCss)).toBe('');
    byCss.destroy();
    document.documentElement.style.removeProperty('--mushi-bottom');
  });
});

describe('stylesheet', () => {
  const css = getWidgetStyles('light');

  it('the notice clears the phone\'s own strip and the launcher, when there is one', () => {
    expect(css).toContain('.mushi-toast.bottom-left { bottom: calc(var(--mushi-bottom, calc(24px + env(safe-area-inset-bottom, 0px))) + var(--_gap, 64px)); }');
    expect(css).toContain('.mushi-toast.top-left { top: calc(var(--mushi-top, calc(24px + env(safe-area-inset-top, 0px))) + var(--_gap, 64px)); }');
  });

  it('keeps the edge tab flush with the edge inside the safe area', () => {
    expect(css).toMatch(/\.mushi-trigger\.edge-tab\.bottom-right,\s*\.mushi-trigger\.edge-tab\.top-right\s*\{\s*right: calc\(var\(--mushi-safe-area, 1\) \* env\(safe-area-inset-right, 0px\)\);/);
    expect(css).toMatch(/\.mushi-trigger\.edge-tab\.bottom-left,\s*\.mushi-trigger\.edge-tab\.top-left\s*\{\s*left: calc\(var\(--mushi-safe-area, 1\) \* env\(safe-area-inset-left, 0px\)\);/);
    // Bottom placement still clears the home indicator.
    expect(css).toContain('bottom: var(--mushi-bottom, calc(24px + env(safe-area-inset-bottom, 0px)));');
  });

  it('draws a 22px face inside a 44px tap area', () => {
    expect(css).toMatch(/\.mushi-trigger\.edge-tab \{\s*width: 44px;\s*height: 48px;\s*background: transparent;/);
    expect(css).toMatch(/\.mushi-trigger-face \{[^}]*width: 22px;/);
  });

  it('stops the pulsing dot and the tuck slide under reduced motion', () => {
    const reduced = css.split('@media (prefers-reduced-motion: reduce)').slice(1).join('');
    expect(reduced).toMatch(/\.mushi-trigger::before,\s*\.mushi-trigger::after \{ animation: none; \}/);
    expect(reduced).toContain('.mushi-trigger.edge-tab.tucked .mushi-trigger-face { transform: none !important; }');
  });

  // A box-shadow keyframe restyles and repaints the host page on every frame
  // (measured 2026-12-16: about 235 style recalcs a second with the launcher
  // shown). The dot may only animate what the compositor can run alone.
  it('pulses the dot with transform and opacity only, a set number of times', () => {
    const keyframes = (name: string) => css.match(new RegExp(`@keyframes ${name} \\{([\\s\\S]*?\\})\\s*\\}`))?.[1] ?? '';
    for (const name of ['mushi-pulse', 'mushi-pulse-ring']) {
      const props = [...keyframes(name).matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
      expect(props.length).toBeGreaterThan(0);
      expect(props.filter((p) => p !== 'transform' && p !== 'opacity')).toEqual([]);
    }
    expect(css).toMatch(/\.mushi-trigger::before \{[^}]*animation: mushi-pulse-ring 2\.4s [^;]* \d+;/);
    expect(css).toMatch(/\.mushi-trigger::after \{[^}]*animation: mushi-pulse 2\.4s [^;]* \d+;/);
    expect(css).not.toMatch(/animation: mushi-pulse[^;]*infinite/);
  });

  it('draws no dot or ring on the edge tab', () => {
    expect(css).toMatch(/\.mushi-trigger\.edge-tab::before,\s*\.mushi-trigger\.edge-tab::after \{ display: none; \}/);
  });
});

describe('scroll tuck', () => {
  it('tucks the same element while anything scrolls, then brings it back', () => {
    vi.useFakeTimers();
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    const t = trigger(w)!;
    const inner = document.createElement('div');
    document.body.appendChild(inner);
    // Inner scroll containers count: scroll doesn't bubble, the listener captures.
    inner.dispatchEvent(new Event('scroll'));
    expect(t.classList.contains('tucked')).toBe(true);
    expect(trigger(w)).toBe(t);
    vi.advanceTimersByTime(700);
    expect(t.classList.contains('tucked')).toBe(false);
    w.destroy();
  });

  it('never tucks a focused launcher, an open panel, or with tuckOnScroll: false', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    trigger(w)!.focus();
    document.dispatchEvent(new Event('scroll'));
    expect(trigger(w)!.classList.contains('tucked')).toBe(false);
    trigger(w)!.blur();
    w.open();
    document.dispatchEvent(new Event('scroll'));
    expect(trigger(w)!.classList.contains('tucked')).toBe(false);
    w.destroy();

    const off = new MushiWidget({ tuckOnScroll: false }, noopCallbacks);
    off.mount();
    document.dispatchEvent(new Event('scroll'));
    expect(trigger(off)!.classList.contains('tucked')).toBe(false);
    off.destroy();
  });

  it('stops listening on destroy', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    const t = trigger(w)!;
    w.destroy();
    document.dispatchEvent(new Event('scroll'));
    expect(t.classList.contains('tucked')).toBe(false);
  });
});

describe('edge tab drag', () => {
  /**
   * Give launchers a layout box (jsdom has none) so moveFab can clamp: the
   * CSS anchor puts the tab at top 600, and the applied drag offset moves it,
   * as a real layout would.
   */
  function layout(): void {
    const real = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (!this.classList.contains('mushi-trigger')) return real.call(this);
      const active = this.style.getPropertyValue('--mushi-drag-active') === '1';
      const dy = active ? parseFloat(this.style.getPropertyValue('--mushi-drag-y')) || 0 : 0;
      return rect(600 + dy, 48, window.innerWidth - 44, 44);
    });
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(44);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(48);
  }
  beforeEach(layout);
  function drag(t: HTMLElement, dx: number, dy: number): void {
    const at = (type: string, x: number, y: number) =>
      t.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true }));
    at('pointerdown', 1000, 620);
    at('pointermove', 1000 + dx, 620 + dy);
    at('pointerup', 1000 + dx, 620 + dy);
  }

  it('moves along its edge only and remembers the spot for the site', () => {
    const w = new MushiWidget({ trigger: 'edge-tab' }, noopCallbacks);
    w.mount();
    const t = trigger(w)!;

    drag(t, -300, -100);
    expect(t.style.getPropertyValue('--mushi-drag-x')).toBe('0px');
    expect(t.style.getPropertyValue('--mushi-drag-y')).toBe('-100px');
    expect(JSON.parse(localStorage.getItem('mushi_tab_pos')!)).toEqual({ x: 0, y: -100 });
    // The FAB keeps its own position.
    expect(localStorage.getItem('mushi_fab_pos')).toBeNull();
    w.destroy();

    const again = new MushiWidget({ trigger: 'edge-tab' }, noopCallbacks);
    again.mount();
    expect(trigger(again)!.style.getPropertyValue('--mushi-drag-y')).toBe('-100px');
    again.destroy();
  });

  it('keeps working when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError'); });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError'); });
    const w = new MushiWidget({ trigger: 'edge-tab' }, noopCallbacks);
    expect(() => w.mount()).not.toThrow();
    const t = trigger(w)!;

    expect(() => drag(t, 0, -80)).not.toThrow();
    expect(t.style.getPropertyValue('--mushi-drag-y')).toBe('-80px');
    w.destroy();
  });

  it('stays pinned with an explicit draggable: false; the FAB stays opt-in', () => {
    for (const config of [{ trigger: 'edge-tab' as const, draggable: false }, { trigger: 'auto' as const }]) {
      const w = new MushiWidget(config, noopCallbacks);
      w.mount();
      const t = trigger(w)!;
      drag(t, 0, -100);
      expect(t.style.getPropertyValue('--mushi-drag-y')).toBe('');
      w.destroy();
    }
  });

  it('never drags below a detected bottom bar', async () => {
    mountBottomBar(64);
    const w = new MushiWidget({ trigger: 'edge-tab' }, noopCallbacks);
    w.mount();
    await nextFrame();
    const t = trigger(w)!;

    drag(t, 0, 400);
    // Bottom edge of the tab: 600 + 48 + y must stay at or above innerHeight - 72.
    const y = parseFloat(t.style.getPropertyValue('--mushi-drag-y'));
    expect(600 + 48 + y).toBeLessThanOrEqual(window.innerHeight - 72);
    w.destroy();
  });
});

describe('hide for this visit', () => {
  it('hides the launcher until the tab closes, even through host show() calls', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open();
    const hide = q<HTMLButtonElement>(w, '[data-action="hide-launcher"]')!;
    expect(hide.textContent).toBe('Hide the bug button for this visit');
    hide.click();
    expect(w.getIsOpen()).toBe(false);
    expect(trigger(w)).toBeNull();
    expect(sessionStorage.getItem(LAUNCHER_DISMISSED_STORAGE_KEY)).toBe('1');
    expect(w.getWidgetDiagnostics().widgetSuppressed).toBe(true);
    // Mushi.open() still works without the launcher.
    w.open();
    expect(w.getIsOpen()).toBe(true);
    w.close();
    w.destroy();

    const nextPage = new MushiWidget({}, noopCallbacks);
    nextPage.mount();
    expect(trigger(nextPage)).toBeNull();
    // Hosts call show() on routine paths (glot.it: after every overlay closes).
    nextPage.showTrigger();
    expect(trigger(nextPage)).toBeNull();
    expect(sessionStorage.getItem(LAUNCHER_DISMISSED_STORAGE_KEY)).toBe('1');
    nextPage.destroy();

    // A new tab starts with an empty sessionStorage: the launcher is back.
    sessionStorage.clear();
    const newTab = new MushiWidget({}, noopCallbacks);
    newTab.mount();
    expect(trigger(newTab)).not.toBeNull();
    newTab.destroy();
  });

  it('is offered only for a visible floating launcher the host lets visitors hide', () => {
    for (const config of [{ dismissible: false }, { trigger: 'manual' as const }, { trigger: 'banner' as const }]) {
      const w = new MushiWidget(config, noopCallbacks);
      w.mount();
      w.open();
      expect(q(w, '[data-action="hide-launcher"]')).toBeNull();
      w.destroy();
    }
  });

  it('still hides for this page when sessionStorage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError'); });
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open();
    expect(() => q<HTMLButtonElement>(w, '[data-action="hide-launcher"]')!.click()).not.toThrow();
    expect(trigger(w)).toBeNull();
    w.destroy();
  });
});
