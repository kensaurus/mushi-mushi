/**
 * FILE: packages/web/src/widget.test.ts
 * PURPOSE: Lock down the `MushiWidget` constructor's defensive defaults for
 *          `triggerText`. The field is the only one in the constructor that
 *          uses falsy-OR (`||`) instead of nullish coalescing (`??`), and
 *          the difference matters: a caller that wires this to a cleared
 *          form input or pastes a snippet that emits `triggerText: ""`
 *          would otherwise render an invisible, glyphless trigger button.
 *
 *          See widget.ts:80 for the full reasoning. These tests pin that
 *          behaviour so a future refactor that "normalises" the operator
 *          across the constructor would fail loudly.
 *
 *          Also covers:
 *          - Host element pointer-events / sizing contract (non-interference)
 *          - hideOnSelector suppresses both trigger AND banner (unification)
 *          - removeBodyNudge runs on every suppression / hide / destroy path
 *          - Diagnostics fields surface the right health state
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { MushiWidget, type WidgetCallbacks } from './widget';
import { formatReceiptTime, shouldShowSdkFreshness, submitShortcutKey } from './widget-helpers';
import { ja } from './i18n/ja';
import { getWidgetStyles } from './styles';

const DEFAULT_TRIGGER = '\uD83D\uDC1B'; // 🐛

// Your reports and the overflow views load on demand (dist/chunks); fetch the
// chunk once up front so these tests can assert on the DOM synchronously.
beforeAll(async () => {
  await new MushiWidget({}, { onSubmit: () => {}, onOpen: () => {}, onClose: () => {}, onScreenshotRequest: () => {} }).preloadViews();
});

const noopCallbacks: WidgetCallbacks = {
  onSubmit: () => {},
  onOpen: () => {},
  onClose: () => {},
  onScreenshotRequest: () => {},
};

/** The constructor stores the resolved config in a private field. We need to
 *  reach in for assertions because the public surface only renders into a
 *  shadow root, which is overkill for testing a single field. Casting through
 *  `unknown` keeps the test honest about what we're doing. */
function readTriggerText(w: MushiWidget): string {
  return (w as unknown as { config: { triggerText: string } }).config.triggerText;
}

describe('MushiWidget constructor — triggerText defaults', () => {
  it('falls back to the bug emoji when triggerText is omitted', () => {
    const w = new MushiWidget({}, noopCallbacks);
    expect(readTriggerText(w)).toBe(DEFAULT_TRIGGER);
  });

  it('falls back to the bug emoji when triggerText is undefined', () => {
    const w = new MushiWidget({ triggerText: undefined }, noopCallbacks);
    expect(readTriggerText(w)).toBe(DEFAULT_TRIGGER);
  });

  it('falls back to the bug emoji when triggerText is an empty string', () => {
    // Regression: previously used `??`, which preserved '' verbatim and
    // rendered an invisible trigger button. The configurator snippet
    // generator used to emit `triggerText: ""` whenever a user cleared
    // the input, so empty string was a real path callers hit in practice.
    const w = new MushiWidget({ triggerText: '' }, noopCallbacks);
    expect(readTriggerText(w)).toBe(DEFAULT_TRIGGER);
  });

  it('preserves a real custom triggerText override', () => {
    const w = new MushiWidget({ triggerText: 'Report' }, noopCallbacks);
    expect(readTriggerText(w)).toBe('Report');
  });

  it('preserves a non-default emoji override', () => {
    const w = new MushiWidget({ triggerText: '\u{1F41E}' }, noopCallbacks); // 🐞
    expect(readTriggerText(w)).toBe('\u{1F41E}');
  });
});

// ── One-screen report: open() entry points ───────────────────────────────────

describe('MushiWidget.open — one-screen report', () => {
  /** jsdom doesn't provide window.matchMedia — stub it out so render() doesn't throw. */
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: undefined,
    });
  });

  function readStep(w: MushiWidget): string {
    return (w as unknown as { step: string }).step;
  }
  const readChip = (w: MushiWidget) => (w as unknown as { chip: string | null }).chip;
  const sq = (w: MushiWidget, sel: string) => (w as unknown as { shadow: ShadowRoot }).shadow.querySelector<HTMLElement>(sel);

  it('opens on the report screen with no type picked', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open();
    expect(readStep(w)).toBe('report');
    expect(readChip(w)).toBeNull();
    // Mushi Mushi works the type out: no built-in type tiles, an idea is one link away.
    expect(sq(w, '.mushi-tile')).toBeNull();
    expect(sq(w, '[data-category="idea"]')!.getAttribute('aria-pressed')).toBe('false');
    expect(sq(w, '[data-role="trying"]')).not.toBeNull();
    w.destroy();
  });

  it('preselects the type when a category is provided', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open({ category: 'bug' });
    expect(readStep(w)).toBe('report');
    expect(readChip(w)).toBe('bug');
    expect(sq(w, '.mushi-panel')!.dataset.cat).toBe('bug');
    w.destroy();
  });

  it('preselects Idea when featureRequest=true', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open({ featureRequest: true });
    expect(readStep(w)).toBe('report');
    expect(readChip(w)).toBe('idea');
    expect(sq(w, '[data-category="idea"]')!.getAttribute('aria-pressed')).toBe('true');
    // An idea is not a problem: no "What were you trying to do?" line.
    expect(sq(w, '[data-role="trying"]')).toBeNull();
    w.destroy();
  });

  it('calls onOpen callback when opened', () => {
    const onOpen = vi.fn();
    const w = new MushiWidget({}, { ...noopCallbacks, onOpen });
    w.open();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('does not call onOpen if already open', () => {
    const onOpen = vi.fn();
    const w = new MushiWidget({}, { ...noopCallbacks, onOpen });
    w.open();
    w.open(); // second call should be a no-op
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

// ── pulseTrigger ─────────────────────────────────────────────────────────────

describe('MushiWidget.pulseTrigger', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: undefined,
    });
  });

  it('is a callable method on the widget instance', () => {
    const w = new MushiWidget({}, noopCallbacks);
    expect(typeof w.pulseTrigger).toBe('function');
  });

  it('does not throw when called with no trigger element in shadow DOM', () => {
    const w = new MushiWidget({}, noopCallbacks);
    // Without a shadow DOM element visible, pulseTrigger should be a no-op
    expect(() => w.pulseTrigger()).not.toThrow();
  });

  it('does not throw when widget is open', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.open();
    // When open, pulseTrigger is a documented no-op
    expect(() => w.pulseTrigger()).not.toThrow();
  });
});

// ── Host element — non-interference contract ──────────────────────────────────

describe('MushiWidget host element — pass-through contract', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: undefined,
    });
  });

  /** Read the private host element via casting. */
  function getHost(w: MushiWidget): HTMLElement {
    return (w as unknown as { host: HTMLElement }).host;
  }

  it('host style is pass-through (pointer-events:none, 0×0) after mount()', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    const host = getHost(w);
    expect(host.style.pointerEvents).toBe('none');
    // jsdom may normalise '0' → '0px' for dimensional properties.
    expect(['0', '0px']).toContain(host.style.width);
    expect(['0', '0px']).toContain(host.style.height);
    expect(host.style.overflow).toBe('visible');
    w.destroy();
  });

  it('host style is pass-through before mount() (constructor safety)', () => {
    const w = new MushiWidget({}, noopCallbacks);
    // Should not blow up — syncHostChromeState is only called at mount() so
    // accessing it before mount is fine (host not yet in the DOM).
    expect(() => getHost(w)).not.toThrow();
  });

  // A `position: fixed` element always forms a stacking context, and a
  // z-indexed positioned one does too. If the host is either, every surface
  // inside the shadow root ranks inside the host's layer, so a host app's
  // `bannerConfig.zIndex: 130` can never sit under its own z-200 sheet.
  function formsStackingContext(el: HTMLElement): boolean {
    const s = getComputedStyle(el);
    if (s.position === 'fixed' || s.position === 'sticky') return true;
    if (s.position !== 'static' && s.position !== '' && s.zIndex !== '' && s.zIndex !== 'auto') return true;
    return false;
  }

  it('host does not form a stacking context, so each surface stacks in the page', () => {
    const w = new MushiWidget({ zIndex: 1234 }, noopCallbacks);
    w.mount();
    expect(formsStackingContext(getHost(w))).toBe(false);
    w.destroy();
  });

  it('host stays out of the stacking order after updateConfig changes zIndex', () => {
    const w = new MushiWidget({ zIndex: 1000 }, noopCallbacks);
    w.mount();
    w.updateConfig({ zIndex: 2000 });
    expect(formsStackingContext(getHost(w))).toBe(false);
    w.destroy();
  });

  it('banner ranks at the host-provided bannerConfig.zIndex in the page stacking order', () => {
    // The Wanting Mind sets 130 so its own TOC / Search / Settings sheets
    // (and their Close buttons) stack above the lime strip.
    const w = new MushiWidget({ trigger: 'banner', bannerConfig: { zIndex: 130 } }, noopCallbacks);
    w.mount();
    const shadow = (w as unknown as { shadow: ShadowRoot }).shadow;
    const banner = shadow.querySelector('.mushi-banner') as HTMLElement;
    expect(banner.style.getPropertyValue('--mushi-banner-z')).toBe('130');
    // Walk up across the shadow boundary to <html>: no ancestor may cap it.
    let node: Node | null = banner.parentNode;
    while (node) {
      const el = node instanceof ShadowRoot ? node.host : node;
      if (el instanceof HTMLElement && el !== document.documentElement) {
        expect(formsStackingContext(el), `${el.tagName}#${el.id} caps the banner`).toBe(false);
      }
      node = node instanceof ShadowRoot ? node.host.parentNode : el.parentNode;
    }
    w.destroy();
  });

  it('launcher and panel keep their own page-level z-index above content', () => {
    const w = new MushiWidget({ zIndex: 5000 }, noopCallbacks);
    w.mount();
    const shadow = (w as unknown as { shadow: ShadowRoot }).shadow;
    expect((shadow.querySelector('.mushi-trigger') as HTMLElement).style.zIndex).toBe('5000');
    expect((shadow.querySelector('.mushi-panel') as HTMLElement).style.zIndex).toBe('5001');
    w.destroy();
  });

  it('getWidgetDiagnostics reports widgetHostPointerSafe:true after mount()', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    const diag = w.getWidgetDiagnostics();
    expect(diag.widgetHostPointerSafe).toBe(true);
    w.destroy();
  });

  it('getWidgetDiagnostics reports widgetHostBounds as {0,0} after mount()', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    const diag = w.getWidgetDiagnostics();
    // jsdom always returns 0 for layout metrics but the shape must be present.
    expect(diag.widgetHostBounds).not.toBeNull();
    w.destroy();
  });

  it('getWidgetDiagnostics returns widgetHostBounds:null when not mounted', () => {
    const w = new MushiWidget({}, noopCallbacks);
    const diag = w.getWidgetDiagnostics();
    expect(diag.widgetHostBounds).toBeNull();
  });
});

// ── hideOnSelector — unified trigger + banner suppression ─────────────────────

describe('MushiWidget hideOnSelector — unified suppression', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: undefined,
    });
    document.querySelectorAll('[data-mushi-test-suppress]').forEach((el) => el.remove());
  });

  /** Injects a `<div data-mushi-test-suppress>` that matches the shared selector below. */
  function injectSuppressor(): HTMLElement {
    const el = document.createElement('div');
    el.setAttribute('data-mushi-test-suppress', '');
    document.body.appendChild(el);
    return el;
  }

  /** CSS selector used across all tests in this suite. */
  const SUPPRESS_SEL = '[data-mushi-test-suppress]';

  it('suppresses trigger when hideOnSelector element is present', () => {
    injectSuppressor();
    const w = new MushiWidget({ hideOnSelector: SUPPRESS_SEL }, noopCallbacks);
    w.mount();
    const diag = w.getWidgetDiagnostics();
    expect(diag.widgetSuppressed).toBe(true);
    w.destroy();
  });

  it('suppresses banner when hideOnSelector element is present', () => {
    injectSuppressor();
    const w = new MushiWidget(
      { trigger: 'banner', hideOnSelector: SUPPRESS_SEL },
      noopCallbacks,
    );
    w.mount();
    const diag = w.getWidgetDiagnostics();
    expect(diag.bannerRendered).toBe(false);
    expect(diag.widgetSuppressed).toBe(true);
    w.destroy();
  });

  it('banner is rendered when hideOnSelector element is absent', () => {
    const w = new MushiWidget(
      { trigger: 'banner', hideOnSelector: SUPPRESS_SEL },
      noopCallbacks,
    );
    w.mount();
    const diag = w.getWidgetDiagnostics();
    expect(diag.bannerRendered).toBe(true);
    expect(diag.widgetSuppressed).toBe(false);
    w.destroy();
  });

  it('widget unsuppressed after hideOnSelector element is removed', () => {
    const suppressor = injectSuppressor();
    const w = new MushiWidget(
      { trigger: 'banner', hideOnSelector: SUPPRESS_SEL },
      noopCallbacks,
    );
    w.mount();
    expect(w.getWidgetDiagnostics().widgetSuppressed).toBe(true);

    suppressor.remove();
    // isSuppressedByHost() reads the live DOM; once the element is gone the
    // diagnostics should immediately reflect that.
    expect(w.getWidgetDiagnostics().widgetSuppressed).toBe(false);
    w.destroy();
  });

  it('tolerates an invalid CSS selector without throwing', () => {
    const w = new MushiWidget(
      { hideOnSelector: ':::invalid:::' },
      noopCallbacks,
    );
    w.mount();
    expect(() => w.getWidgetDiagnostics()).not.toThrow();
    w.destroy();
  });
});

// ── banner — rich layout (message / label / links) ────────────────────────────

describe('MushiWidget banner — rich layout', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
  });

  const getShadow = (w: MushiWidget): ShadowRoot =>
    (w as unknown as { shadow: ShadowRoot }).shadow;

  it('renders pill, message, and flat actions when message is set', () => {
    const w = new MushiWidget(
      {
        trigger: 'banner',
        bannerConfig: {
          variant: 'neon',
          message: 'App is in active beta — expect rough edges.',
          label: 'Beta',
          bugCta: 'Report a bug',
          featureCta: true,
          featureCtaLabel: 'Feature request',
        },
      },
      noopCallbacks,
    );
    w.mount();
    const shadow = getShadow(w);
    expect(shadow.querySelector('.mushi-banner--rich')).not.toBeNull();
    expect(shadow.querySelector('.mushi-banner-pill')?.textContent).toBe('Beta');
    expect(shadow.querySelector('.mushi-banner-message')?.textContent).toBe(
      'App is in active beta — expect rough edges.',
    );
    expect(shadow.querySelector('.mushi-banner-link')?.textContent).toBe('Report a bug');
    w.destroy();
  });

  it('defaults the pill to "Feedback" (never "Beta") and hides it with label: false', () => {
    const withDefault = new MushiWidget(
      { trigger: 'banner', bannerConfig: { message: 'Hello' } },
      noopCallbacks,
    );
    withDefault.mount();
    expect(getShadow(withDefault).querySelector('.mushi-banner-pill')?.textContent).toBe('Feedback');
    withDefault.destroy();

    const noPill = new MushiWidget(
      { trigger: 'banner', bannerConfig: { message: 'Hello', label: false } },
      noopCallbacks,
    );
    noPill.mount();
    expect(getShadow(noPill).querySelector('.mushi-banner-pill')).toBeNull();
    noPill.destroy();
  });

  it('renders href links as safe anchors and featureRequest links as buttons', () => {
    const w = new MushiWidget(
      {
        trigger: 'banner',
        bannerConfig: {
          message: 'Hello',
          links: [
            { label: 'My submissions', href: 'https://example.com/feedback' },
            { label: 'Request', featureRequest: true },
            { label: '', href: 'https://example.com/skipped' },
            { label: 'Evil', href: 'javascript:alert(1)' },
          ],
        },
      },
      noopCallbacks,
    );
    w.mount();
    const shadow = getShadow(w);
    const anchors = Array.from(shadow.querySelectorAll('a.mushi-banner-link'));
    expect(anchors).toHaveLength(1);
    expect(anchors[0]?.getAttribute('href')).toBe('https://example.com/feedback');
    expect(anchors[0]?.getAttribute('target')).toBe('_blank');
    expect(anchors[0]?.getAttribute('rel')).toBe('noopener noreferrer');
    // The javascript: link degrades to a widget-opening <button>; the
    // empty-label link is skipped entirely.
    const buttons = Array.from(shadow.querySelectorAll('button.mushi-banner-link')).map(
      (b) => b.textContent,
    );
    expect(buttons).toContain('Request');
    expect(buttons).toContain('Evil');
    w.destroy();
  });

  it('keeps the legacy button-only layout when no message is set', () => {
    const w = new MushiWidget(
      { trigger: 'banner', bannerConfig: { bugCta: 'Report' } },
      noopCallbacks,
    );
    w.mount();
    const shadow = getShadow(w);
    expect(shadow.querySelector('.mushi-banner--rich')).toBeNull();
    expect(shadow.querySelector('.mushi-banner-btn')?.textContent).toBe('Report');
    w.destroy();
  });

  it('keeps the dismiss button a direct banner child so action overflow cannot clip it', () => {
    const w = new MushiWidget(
      { trigger: 'banner', bannerConfig: { message: 'Hello' } },
      noopCallbacks,
    );
    w.mount();
    const dismiss = getShadow(w).querySelector('.mushi-banner-dismiss');
    expect(dismiss?.parentElement?.classList.contains('mushi-banner')).toBe(true);
    w.destroy();
  });

  it('updateConfig({ bannerConfig }) switches an already-mounted widget to the rich layout', () => {
    // This is the runtime/dashboard-config path: the widget mounts from
    // bootstrap config before the remote banner copy arrives.
    const w = new MushiWidget({ trigger: 'banner' }, noopCallbacks);
    w.mount();
    expect(getShadow(w).querySelector('.mushi-banner--rich')).toBeNull();

    w.updateConfig({ bannerConfig: { message: 'Server-driven copy' } });
    expect(getShadow(w).querySelector('.mushi-banner--rich')).not.toBeNull();
    expect(getShadow(w).querySelector('.mushi-banner-message')?.textContent).toBe(
      'Server-driven copy',
    );
    w.destroy();
  });
});

// ── body nudge — cleanup on every suppression / hide / destroy path ───────────

describe('MushiWidget banner body-nudge cleanup', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
  });

  afterEach(() => {
    // Restore any body padding set by tests.
    document.body.style.paddingTop = '';
    document.body.style.paddingBottom = '';
    delete document.body.dataset.mushiBannerNudged;
    document.documentElement.style.removeProperty('--mushi-banner-offset');
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: undefined,
    });
    document.querySelectorAll('[data-onboarding-flow]').forEach((el) => el.remove());
  });

  it('destroy() removes the --mushi-banner-offset CSS variable', () => {
    const w = new MushiWidget({ trigger: 'banner' }, noopCallbacks);
    w.mount();
    // Manually apply a nudge to simulate a rendered banner.
    document.documentElement.style.setProperty('--mushi-banner-offset', '36px');
    document.body.style.paddingTop = '36px';
    document.body.dataset.mushiBannerNudged = 'top';

    w.destroy();

    expect(document.documentElement.style.getPropertyValue('--mushi-banner-offset')).toBe('');
    expect(document.body.style.paddingTop).toBe('');
  });

  it('hideTrigger() removes banner body nudge', () => {
    const w = new MushiWidget({ trigger: 'banner' }, noopCallbacks);
    w.mount();
    document.documentElement.style.setProperty('--mushi-banner-offset', '36px');
    document.body.style.paddingTop = '36px';
    document.body.dataset.mushiBannerNudged = 'top';

    w.hideTrigger();

    expect(document.documentElement.style.getPropertyValue('--mushi-banner-offset')).toBe('');
    expect(document.body.style.paddingTop).toBe('');
    w.destroy();
  });

  it('hideOnSelector suppression removes body nudge via getWidgetDiagnostics safety check', () => {
    // Inject suppressor, mount, set nudge manually, then verify diagnostics
    // report suppressed (meaning renderBanner would clear the nudge on re-render).
    const el = document.createElement('div');
    el.setAttribute('data-onboarding-flow', '');
    document.body.appendChild(el);

    const w = new MushiWidget(
      { trigger: 'banner', hideOnSelector: '[data-onboarding-flow]' },
      noopCallbacks,
    );
    w.mount();

    const diag = w.getWidgetDiagnostics();
    expect(diag.widgetSuppressed).toBe(true);
    expect(diag.bannerRendered).toBe(false);
    w.destroy();
  });
});

// ── progressive disclosure — host categories behind "More…" ─────────────────

describe('MushiWidget progressive disclosure — host categories', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: undefined,
    });
  });

  const getShadow = (w: MushiWidget): ShadowRoot =>
    (w as unknown as { shadow: ShadowRoot }).shadow;

  it('shows host categories as tiles after the words, with no More… button, on every open', () => {
    // Regression (Sentry 14751132/1): a picked type used to stay picked across navigation.
    const w = new MushiWidget({ categories: [{ id: 'billing', label: 'Billing' }] }, noopCallbacks);
    w.mount();
    w.open();
    const tile = () => getShadow(w).querySelector('[data-region="body"] .mushi-tiles-host [data-category="billing"]');
    expect(tile()).not.toBeNull();
    expect(getShadow(w).querySelector('[data-region="lead"] .mushi-tile')).toBeNull();
    expect(getShadow(w).querySelector('[data-action="show-all-categories"]')).toBeNull();
    (tile() as HTMLElement).click();
    expect(tile()!.getAttribute('aria-checked')).toBe('true');

    w.close();
    w.open();
    expect(tile()!.getAttribute('aria-checked')).toBe('false');
    w.destroy();
  });

  // The Wanting Mind's categories reuse the built-in ids `slow`, `visual` and
  // `confusing` to relabel them. Appending them after the built-ins showed
  // "App feels slow", "Visual / layout issue" and "Hard to understand" twice.
  const TWM_LIKE = [
    { id: 'broken', label: "Something's broken", baseCategory: 'bug' as const },
    { id: 'slow', label: 'App feels slow', baseCategory: 'slow' as const },
    { id: 'visual', label: 'Visual / layout issue', baseCategory: 'visual' as const },
    { id: 'confusing', label: 'Hard to understand', baseCategory: 'confusing' as const },
    { id: 'general', label: 'General feedback' },
  ];
  const chipLabels = (w: MushiWidget) =>
    [...getShadow(w).querySelectorAll('.mushi-tile[data-action="chip"]')].map((b) => b.textContent);

  it('a host category with a built-in id shows once, with the host label', () => {
    const w = new MushiWidget({ categories: TWM_LIKE }, noopCallbacks);
    w.mount();
    w.open();
    expect(getShadow(w).querySelectorAll('[data-category="slow"]')).toHaveLength(1);
    expect(getShadow(w).querySelector('[data-category="slow"]')?.textContent).toBe('App feels slow');
    expect(chipLabels(w)).toEqual(TWM_LIKE.map((c) => c.label));
    const labels = chipLabels(w);
    expect(labels.length).toBe(new Set(labels).size);
    for (const id of ['slow', 'visual', 'confusing', 'broken', 'general']) {
      expect(getShadow(w).querySelectorAll(`[data-category="${id}"]`), id).toHaveLength(1);
    }
    // Picking one checks exactly one chip.
    (getShadow(w).querySelector('[data-category="slow"]') as HTMLElement).click();
    expect(getShadow(w).querySelectorAll('[data-category="slow"][aria-checked="true"]')).toHaveLength(1);
    w.destroy();
  });

  it('hides More… when every host category overrides a built-in chip', () => {
    const w = new MushiWidget({ categories: TWM_LIKE.slice(1, 4) }, noopCallbacks);
    w.mount();
    w.open();
    expect(getShadow(w).querySelector('[data-action="show-all-categories"]')).toBeNull();
    expect(chipLabels(w)).toContain('Visual / layout issue');
    w.destroy();
  });

  it('a category id the host lists twice renders once, with its first definition', () => {
    const w = new MushiWidget(
      { categories: [{ id: 'billing', label: 'Billing' }, { id: 'billing', label: 'Billing again' }] },
      noopCallbacks,
    );
    w.mount();
    w.open();
    const billing = getShadow(w).querySelectorAll('[data-category="billing"]');
    expect(billing).toHaveLength(1);
    expect(billing[0].textContent).toBe('Billing');
    w.destroy();
  });
});

// ── screenshot preview + sensitive-info hint ──────────────────────────────────

describe('MushiWidget screenshot preview + sensitive-info hint', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: undefined,
    });
  });

  const getShadow = (w: MushiWidget): ShadowRoot =>
    (w as unknown as { shadow: ShadowRoot }).shadow;
  // A 1x1 transparent PNG data URL — stands in for a captured screenshot.
  const DATA_URL =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC';

  it('renders the preview image and the default privacy hint when a screenshot is attached', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open({ featureRequest: true }); // lands directly on the details step
    w.setScreenshotAttached(true);
    w.setScreenshotPreview(DATA_URL);

    const img = getShadow(w).querySelector('.mushi-screenshot-preview img') as HTMLImageElement | null;
    expect(img).not.toBeNull();
    expect(img!.getAttribute('src')).toBe(DATA_URL);

    const hint = getShadow(w).querySelector('.mushi-screenshot-hint');
    expect(hint).not.toBeNull();
    // Default English copy nudges the user to remove anything private.
    expect(hint!.textContent).toContain('remove it');
    w.destroy();
  });

  it('hides the hint caption when screenshotSensitiveHint is false (preview still shows)', () => {
    const w = new MushiWidget({ screenshotSensitiveHint: false }, noopCallbacks);
    w.mount();
    w.open({ featureRequest: true });
    w.setScreenshotAttached(true);
    w.setScreenshotPreview(DATA_URL);

    expect(getShadow(w).querySelector('.mushi-screenshot-preview img')).not.toBeNull();
    expect(getShadow(w).querySelector('.mushi-screenshot-hint')).toBeNull();
    w.destroy();
  });

  it('shows a custom hint string verbatim', () => {
    const custom = 'Hide your account number before sending.';
    const w = new MushiWidget({ screenshotSensitiveHint: custom }, noopCallbacks);
    w.mount();
    w.open({ featureRequest: true });
    w.setScreenshotAttached(true);
    w.setScreenshotPreview(DATA_URL);

    expect(getShadow(w).querySelector('.mushi-screenshot-hint')?.textContent).toContain(custom);
    w.destroy();
  });

  it('drops the preview when the screenshot is detached', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open({ featureRequest: true });
    w.setScreenshotAttached(true);
    w.setScreenshotPreview(DATA_URL);
    expect(getShadow(w).querySelector('.mushi-screenshot-preview')).not.toBeNull();

    w.setScreenshotAttached(false); // also clears the preview internally
    expect(getShadow(w).querySelector('.mushi-screenshot-preview')).toBeNull();
    w.destroy();
  });
});

// ── Form draft persistence across re-renders ─────────────────────────────────

describe('MushiWidget — description draft survives background render', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: undefined,
    });
  });

  const getShadow = (w: MushiWidget): ShadowRoot =>
    (w as unknown as { shadow: ShadowRoot }).shadow;

  it('preserves typed description when capture state triggers a re-render', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open({ featureRequest: true });

    const textarea = getShadow(w).querySelector('textarea.mushi-textarea') as HTMLTextAreaElement;
    expect(textarea).not.toBeNull();
    textarea.value = 'Steps to reproduce: tap Save twice';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));

    // Mimics attach-screenshot success or quiet inbox poll side-effects.
    w.setScreenshotCapturing(true);
    w.setScreenshotCapturing(false);

    const restored = getShadow(w).querySelector('textarea.mushi-textarea') as HTMLTextAreaElement;
    expect(restored.value).toBe('Steps to reproduce: tap Save twice');
    w.destroy();
  });

  it('refreshReporterInboxQuiet updates the badge without touching the textarea', async () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open({ featureRequest: true });

    const textarea = getShadow(w).querySelector('textarea.mushi-textarea') as HTMLTextAreaElement;
    textarea.value = 'Still typing…';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));

    (w as unknown as { reporterReports: Array<{ unread_count: number }> }).reporterReports = [
      { unread_count: 2 },
    ];
    await w.refreshReporterInboxQuiet();

    const after = getShadow(w).querySelector('textarea.mushi-textarea') as HTMLTextAreaElement;
    expect(after.value).toBe('Still typing…');
    w.destroy();
  });
});

// ── Element-selector error feedback (symmetric with screenshot errors) ───────

describe('MushiWidget — element selector error feedback', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: undefined,
    });
  });

  const getShadow = (w: MushiWidget): ShadowRoot =>
    (w as unknown as { shadow: ShadowRoot }).shadow;
  const elementBtn = (w: MushiWidget) =>
    getShadow(w).querySelector('[data-action="element"]') as HTMLButtonElement | null;

  it('shows the failed label and error class after setElementError(true)', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open({ featureRequest: true });

    w.setElementError(true);

    const btn = elementBtn(w);
    expect(btn).not.toBeNull();
    expect(btn!.className).toContain('error');
    expect(btn!.getAttribute('aria-label')).toContain("Couldn't select");
    w.destroy();
  });

  it('clears the error and stops the capturing spinner via setElementError', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open({ featureRequest: true });

    w.setElementCapturing(true);
    w.setElementError(true);
    expect((w as unknown as { elementCapturing: boolean }).elementCapturing).toBe(false);
    expect((w as unknown as { elementError: boolean }).elementError).toBe(true);
    w.destroy();
  });

  it('a successful selection clears a stale error from a previous attempt', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open({ featureRequest: true });

    w.setElementError(true);
    w.setElementSelected(true);

    const btn = elementBtn(w);
    expect(btn!.className).not.toContain('error');
    expect(btn!.getAttribute('aria-label')).toContain('Element selected');
    w.destroy();
  });

  it('starting a new capture attempt clears a stale error', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open({ featureRequest: true });

    w.setElementError(true);
    w.setElementCapturing(true);
    expect((w as unknown as { elementError: boolean }).elementError).toBe(false);
    w.destroy();
  });

  it('open() resets any stale elementError from a previous session', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open({ featureRequest: true });
    w.setElementError(true);
    w.close();

    w.open({ featureRequest: true });
    expect((w as unknown as { elementError: boolean }).elementError).toBe(false);
    w.destroy();
  });

  // mushi-report: 5ec5f9e8-0f0a-474e-955b-3310e0ef4f51
  it('restores focus to the Point-at-it button when showPanel() runs after canceling or finishing element picking', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open({ featureRequest: true });

    const btnBefore = elementBtn(w)!;
    btnBefore.focus();
    expect(getShadow(w).activeElement).toBe(btnBefore);

    // Cancel path (Escape): setElementCapturing(true) -> hidePanel() -> setElementCapturing(false) -> showPanel()
    w.setElementCapturing(true);
    w.hidePanel();
    w.setElementCapturing(false);
    w.showPanel();
    expect(getShadow(w).activeElement).toBe(elementBtn(w));

    // Confirm path (Enter / click): setElementCapturing(true) -> hidePanel() -> setElementSelected(true) -> showPanel()
    w.setElementCapturing(true);
    w.hidePanel();
    w.setElementSelected(true);
    w.showPanel();
    expect(getShadow(w).activeElement).toBe(elementBtn(w));

    // Fallback path: if the picker button disappears on re-render, focus moves to the first focusable control in the panel.
    w.setElementCapturing(true);
    w.hidePanel();
    w.setElementCapturing(false);
    w.setCaptureAvailability({ element: false });
    w.showPanel();
    expect(elementBtn(w)).toBeNull();
    const firstFocusable = Array.from(
      getShadow(w).querySelectorAll<HTMLElement>(
        '.mushi-panel button:not([disabled]), .mushi-panel [href], .mushi-panel input:not([disabled]), .mushi-panel textarea:not([disabled]), .mushi-panel [tabindex]:not([tabindex="-1"])',
      ),
    ).find((el) => !el.closest('[hidden]'));
    expect(firstFocusable).toBeTruthy();
    expect(getShadow(w).activeElement).toBe(firstFocusable);

    w.destroy();
  });
});

// ── Live-QA polish (2026-10-02, Windows Chrome), ported to the one-screen report ─

describe('MushiWidget — live-QA polish', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: undefined,
    });
  });

  const getShadow = (w: MushiWidget): ShadowRoot =>
    (w as unknown as { shadow: ShadowRoot }).shadow;
  const readStep = (w: MushiWidget): string => (w as unknown as { step: string }).step;
  const q = <T extends Element = HTMLElement>(w: MushiWidget, sel: string): T | null =>
    getShadow(w).querySelector(sel) as T | null;
  const LONG = 'The save button does nothing when I click it twice';
  const REPORT_ID = 'abcdef12-3456-7890-abcd-ef1234567890';

  function typeDescription(w: MushiWidget, text: string): void {
    const ta = q<HTMLTextAreaElement>(w, 'textarea.mushi-textarea')!;
    ta.value = text;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function submit(w: MushiWidget): void {
    q<HTMLButtonElement>(w, '[data-action="submit"]')!.click();
  }

  // Item 1
  it('the built-in trigger opens the report screen with no type preselected', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    q<HTMLButtonElement>(w, '.mushi-trigger')!.click();
    expect(readStep(w)).toBe('report');
    expect((w as unknown as { chip: string | null }).chip).toBeNull();
    expect(q(w, '.mushi-panel')!.dataset.cat).toBeUndefined();
    w.destroy();
  });

  it('the banner "Report a bug" lands on the report screen with Bug picked (both layouts)', () => {
    const w = new MushiWidget({ trigger: 'banner' }, noopCallbacks);
    w.mount();
    q<HTMLButtonElement>(w, '.mushi-banner-btn')!.click();
    expect(readStep(w)).toBe('report');
    // No Bug tile any more: the header carries the type.
    expect(q(w, '.mushi-panel')!.dataset.cat).toBe('bug');
    expect(q(w, '.mushi-header .mushi-header-type svg')).not.toBeNull();
    w.destroy();

    const rich = new MushiWidget({ trigger: 'banner', bannerConfig: { message: 'Beta' } }, noopCallbacks);
    rich.mount();
    q<HTMLButtonElement>(rich, '.mushi-banner-link')!.click();
    expect(q(rich, '.mushi-panel')!.dataset.cat).toBe('bug');
    rich.destroy();
  });

  // QA (console): the beta footer said "Sent to <email>" — nothing is emailed.
  it('beta copy says who sees the report and offers the email as a separate contact link', async () => {
    vi.useFakeTimers();
    const beta = { enabled: true, appName: 'Acme', contactEmail: 'dev@acme.test' };
    const w = new MushiWidget({ betaMode: beta }, { ...noopCallbacks, onSubmit: () => Promise.resolve({ reportId: REPORT_ID, queuedOffline: false }) });
    w.mount();
    w.open();
    // ADR 0070: the beta copy sits behind a header chip, not in the form.
    expect(q(w, '.mushi-beta-strip')).toBeNull();
    q<HTMLButtonElement>(w, '[data-action="toggle-beta"]')!.click();
    expect(q(w, '[data-action="toggle-beta"]')!.getAttribute('aria-expanded')).toBe('true');
    expect(q(w, '.mushi-beta-strip')!.textContent).not.toMatch(/Reports go to|Sent to/);
    expect(q<HTMLAnchorElement>(w, '.mushi-beta-strip a')!.getAttribute('href')).toBe('mailto:dev@acme.test');
    typeDescription(w, LONG);
    submit(w);
    await vi.advanceTimersByTimeAsync(500);
    const footer = q(w, '.mushi-beta-receipt')!;
    expect(footer.textContent).toContain('The Acme team will see this');
    expect(footer.textContent).toContain('Questions? dev@acme.test');
    expect(footer.textContent).not.toContain('Sent to');
    expect(q<HTMLAnchorElement>(w, '.mushi-beta-receipt a')!.getAttribute('href')).toBe('mailto:dev@acme.test');
    w.destroy();

    const ja = new MushiWidget({ locale: 'ja', betaMode: { enabled: true } }, { ...noopCallbacks, onSubmit: () => Promise.resolve({ reportId: REPORT_ID, queuedOffline: false }) });
    ja.mount();
    ja.open();
    typeDescription(ja, '保存ボタンが反応しません');
    submit(ja);
    await vi.advanceTimersByTimeAsync(500);
    expect(q(ja, '.mushi-beta-receipt')!.textContent).toBe('チームが確認します');
    ja.destroy();
  });

  // Items 2 + 9
  it('the idea link swaps the placeholder and submits user_category=feature', () => {
    const onSubmit = vi.fn();
    const w = new MushiWidget({}, { ...noopCallbacks, onSubmit });
    w.mount();
    w.open();
    expect(q(w, '[data-category="idea"]')!.textContent).toBe("It's an idea, not a problem");
    q<HTMLButtonElement>(w, '[data-category="idea"]')!.click();
    expect(q(w, '[data-category="idea"]')!.textContent).toBe("It's a problem, not an idea");
    expect(q<HTMLTextAreaElement>(w, 'textarea.mushi-textarea')!.placeholder).toBe('What would you like it to do?');
    typeDescription(w, 'Please add a CSV export for my invoices');
    submit(w);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      category: 'other',
      userCategory: 'feature',
      intent: 'Feature request',
    }));
    w.destroy();
  });

  it('the idea link is feature mode in Japanese too', () => {
    const onSubmit = vi.fn();
    const w = new MushiWidget({ locale: 'ja' }, { ...noopCallbacks, onSubmit });
    w.mount();
    w.open();
    expect(q(w, '[data-category="idea"]')!.textContent).toBe('問題ではなくアイデアです');
    q<HTMLButtonElement>(w, '[data-category="idea"]')!.click();
    expect(q(w, '[data-category="idea"]')!.textContent).toBe('アイデアではなく問題です');
    expect(q<HTMLTextAreaElement>(w, 'textarea.mushi-textarea')!.placeholder).toBe('どんな機能があると嬉しいですか？');
    typeDescription(w, 'ダークモードを追加してほしいです');
    submit(w);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ userCategory: 'feature' }));
    w.destroy();
  });

  it('a host custom category id stays the userCategory, with its own intent chips', () => {
    const onSubmit = vi.fn();
    const w = new MushiWidget({
      categories: [{ id: 'ideas', label: 'Ideas', baseCategory: 'other', intents: ['Feature request', 'Other'] }],
    }, { ...noopCallbacks, onSubmit });
    w.mount();
    w.open({ category: 'ideas' });
    q<HTMLButtonElement>(w, '[data-intent="Feature request"]')!.click();
    typeDescription(w, 'Please add a CSV export for my invoices');
    submit(w);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ category: 'other', userCategory: 'ideas', intent: 'Feature request' }));
    w.destroy();
  });

  it('a preset built-in type sends its category and no userCategory; nothing picked sends "other"', () => {
    const onSubmit = vi.fn();
    const w = new MushiWidget({}, { ...noopCallbacks, onSubmit });
    w.mount();
    w.open({ category: 'bug' });
    // A Bug asks "What happened?" instead of its own quick picks; the pick follows from the answer.
    expect(q(w, '[data-intent]')).toBeNull();
    q<HTMLButtonElement>(w, '[data-action="feeling"][data-value="stuck_after_error"]')!.click();
    // The free text never asks a question ① or ② already asked.
    expect(q<HTMLTextAreaElement>(w, 'textarea.mushi-textarea')!.placeholder).toBe('Anything else? What you saw, and what you expected (optional)');
    typeDescription(w, LONG);
    submit(w);
    expect(onSubmit.mock.calls[0][0]).toEqual({ category: 'bug', description: LONG, intent: 'Crash', feeling: 'stuck_after_error' });
    w.destroy();

    const onSubmit2 = vi.fn();
    const w2 = new MushiWidget({}, { ...noopCallbacks, onSubmit: onSubmit2 });
    w2.mount();
    w2.open();
    expect(q(w2, '[data-intent]')).toBeNull();
    typeDescription(w2, LONG);
    submit(w2);
    expect(onSubmit2.mock.calls[0][0]).toEqual({ category: 'other', description: LONG });
    w2.destroy();
  });

  // Item 3
  it('picks ⌘ on Apple platforms and Ctrl elsewhere', () => {
    expect(submitShortcutKey('MacIntel')).toBe('⌘');
    expect(submitShortcutKey('iPad')).toBe('⌘');
    expect(submitShortcutKey('macOS')).toBe('⌘');
    expect(submitShortcutKey('Win32')).toBe('Ctrl');
    expect(submitShortcutKey('Windows')).toBe('Ctrl');
    expect(submitShortcutKey('Linux x86_64')).toBe('Ctrl');
  });

  it('the meter under the textarea says what is enough, then shows "Ctrl + Enter to send" on Windows', () => {
    const spy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open();
    // ADR 0070: validation sits next to the field, never as a footer sentence.
    expect(q(w, '.mushi-footer-hint')).toBeNull();
    // No minimum length, so no character count and no ring.
    expect(q(w, '[data-region="meter"] #mushi-hint')!.textContent).toBe('Say what you were doing, or pick what happened');
    expect(q(w, '.mushi-ring')).toBeNull();
    typeDescription(w, 'ok');
    expect(q(w, '#mushi-hint')!.textContent).toBe('Ctrl + Enter to send');
    typeDescription(w, LONG);
    expect(q(w, '#mushi-hint')!.textContent).toBe('Ctrl + Enter to send');
    expect(q(w, '#mushi-hint')!.classList.contains('ok')).toBe(true);
    spy.mockRestore();
    w.destroy();
  });

  it('names no keys on a phone: there the meter says the report can go', () => {
    vi.mocked(window.matchMedia).mockImplementation((query) => ({ matches: query === '(pointer: coarse)', addEventListener: vi.fn(), removeEventListener: vi.fn() }) as never);
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open();
    typeDescription(w, LONG);
    expect(q(w, '#mushi-hint')!.textContent).toBe('Ready to send');
    expect(q(w, '#mushi-hint')!.classList.contains('ok')).toBe(true);
    w.destroy();
  });

  // Item 4 (owner's console audit, 2026-12-16: no minimum length; any one thing the reporter chose)
  it('Send needs any one thing the reporter said or chose — an auto-capture is not enough', () => {
    const onSubmit = vi.fn();
    const w = new MushiWidget({}, { ...noopCallbacks, onSubmit });
    w.mount();
    w.open();
    const send = () => q<HTMLButtonElement>(w, '[data-action="submit"]')!;
    expect(send().dataset.ready).toBe('false');
    submit(w);
    expect(onSubmit).not.toHaveBeenCalled();

    // Screenshot captured on open (no click): still disabled.
    w.setScreenshotAttached(true);
    expect(send().dataset.ready).toBe('false');

    // Pointing at an element is a deliberate attachment.
    w.setElementSelected(true);
    expect(send().dataset.ready).toBe('true');
    w.setElementSelected(false);
    expect(send().dataset.ready).toBe('false');

    // One character is enough: there is no minimum length.
    typeDescription(w, 'x');
    expect(send().dataset.ready).toBe('true');
    typeDescription(w, '   ');
    expect(send().dataset.ready).toBe('false');
    w.destroy();
  });

  it('a screenshot the reporter asked for enables Send without text', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open();
    w.setScreenshotAttached(false);
    q<HTMLButtonElement>(w, '[data-action="screenshot"]')!.click();
    w.setScreenshotAttached(true);
    expect(q<HTMLElement>(w, '[data-action="submit"]')!.dataset.ready).toBe('true');
    w.destroy();
  });

  it('has no minimum in any locale, and ignores the deprecated minDescriptionLength', () => {
    const ja = new MushiWidget({ locale: 'ja' }, noopCallbacks);
    ja.mount();
    ja.open();
    typeDescription(ja, '壊れた');
    expect(q<HTMLElement>(ja, '[data-action="submit"]')!.dataset.ready).toBe('true');
    ja.destroy();

    const strict = new MushiWidget({ minDescriptionLength: 20 }, noopCallbacks);
    strict.mount();
    strict.open();
    typeDescription(strict, 'Save');
    expect(q<HTMLElement>(strict, '[data-action="submit"]')!.dataset.ready).toBe('true');
    strict.destroy();
  });

  // Item 5
  it('a failed capture shows an actionable reason and a Try again button', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open({ featureRequest: true });

    // The capture module reports the specific reason first; the caller's
    // reasonless failure afterwards must not overwrite it.
    w.setScreenshotError(true, 'taint');
    w.setScreenshotError(true);
    const btn = q<HTMLButtonElement>(w, '[data-action="screenshot"]')!;
    // ADR 0070: an icon tool; its label is the accessible name and tooltip.
    expect(btn.getAttribute('aria-label')).toContain('Try again');
    expect(btn.getAttribute('title')).toContain('Try again');
    expect(btn.disabled).toBe(false);
    expect(q(w, '[data-role="screenshot-reason"]')!.textContent).toContain('another site');

    w.setScreenshotError(true, 'permission');
    expect(q(w, '[data-role="screenshot-reason"]')!.textContent).toContain('Allow it');

    // A retry clears the stale reason.
    w.setScreenshotCapturing(true);
    expect(q(w, '[data-role="screenshot-reason"]')).toBeNull();
    w.setScreenshotError(true);
    expect(q(w, '[data-role="screenshot-reason"]')!.textContent).toBe('Capture failed.');
    w.destroy();
  });

  it('receipt: sent before signing in again, it says replies follow a sign-in', async () => {
    vi.useFakeTimers();
    const w = new MushiWidget({}, {
      ...noopCallbacks,
      onSubmit: () => Promise.resolve({ reportId: REPORT_ID, queuedOffline: false }),
      isReporterConfirmed: () => false,
    });
    w.mount();
    w.open({ featureRequest: true });
    typeDescription(w, LONG);
    submit(w);
    await vi.advanceTimersByTimeAsync(500);
    expect(q(w, '.mushi-success-sla')!.textContent).toBe('Sent. Sign in to follow its progress.');
    w.destroy();
    vi.useRealTimers();
  });

  // Items 6 + 7
  it('receipt: proper title, id, zoned date-time, Done, no Back, no auto-close', async () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    const w = new MushiWidget({}, {
      ...noopCallbacks,
      onClose,
      onSubmit: () => Promise.resolve({ reportId: REPORT_ID, queuedOffline: false }),
    });
    w.mount();
    w.open({ featureRequest: true });
    typeDescription(w, LONG);
    submit(w);
    await vi.advanceTimersByTimeAsync(500);

    expect(readStep(w)).toBe('success');
    expect(q(w, '#mushi-title')!.textContent).toBe('Sent');
    expect(q(w, '[data-action="back"]')).toBeNull();
    expect(q(w, '.mushi-success-receipt-id')!.textContent).toContain('#abcdef12');
    expect(q(w, '.mushi-success-sla')!.textContent).toBe("We'll let you know here when there's news.");
    const time = q(w, 'time.mushi-success-meta')!;
    expect(time.getAttribute('datetime')).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(time.textContent).not.toMatch(/^\d{2}:\d{2}:\d{2}$/);

    // The panel used to auto-close at 2.8 s / 6 s under the reader.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(w.getIsOpen()).toBe(true);

    q<HTMLButtonElement>(w, '[data-action="done"]')!.click();
    expect(w.getIsOpen()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    w.destroy();
  });

  it('a queued/retrying send never claims "report received"', async () => {
    vi.useFakeTimers();
    const w = new MushiWidget({}, {
      ...noopCallbacks,
      onReporterReportsRequest: () => Promise.resolve([]),
      onSubmit: () => Promise.resolve({ reportId: null, queuedOffline: true, failureKind: 'retrying' as const }),
    });
    w.mount();
    w.open({ featureRequest: true });
    typeDescription(w, LONG);
    submit(w);
    await vi.advanceTimersByTimeAsync(500);

    expect(q(w, '#mushi-title')!.textContent).toBe('Queued — retrying');
    expect(q(w, '[data-action="track-report"]')).toBeNull();
    w.destroy();
  });

  it('a report that could not be kept says it was not sent, and keeps the text', async () => {
    vi.useFakeTimers();
    const w = new MushiWidget({}, {
      ...noopCallbacks,
      onReporterReportsRequest: () => Promise.resolve([]),
      onSubmit: () => Promise.resolve({ reportId: null, queuedOffline: false, failureKind: 'not_saved' as const }),
    });
    w.mount();
    w.open({ featureRequest: true });
    typeDescription(w, LONG);
    submit(w);
    await vi.advanceTimersByTimeAsync(500);

    expect(q(w, '[data-role="not-sent"]')?.textContent).toContain("This browser can't keep it safely to send later.");
    expect(q<HTMLTextAreaElement>(w, 'textarea')?.value).toBe(LONG);
    expect(q(w, '#mushi-title')?.textContent).not.toBe('Queued — retrying');
    w.destroy();
  });

  it('formats the receipt time with date and zone, tolerating a bad locale tag', () => {
    const text = formatReceiptTime(new Date(Date.UTC(2026, 9, 2, 1, 37, 50)), 'en-US');
    expect(text).toContain('Oct');
    expect(text).toMatch(/GMT|UTC|[A-Z]{2,4}/);
    expect(() => formatReceiptTime(new Date(), 'not a locale!!')).not.toThrow();
  });

  // Item 8
  it('"Track it" opens that report\'s thread', async () => {
    vi.useFakeTimers();
    const onReporterCommentsRequest = vi.fn().mockResolvedValue([]);
    const w = new MushiWidget({}, {
      ...noopCallbacks,
      onSubmit: () => Promise.resolve({ reportId: REPORT_ID, queuedOffline: false }),
      onReporterReportsRequest: () => Promise.resolve([
        { id: REPORT_ID, status: 'new', summary: 'Save does nothing', created_at: new Date().toISOString() },
      ] as never),
      onReporterCommentsRequest,
    });
    w.mount();
    w.open({ featureRequest: true });
    typeDescription(w, LONG);
    submit(w);
    await vi.advanceTimersByTimeAsync(500);

    q<HTMLButtonElement>(w, '[data-action="track-report"]')!.click();
    await vi.advanceTimersByTimeAsync(0);

    expect(readStep(w)).toBe('report-detail');
    expect(w.getIsOpen()).toBe(true);
    expect(onReporterCommentsRequest).toHaveBeenCalledWith(REPORT_ID);
    expect(q(w, '.mushi-summary-text')!.textContent).toBe('Save does nothing');
    expect(q(w, '.mushi-thread-summary .mushi-pill')!.textContent).toBe('Received');
    w.destroy();
  });

  // Item 10
  it('never shows the SDK-update notice to end users under the default mode', () => {
    const prod = { hostname: 'kensaur.us', protocol: 'https:' };
    expect(shouldShowSdkFreshness(undefined, false, prod)).toBe(false);
    expect(shouldShowSdkFreshness('auto', false, prod)).toBe(false);
    expect(shouldShowSdkFreshness('auto', true, prod)).toBe(true); // debug: true
    expect(shouldShowSdkFreshness('banner', false, prod)).toBe(true); // explicit opt-in
    expect(shouldShowSdkFreshness('console-only', true, { hostname: 'localhost', protocol: 'http:' })).toBe(false);
    expect(shouldShowSdkFreshness('off', true, { hostname: 'localhost', protocol: 'http:' })).toBe(false);
    for (const hostname of ['localhost', '127.0.0.1', '[::1]', 'app.localhost', 'mac.local']) {
      expect(shouldShowSdkFreshness('auto', false, { hostname, protocol: 'http:' })).toBe(true);
    }
    expect(shouldShowSdkFreshness('auto', false, { hostname: '', protocol: 'file:' })).toBe(true);
    expect(shouldShowSdkFreshness('auto', false, undefined)).toBe(false);
  });

  // Item 11
  it('a thread read that never settles becomes a retryable error, not an endless spinner', async () => {
    vi.useFakeTimers();
    const comments = vi.fn()
      .mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValueOnce([{ id: 'c1', author_kind: 'admin', author_name: 'Kenji', body: 'Fixed in 1.2', created_at: '' }]);
    const w = new MushiWidget({}, {
      ...noopCallbacks,
      onReporterReportsRequest: () => Promise.resolve([
        { id: REPORT_ID, status: 'fixing', summary: 'Save does nothing', created_at: new Date().toISOString() },
      ] as never),
      onReporterCommentsRequest: comments,
    });
    w.mount();
    w.open();
    q<HTMLButtonElement>(w, '[data-action="reports"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    q<HTMLButtonElement>(w, `[data-report-id="${REPORT_ID}"]`)!.click();
    // The card paints from the list row at once; only the timeline is a skeleton.
    expect(q(w, '.mushi-summary-text')!.textContent).toBe('Save does nothing');
    expect(q(w, '.mushi-skeleton')?.getAttribute('aria-label')).toBe('Loading updates…');

    await vi.advanceTimersByTimeAsync(15_000);
    expect(q(w, '.mushi-skeleton')).toBeNull();
    expect(q(w, '.mushi-thread [role="alert"]')!.textContent).toContain("Couldn't load updates");

    q<HTMLButtonElement>(w, '[data-action="retry-thread"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(comments).toHaveBeenCalledTimes(2);
    expect(q(w, '.mushi-thread')!.textContent).toContain('Fixed in 1.2');
    w.destroy();
  });

  it('a rejected thread read shows the error and retry instead of "No developer replies"', async () => {
    const w = new MushiWidget({}, {
      ...noopCallbacks,
      onReporterCommentsRequest: () => Promise.reject(new Error('HTTP 401')),
    });
    w.mount();
    w.open();
    await (w as unknown as { openThread(id: string): Promise<void> }).openThread(REPORT_ID);
    expect(q(w, '[data-action="retry-thread"]')).not.toBeNull();
    expect(q(w, '.mushi-thread')!.textContent).not.toContain('No developer replies');
    w.destroy();
  });

  it('keeps the reply composer in the sticky footer outside the scroll area', async () => {
    const w = new MushiWidget({}, { ...noopCallbacks, onReporterCommentsRequest: () => Promise.resolve([]) });
    w.mount();
    w.open();
    await (w as unknown as { openThread(id: string): Promise<void> }).openThread(REPORT_ID);
    const reply = q(w, '[data-action="reporter-reply"]')!;
    expect(reply.closest('.mushi-scroll')).toBeNull();
    expect(reply.closest('.mushi-footer .mushi-thread-composer')).not.toBeNull();
    expect(q<HTMLTextAreaElement>(w, 'textarea[data-role="reporter-reply"]')!.placeholder).toBe('Reply to the developer…');
    w.destroy();
  });

  it('replies are optimistic: the thread never blanks, a failure offers Retry', async () => {
    const existing = [{ id: 'c1', author_kind: 'admin', author_name: 'Kenji', body: 'Can you retry?', created_at: '2026-10-02T01:00:00Z' }];
    let finishReply: (() => void) | undefined;
    const onReporterReply = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finishReply = resolve; }))
      .mockImplementationOnce(() => Promise.reject(new Error('HTTP 500')))
      .mockImplementationOnce(() => Promise.resolve());
    const onReporterCommentsRequest = vi.fn().mockResolvedValue(existing);
    const w = new MushiWidget({}, {
      ...noopCallbacks,
      onReporterReportsRequest: () => Promise.resolve([
        { id: REPORT_ID, status: 'fixing', summary: 'Save does nothing', created_at: '2026-10-02T00:00:00Z' },
      ] as never),
      onReporterCommentsRequest,
      onReporterReply,
    });
    w.mount();
    w.open();
    await (w as unknown as { openThread(id: string): Promise<void> }).openThread(REPORT_ID);
    const reply = (text: string) => {
      const ta = q<HTMLTextAreaElement>(w, 'textarea[data-role="reporter-reply"]')!;
      ta.value = text;
      q<HTMLButtonElement>(w, '[data-action="reporter-reply"]')!.click();
    };

    reply('Tried again, still broken');
    // In flight: the conversation stays, the bubble says Sending…, the box is free again.
    expect(q(w, '.mushi-thread')!.textContent).toContain('Can you retry?');
    expect(q(w, '.mushi-bubble.mine')!.textContent).toContain('Tried again, still broken');
    expect(q(w, '.mushi-bubble.mine')!.textContent).toContain('Sending…');
    expect(q(w, '.mushi-skeleton')).toBeNull();
    expect(q<HTMLTextAreaElement>(w, 'textarea[data-role="reporter-reply"]')!.value).toBe('');
    finishReply!();
    await vi.waitFor(() => expect(q(w, '.mushi-bubble-state')).toBeNull());
    expect(onReporterReply).toHaveBeenCalledWith(REPORT_ID, 'Tried again, still broken');
    expect(readStep(w)).toBe('report-detail');

    reply('second try');
    await vi.waitFor(() => expect(q(w, '[data-action="retry-reply"]')).not.toBeNull());
    expect(q(w, '.mushi-thread')!.textContent).toContain('Can you retry?');
    expect(q(w, '.mushi-thread')!.textContent).toContain('second try');
    q<HTMLButtonElement>(w, '[data-action="retry-reply"]')!.click();
    await vi.waitFor(() => expect(q(w, '[data-action="retry-reply"]')).toBeNull());
    expect(onReporterReply).toHaveBeenLastCalledWith(REPORT_ID, 'second try');
    w.destroy();
  });

  it('confirming a fix stays on the thread instead of jumping to the list', async () => {
    const onReporterFeedback = vi.fn().mockResolvedValue(null);
    const w = new MushiWidget({}, {
      ...noopCallbacks,
      onReporterReportsRequest: () => Promise.resolve([
        { id: REPORT_ID, status: 'fixed', summary: 'Save does nothing', created_at: '' },
      ] as never),
      onReporterCommentsRequest: () => Promise.resolve([]),
      onReporterFeedback,
    });
    w.mount();
    w.open();
    await w.refreshReporterInboxQuiet();
    await (w as unknown as { openThread(id: string): Promise<void> }).openThread(REPORT_ID);
    expect(q(w, '.mushi-thread-summary .mushi-pill')!.textContent).toBe('Fix coming in the next update');
    q<HTMLButtonElement>(w, '[data-action="reporter-confirms"]')!.click();
    await vi.waitFor(() => expect(onReporterFeedback).toHaveBeenCalledWith(REPORT_ID, 'confirms'));
    await vi.waitFor(() => expect(q<HTMLButtonElement>(w, '[data-action="reporter-confirms"]')!.disabled).toBe(false));
    expect(readStep(w)).toBe('report-detail');
    w.destroy();
  });

  // Plan A2, §I.5: a report closed through another PR links to the change that fixed it.
  it('a fixed report links to the fix in a new tab, and an open one does not', async () => {
    const FIX = 'https://github.com/acme/app/pull/1392';
    const open = async (row: Record<string, unknown>) => {
      const w = new MushiWidget({}, {
        ...noopCallbacks,
        onReporterReportsRequest: () => Promise.resolve([{ id: REPORT_ID, summary: 'Save does nothing', created_at: '', ...row }] as never),
        onReporterCommentsRequest: () => Promise.resolve([]),
      });
      w.mount();
      w.open();
      await w.refreshReporterInboxQuiet();
      await (w as unknown as { openThread(id: string): Promise<void> }).openThread(REPORT_ID);
      return w;
    };

    const fixed = await open({ status: 'fixed', fix_rollout: 'live', fix_url: FIX });
    const link = q<HTMLAnchorElement>(fixed, '.mushi-thread-summary a.mushi-fix-link')!;
    expect(link.getAttribute('href')).toBe(FIX);
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener noreferrer');
    expect(link.textContent).toBe('See the fix ↗');
    // The arrow is decoration; the accessible name is the words.
    expect(link.querySelector('[aria-hidden="true"]')!.textContent).toBe(' ↗');
    // Never inside the list row's <button>.
    expect(link.closest('button')).toBeNull();
    fixed.destroy();

    for (const row of [
      { status: 'fixing', fix_url: FIX },
      { status: 'fixed', fix_url: null },
      { status: 'fixed', fix_url: 'javascript:alert(1)' },
    ]) {
      const w = await open(row);
      expect(q(w, '.mushi-thread-summary .mushi-pill')).not.toBeNull();
      expect(q(w, '.mushi-fix-link')).toBeNull();
      w.destroy();
    }
  });

  // Item 12: user-consented tab share fallback
  it('offers "Share this tab instead" after a failed capture when the host supports it', () => {
    const onScreenshotShareTabRequest = vi.fn();
    const w = new MushiWidget({}, { ...noopCallbacks, onScreenshotShareTabRequest });
    w.mount();
    w.open({ featureRequest: true });
    w.setScreenshotError(true, 'taint');
    q<HTMLButtonElement>(w, '[data-action="screenshot-share-tab"]')!.click();
    expect(onScreenshotShareTabRequest).toHaveBeenCalledTimes(1);
    w.destroy();

    const plain = new MushiWidget({}, noopCallbacks);
    plain.mount();
    plain.open({ featureRequest: true });
    plain.setScreenshotError(true, 'taint');
    expect(q(plain, '[data-action="screenshot-share-tab"]')).toBeNull();
    plain.destroy();
  });

  // Item 12 (re-render swallowing the first Submit click)
  it('defers a background patch while a pointer is down in the panel', async () => {
    vi.useFakeTimers();
    const onSubmit = vi.fn();
    const w = new MushiWidget({}, { ...noopCallbacks, onSubmit });
    w.mount();
    w.open({ featureRequest: true });
    typeDescription(w, LONG);

    const submitBtn = q<HTMLButtonElement>(w, '[data-action="submit"]')!;
    submitBtn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    // A runtime-config update that WOULD patch the footer (the Send label) lands mid-press:
    w.updateConfig({ locale: 'ja' });
    expect(submitBtn.isConnected).toBe(true);

    window.dispatchEvent(new Event('pointerup'));
    submitBtn.click();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    w.destroy();
  });

  // Seen on an Android phone (2026-12-30): holding Send selected its word and opened the Copy menu.
  // Here only our side: that a real phone then selects nothing is for a look on the phone.
  it.each([1_000, 2_500])('holding Send for %i ms and letting go sends once', async (held) => {
    vi.useFakeTimers();
    const onSubmit = vi.fn();
    const w = new MushiWidget({}, { ...noopCallbacks, onSubmit });
    w.mount();
    w.open();
    typeDescription(w, LONG);
    const send = q<HTMLButtonElement>(w, '[data-action="submit"]')!;
    send.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(held);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(send.isConnected).toBe(true);
    send.dispatchEvent(new Event('pointerup', { bubbles: true, composed: true }));
    send.click();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    w.destroy();
  });

  it('no button can be selected by holding it, but a report\'s title, its number, text and links can', async () => {
    const css = getWidgetStyles('light');
    const rule = css.match(/([^{}]+)\{([^{}]*[^-]user-select: none[^{}]*)\}/)!;
    const [selector, body] = [rule[1]!.replace(/\/\*.*?\*\//gs, '').trim(), rule[2]!];
    expect(body).toContain('-webkit-user-select: none');
    expect(body).toContain('-webkit-touch-callout: none');

    vi.useFakeTimers();
    const w = new MushiWidget({}, {
      ...noopCallbacks,
      onSubmit: () => Promise.resolve({ reportId: REPORT_ID, queuedOffline: false }),
      onReporterReportsRequest: async () => [{ id: REPORT_ID, status: 'new', title: 'Pay does nothing', created_at: '2026-12-30T00:00:00Z' }] as never,
    });
    const held = (sel: string) => q(w, sel)!.matches(selector);
    w.mount();
    w.open();
    const root = (w as unknown as { shadow: ShadowRoot }).shadow;
    const buttons = Array.from(root.querySelectorAll('.mushi-panel button'));
    expect(buttons.length).toBeGreaterThan(5);
    expect(buttons.filter((b) => !b.matches(selector))).toEqual([]);
    expect(held('textarea')).toBe(false);
    typeDescription(w, LONG);
    submit(w);
    await vi.advanceTimersByTimeAsync(600);
    expect(held('[data-action="done"]')).toBe(true);
    expect(held('.mushi-success-receipt-id')).toBe(false);
    q<HTMLButtonElement>(w, '[data-action="reports"]')!.click();
    await vi.advanceTimersByTimeAsync(600);
    expect(held('button[data-report-id]')).toBe(false);
    expect(Array.from(root.querySelectorAll('a, p, h2')).some((el) => el.matches(selector))).toBe(false);
    w.destroy();
  });

  it('omits "Track it" when there is no reporter inbox to open', async () => {
    vi.useFakeTimers();
    const w = new MushiWidget({}, {
      ...noopCallbacks,
      onSubmit: () => Promise.resolve({ reportId: REPORT_ID, queuedOffline: false }),
    });
    w.mount();
    w.open({ featureRequest: true });
    typeDescription(w, LONG);
    submit(w);
    await vi.advanceTimersByTimeAsync(500);

    expect(readStep(w)).toBe('success');
    expect(q(w, '[data-action="track-report"]')).toBeNull();
    w.destroy();
  });
});

// ── Plan 018 Phase 1: regions, Your reports, keyboard, toast, opt-ins ────────

describe('MushiWidget — reporter loop v2 (Phase 1)', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    // The Ask tests here save a transcript the next widget would resume.
    sessionStorage.clear();
    document.querySelectorAll('[data-mushi-test-suppress]').forEach((el) => el.remove());
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: undefined,
    });
  });

  const getShadow = (w: MushiWidget): ShadowRoot => (w as unknown as { shadow: ShadowRoot }).shadow;
  const q = <T extends Element = HTMLElement>(w: MushiWidget, sel: string): T | null =>
    getShadow(w).querySelector(sel) as T | null;
  const qa = (w: MushiWidget, sel: string) => Array.from(getShadow(w).querySelectorAll<HTMLElement>(sel));
  const readStep = (w: MushiWidget): string => (w as unknown as { step: string }).step;
  const key = (target: Element, k: string, init: KeyboardEventInit = {}) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...init }));
  const ROWS = [
    { id: 'r-old', status: 'classified', category: 'bug', severity: 'high', title: 'Old one', user_category: 'bug', page: '/settings', created_at: '2026-09-01T00:00:00Z' },
    { id: 'r-new', status: 'fixing', title: 'Newest', created_at: '2026-10-01T00:00:00Z' },
    { id: 'r-wait', status: 'classified', title: 'Needs me', awaiting_reporter: true, unread_count: 2, last_event_preview: 'Which browser?', created_at: '2026-08-01T00:00:00Z' },
    { id: 'r-spam', status: 'dismissed', closed_reason: 'spam', title: 'Hidden', created_at: '2026-10-02T00:00:00Z' },
  ];

  it('a background refresh patches only the header: the textarea, its text and focus survive', async () => {
    const w = new MushiWidget({}, { ...noopCallbacks, onReporterReportsRequest: () => Promise.resolve(ROWS as never) });
    w.mount();
    w.open();
    const ta = q<HTMLTextAreaElement>(w, 'textarea.mushi-textarea')!;
    ta.value = 'Still typing…';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.focus();
    const body = q(w, '[data-region="body"]')!.innerHTML;

    await w.refreshReporterInboxQuiet();

    expect(q(w, 'textarea.mushi-textarea')).toBe(ta);
    expect(ta.value).toBe('Still typing…');
    expect(getShadow(w).activeElement).toBe(ta);
    expect(q(w, '[data-region="body"]')!.innerHTML).toBe(body);
    expect(q(w, '[data-action="reports"] .mushi-badge')!.textContent).toBe('2 new');
    w.destroy();
  });

  it.each([
    ['a reply, which the server sends as a finished line', { last_event_preview: 'Developer replied: “Try $& again”' }, 'en', 'Developer replied: “Try $& again”'],
    ['the same reply in the language of the widget', { last_event_preview: 'Developer replied: “Try again”' }, 'ja', '開発者からの返信:「Try again」'],
    ['a question, which it sends bare', { last_event_preview: 'Which browser?', awaiting_reporter: true }, 'en', 'Developer replied: “Which browser?”'],
    ['news that nobody wrote', { last_event_preview: 'Fixed in v1.4' }, 'en', 'Fixed in v1.4'],
  ])('says once who wrote: %s', async (_what, over, locale, line) => {
    const row = { id: 'r1', status: 'classified', title: 'One', unread_count: 1, created_at: '2026-10-01T00:00:00Z', ...over };
    const w = new MushiWidget({ locale }, { ...noopCallbacks, onReporterReportsRequest: () => Promise.resolve([row] as never) });
    w.mount();
    w.open();
    q<HTMLButtonElement>(w, '[data-action="reports"]')!.click();
    await vi.waitFor(() => expect(q(w, '.mushi-row-news')?.textContent).toBe(line));
    w.destroy();
  });

  it('lists reports with end-user labels, unread first, never internal category or severity', async () => {
    const w = new MushiWidget({}, { ...noopCallbacks, onReporterReportsRequest: () => Promise.resolve(ROWS as never) });
    w.mount();
    w.open();
    q<HTMLButtonElement>(w, '[data-action="reports"]')!.click();
    await vi.waitFor(() => expect(qa(w, '.mushi-report-row').length).toBe(3));
    const rows = qa(w, '.mushi-report-row');
    // Unread first, then newest activity; spam stays hidden.
    expect(rows.map((r) => r.dataset.reportId)).toEqual(['r-wait', 'r-new', 'r-old']);
    expect(rows[0]!.textContent).toContain('Waiting on you');
    expect(rows[0]!.classList.contains('unread')).toBe(true);
    expect(rows[1]!.textContent).toContain('Fix in progress');
    expect(rows[2]!.textContent).toContain('Looking into it');
    expect(rows[2]!.textContent).toContain('Bug · /settings');
    const text = q(w, '.mushi-report-list')!.textContent!;
    expect(text).not.toMatch(/high|classified|fixing|dismissed/);
    w.destroy();
  });

  it('renders server text as text: titles, previews and comments never become markup', async () => {
    const evil = '<img src=x onerror="window.__pwned=1">"><b>x</b>';
    const w = new MushiWidget({}, {
      ...noopCallbacks,
      onReporterReportsRequest: () => Promise.resolve([{ id: 'r"x', status: 'classified', title: evil, page: evil, last_event_preview: evil, unread_count: 1, created_at: '2026-10-01T00:00:00Z' }] as never),
      onReporterCommentsRequest: () => Promise.resolve([{ id: 1, author_kind: 'admin', author_name: evil, body: evil, created_at: '2026-10-01T01:00:00Z' }]),
    });
    w.mount();
    w.open();
    q<HTMLButtonElement>(w, '[data-action="reports"]')!.click();
    await vi.waitFor(() => expect(qa(w, '.mushi-report-row').length).toBe(1));
    expect(q(w, '.mushi-report-list img, .mushi-report-list b')).toBeNull();
    expect(q(w, '.mushi-row-title')!.textContent).toBe(evil);
    qa(w, '.mushi-report-row')[0]!.click();
    await vi.waitFor(() => expect(q(w, '.mushi-bubble.dev')).not.toBeNull());
    expect(q(w, '[data-region] img:not(.mushi-header-host-icon):not(.mushi-card-thumb), [data-region] b')).toBeNull();
    expect(q(w, '.mushi-bubble.dev p')!.textContent).toBe(evil);
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    w.destroy();
  });

  it('shows the empty state, and a failed list load offers Retry', async () => {
    const list = vi.fn().mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('HTTP 503')).mockResolvedValueOnce([]);
    const w = new MushiWidget({}, { ...noopCallbacks, onReporterReportsRequest: list });
    w.mount();
    w.openReporter();
    await vi.waitFor(() => expect(q(w, '.mushi-empty')?.textContent).toBe('Nothing yet — your reports will show up here with updates.'));
    q<HTMLButtonElement>(w, '[data-action="back"]')!.click();
    q<HTMLButtonElement>(w, '[data-action="reports"]')!.click();
    await vi.waitFor(() => expect(q(w, '[data-action="retry-list"]')).not.toBeNull());
    q<HTMLButtonElement>(w, '[data-action="retry-list"]')!.click();
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(3));
    w.destroy();
  });

  it('says to sign in, not "nothing yet", while the last person on this device has not signed in again', async () => {
    let confirmed = false;
    const w = new MushiWidget({}, {
      ...noopCallbacks,
      onReporterReportsRequest: () => Promise.resolve([]),
      isReporterConfirmed: () => confirmed,
    });
    w.mount();
    w.openReporter();
    await vi.waitFor(() => expect(q(w, '[data-mushi-sign-in]')?.textContent).toBe('Sign in to see your reports.'));
    confirmed = true;
    q<HTMLButtonElement>(w, '[data-action="back"]')!.click();
    q<HTMLButtonElement>(w, '[data-action="reports"]')!.click();
    await vi.waitFor(() => expect(q(w, '.mushi-empty')?.textContent).toBe('Nothing yet — your reports will show up here with updates.'));
    expect(q(w, '[data-mushi-sign-in]')).toBeNull();
    w.destroy();
  });

  it('opening a thread marks it read and the badge goes down', async () => {
    const onReporterMarkRead = vi.fn().mockResolvedValue(0);
    const w = new MushiWidget({}, {
      ...noopCallbacks,
      onReporterReportsRequest: () => Promise.resolve(structuredClone(ROWS) as never),
      onReporterCommentsRequest: () => Promise.resolve([]),
      onReporterMarkRead,
    });
    w.mount();
    w.open();
    q<HTMLButtonElement>(w, '[data-action="reports"]')!.click();
    await vi.waitFor(() => expect(q(w, '[data-report-id="r-wait"]')).not.toBeNull());
    q<HTMLButtonElement>(w, '[data-report-id="r-wait"]')!.click();
    expect(onReporterMarkRead).toHaveBeenCalledWith('r-wait');
    key(q(w, '[data-report-id]') ?? q(w, '.mushi-panel')!, 'Escape');
    expect(readStep(w)).toBe('reports');
    expect(q(w, '[data-report-id="r-wait"]')!.classList.contains('unread')).toBe(false);
    // Opening an already-read thread doesn't call the server again.
    q<HTMLButtonElement>(w, '[data-report-id="r-new"]')!.click();
    expect(onReporterMarkRead).toHaveBeenCalledTimes(1);
    w.destroy();
  });

  it('renders a server timeline from templates, never stored notification text', async () => {
    const w = new MushiWidget({}, {
      ...noopCallbacks,
      onReporterReportsRequest: () => Promise.resolve([{ id: 'r1', status: 'resolved', fixed_in_version: '1.4.0', title: 'Crash on save', created_at: '2026-09-30T00:00:00Z' }] as never),
      onReporterReportRequest: () => Promise.resolve({
        timeline: [
          { kind: 'received', at: '2026-09-30T00:00:00Z' },
          { kind: 'reviewing', at: '2026-09-30T01:00:00Z', text: 'classified as bug/high' },
          { kind: 'comment', at: '2026-09-30T02:00:00Z', text: 'Thanks, found it.', custom: true },
          { kind: 'released', at: '2026-10-01T00:00:00Z', version: '1.4.0' },
        ],
      }),
    });
    w.mount();
    w.open();
    q<HTMLButtonElement>(w, '[data-action="reports"]')!.click();
    await vi.waitFor(() => expect(q(w, '[data-report-id="r1"]')).not.toBeNull());
    q<HTMLButtonElement>(w, '[data-report-id="r1"]')!.click();
    await vi.waitFor(() => expect(q(w, '.mushi-timeline')).not.toBeNull());
    const thread = q(w, '.mushi-thread')!.textContent!;
    expect(thread).toContain('The developer is looking into it');
    expect(thread).not.toContain('bug/high');
    expect(thread).toContain('Thanks, found it.');
    expect(thread).toContain('Shipped in v1.4.0 — update to get it');
    expect(q(w, '.mushi-thread-summary .mushi-pill')!.textContent).toBe('Fix in v1.4.0');
    expect(q(w, '[data-action="reporter-confirms"]')!.textContent).toBe('Yes');
    expect(q(w, '[data-action="reporter-not-fixed"]')!.textContent).toBe('Not yet');
    w.destroy();
  });

  it('Escape closes and returns focus to the trigger; Ctrl+Enter sends', () => {
    const onSubmit = vi.fn();
    const w = new MushiWidget({}, { ...noopCallbacks, onSubmit });
    w.mount();
    const trigger = q<HTMLButtonElement>(w, '.mushi-trigger')!;
    trigger.focus();
    trigger.click();
    // Intent first (owner's console audit, 2026-12-16): focus lands on ① "What were you trying to do?".
    expect(getShadow(w).activeElement).toBe(q(w, '[data-role="trying"]'));
    const ta = q<HTMLTextAreaElement>(w, 'textarea.mushi-textarea')!;
    ta.value = 'Checkout button is greyed out';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    key(ta, 'Enter', { ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    w.destroy();

    const w2 = new MushiWidget({}, noopCallbacks);
    w2.mount();
    const t2 = q<HTMLButtonElement>(w2, '.mushi-trigger')!;
    t2.focus();
    t2.click();
    key(q(w2, 'textarea.mushi-textarea')!, 'Escape');
    expect(w2.getIsOpen()).toBe(false);
    expect(getShadow(w2).activeElement).toBe(q(w2, '.mushi-trigger'));
    w2.destroy();
  });

  // A real keystroke is composed: it leaves the shadow root retargeted to the host <div>, so a
  // host app's "is the user typing in a field?" check fails and its shortcuts fire. Seen live
  // (2026-12-06): typing "500" in the report box sent the host to its section 5 and lost the "5".
  it('keys typed in the panel never reach the host page, and Escape / Ctrl+Enter still work', () => {
    const seen: string[] = [];
    const hostShortcut = (e: KeyboardEvent) => seen.push(`${e.type}:${e.key}`);
    for (const t of ['keydown', 'keypress', 'keyup'] as const) document.addEventListener(t, hostShortcut);
    const type = (target: Element, k: string, init: KeyboardEventInit = {}) => {
      for (const t of ['keydown', 'keypress', 'keyup'] as const) {
        target.dispatchEvent(new KeyboardEvent(t, { key: k, bubbles: true, composed: true, cancelable: true, ...init }));
      }
    };
    try {
      const onSubmit = vi.fn();
      const w = new MushiWidget({}, { ...noopCallbacks, onSubmit });
      w.mount();
      w.open();
      const ta = q<HTMLTextAreaElement>(w, 'textarea.mushi-textarea')!;
      for (const k of ['5', '0', '0', '?', 'j', ' ']) type(ta, k);
      for (const k of ['5', 'j']) type(q(w, '[data-role="trying"]')!, k);
      type(q(w, '[data-action="feeling"]')!, '1');
      expect(seen).toEqual([]);
      // The widget's own keys still work, and stay inside too.
      ta.value = 'Checkout button is greyed out';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      type(ta, 'Enter', { ctrlKey: true });
      expect(onSubmit).toHaveBeenCalledTimes(1);
      w.destroy();

      const w2 = new MushiWidget({}, noopCallbacks);
      w2.mount();
      w2.open();
      type(q(w2, 'textarea.mushi-textarea')!, 'Escape');
      expect(w2.getIsOpen()).toBe(false);
      expect(seen).toEqual([]);
      // Keys typed in the page itself are untouched.
      type(document.body, '5');
      expect(seen).toEqual(['keydown:5', 'keypress:5', 'keyup:5']);
      w2.destroy();
    } finally {
      for (const t of ['keydown', 'keypress', 'keyup'] as const) document.removeEventListener(t, hostShortcut);
    }
  });

  it('host type tiles are a roving radiogroup: one Tab stop, arrows move the selection', () => {
    const w = new MushiWidget({ categories: [{ id: 'billing', label: 'Billing' }, { id: 'login', label: 'Login' }] }, noopCallbacks);
    w.mount();
    w.open();
    const chips = qa(w, '[role="radio"][data-category]');
    expect(chips.map((c) => c.dataset.category)).toEqual(['billing', 'login']);
    expect(chips.filter((c) => c.tabIndex === 0).length).toBe(1);
    chips[0]!.focus();
    key(chips[0]!, 'ArrowRight');
    expect(q(w, '[data-category="login"]')!.getAttribute('aria-checked')).toBe('true');
    expect(getShadow(w).activeElement).toBe(q(w, '[data-category="login"]'));
    // A second tap on the picked chip clears it: the type is optional.
    q<HTMLButtonElement>(w, '[data-category="login"]')!.click();
    expect(q(w, '[data-category="login"]')!.getAttribute('aria-checked')).toBe('false');
    w.destroy();
  });

  it('Tab stays inside the open dialog', () => {
    const w = new MushiWidget({}, noopCallbacks);
    w.mount();
    w.open();
    const items = qa(w, '.mushi-panel button:not([disabled]), .mushi-panel textarea');
    const last = items[items.length - 1]!;
    last.focus();
    key(last, 'Tab');
    expect(getShadow(w).activeElement).toBe(items[0]);
    key(items[0]!, 'Tab', { shiftKey: true });
    expect(getShadow(w).activeElement).toBe(last);
    w.destroy();
  });

  it('the overflow menu appears only for enabled destinations', () => {
    const bare = new MushiWidget({}, noopCallbacks);
    bare.mount();
    bare.open();
    expect(q(bare, '[data-action="toggle-more-nav"]')).toBeNull();
    bare.destroy();

    const w = new MushiWidget({}, { ...noopCallbacks, assistantEnabled: true, onFeatureBoardRequest: () => Promise.resolve([]) });
    w.mount();
    w.open();
    q<HTMLButtonElement>(w, '[data-action="toggle-more-nav"]')!.click();
    expect(qa(w, '[role="menuitem"]').map((m) => m.dataset.action)).toEqual(['assistant', 'roadmap']);
    key(q(w, '[role="menuitem"]')!, 'Escape');
    expect(q(w, '[role="menu"]')).toBeNull();
    expect(w.getIsOpen()).toBe(true);
    w.destroy();
  });

  it('the assistant says it is an AI, even when the host sets its own greeting (EU AI Act Art. 50(1))', () => {
    const w = new MushiWidget({}, { ...noopCallbacks, assistantEnabled: true, assistantGreeting: 'Hi! Ask me anything.' });
    w.mount();
    w.open();
    q<HTMLButtonElement>(w, '[data-action="toggle-more-nav"]')!.click();
    q<HTMLButtonElement>(w, '[role="menuitem"][data-action="assistant"]')!.click();
    expect(q(w, '[data-ai-interaction-notice]')!.textContent).toBe("You're chatting with an AI, not a person. Answers can be wrong.");
    expect(q(w, '.mushi-assistant-greeting')!.textContent).toBe('Hi! Ask me anything.');
    w.destroy();
  });

  it('marks titles an AI wrote, and says so once under the list (EU AI Act Art. 50(2))', async () => {
    const rows = [
      { id: 'r-ai', status: 'classified', title: 'Checkout button does nothing', title_ai_generated: true, created_at: '2026-10-01T00:00:00Z' },
      { id: 'r-own', status: 'classified', title: 'my words', title_ai_generated: false, created_at: '2026-09-01T00:00:00Z' },
    ];
    const w = new MushiWidget({}, { ...noopCallbacks, onReporterReportsRequest: () => Promise.resolve(rows as never) });
    w.mount();
    w.open();
    q<HTMLButtonElement>(w, '[data-action="reports"]')!.click();
    await vi.waitFor(() => expect(qa(w, '.mushi-report-row').length).toBe(2));
    expect(qa(w, '.mushi-row-title').map((t) => t.dataset.aiGenerated ?? null)).toEqual(['true', null]);
    expect(qa(w, '.mushi-report-list > p[data-ai-generated]').map((p) => p.textContent)).toEqual(['Titles are written by AI.']);
    w.destroy();

    const own = new MushiWidget({}, { ...noopCallbacks, onReporterReportsRequest: () => Promise.resolve([rows[1]] as never) });
    own.mount();
    own.open();
    q<HTMLButtonElement>(own, '[data-action="reports"]')!.click();
    await vi.waitFor(() => expect(qa(own, '.mushi-report-row').length).toBe(1));
    expect(q(own, '[data-ai-generated]')).toBeNull();
    own.destroy();
  });

  it("the assistant says it isn't set up when the app has no AI key, and still offers a report", async () => {
    const onAssistantAsk = vi.fn().mockRejectedValue(Object.assign(new Error('needs key'), { code: 'ASSISTANT_NEEDS_KEY' }));
    const w = new MushiWidget({}, { ...noopCallbacks, assistantEnabled: true, onAssistantAsk });
    w.mount();
    w.open();
    q<HTMLButtonElement>(w, '[data-action="toggle-more-nav"]')!.click();
    q<HTMLButtonElement>(w, '[role="menuitem"][data-action="assistant"]')!.click();
    await w.sendAssistantMessage('How do I export?');
    const text = getShadow(w).textContent ?? '';
    expect(text).toContain("The assistant isn't set up yet.");
    expect(text).not.toContain('check your connection');
    expect(text).toContain('File a report instead');

    onAssistantAsk.mockRejectedValue(new Error('network'));
    await w.sendAssistantMessage('Again?');
    expect(getShadow(w).textContent).toContain('Could not reach the assistant');
    w.destroy();
  });

  it('a question above 2,000 characters is not sent: the tab says so and keeps the text', async () => {
    const onAssistantAsk = vi.fn().mockResolvedValue({ kind: 'answer', text: 'Use Export.' });
    const w = new MushiWidget({}, { ...noopCallbacks, assistantEnabled: true, onAssistantAsk });
    w.mount();
    w.openAssistantTab();
    await vi.waitFor(() => expect(q(w, '.mushi-assistant-input')).not.toBeNull());
    const box = () => q<HTMLTextAreaElement>(w, '.mushi-assistant-input')!;
    const send = () => box().closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    const long = 'a'.repeat(2_001);
    box().value = long;
    send();
    expect(onAssistantAsk).not.toHaveBeenCalled();
    expect(q(w, '[role="alert"]')!.textContent).toContain('Too long: 2001 of 2,000 characters. Shorten it and send it again.');
    expect(box().value).toBe(long);
    expect(qa(w, '.mushi-assistant-msg')).toHaveLength(0);

    box().value = long.slice(1);
    send();
    await vi.waitFor(() => expect(getShadow(w).textContent).toContain('Use Export.'));
    expect(onAssistantAsk).toHaveBeenCalledWith(long.slice(1), null);
    expect(q(w, '[role="alert"]')).toBeNull();
    expect(box().value).toBe('');
    w.destroy();
  });

  it('a toast near the launcher opens the thread, and is suppressed with the launcher', async () => {
    const onReporterCommentsRequest = vi.fn().mockResolvedValue([]);
    const w = new MushiWidget({}, {
      ...noopCallbacks,
      onReporterReportsRequest: () => Promise.resolve(ROWS as never),
      onReporterCommentsRequest,
    });
    w.mount();
    expect(w.showUpdateToast({ text: 'The developer replied to your report', reportId: 'r-wait' })).toBe(true);
    const toast = q(w, '.mushi-toast')!;
    expect(toast.getAttribute('role')).toBe('status');
    expect(toast.textContent).toContain('The developer replied to your report');
    (toast.querySelector('.mushi-btn') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(onReporterCommentsRequest).toHaveBeenCalledWith('r-wait'));
    expect(q(w, '.mushi-toast')).toBeNull();
    w.destroy();

    const el = document.createElement('div');
    el.setAttribute('data-mushi-test-suppress', '');
    document.body.appendChild(el);
    const hidden = new MushiWidget({ hideOnSelector: '[data-mushi-test-suppress]' }, noopCallbacks);
    hidden.mount();
    expect(hidden.showUpdateToast({ text: 'x' })).toBe(false);
    expect(q(hidden, '.mushi-toast')).toBeNull();
    hidden.destroy();
  });

  it('no toast where smartHide hides the launcher', () => {
    (window.matchMedia as unknown as ReturnType<typeof vi.fn>).mockReturnValue({ matches: true });
    const w = new MushiWidget({ smartHide: { onMobile: 'hide' } }, noopCallbacks);
    w.mount();
    expect(w.showUpdateToast({ text: 'The developer replied to your report' })).toBe(false);
    expect(q(w, '.mushi-toast')).toBeNull();
    w.destroy();
  });

  it('opt-ins appear only for configured channels and are never pre-ticked', async () => {
    vi.useFakeTimers();
    const onReporterEmailOptIn = vi.fn().mockResolvedValue(undefined);
    const w = new MushiWidget({}, {
      ...noopCallbacks,
      onSubmit: () => Promise.resolve({ reportId: 'abc', queuedOffline: false }),
      onReporterEmailOptIn,
      onReporterPushSubscribe: () => Promise.resolve(),
    });
    w.mount();
    w.open();
    const ta = q<HTMLTextAreaElement>(w, 'textarea.mushi-textarea')!;
    ta.value = 'The export button does nothing';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    q<HTMLButtonElement>(w, '[data-action="submit"]')!.click();
    await vi.advanceTimersByTimeAsync(500);
    expect(q(w, '[data-action="email-optin"]')).toBeNull();
    expect(q(w, '[data-action="notify-me"]')).toBeNull();

    w.setReporterChannels({ email: true, push: true, emailPrefill: 'ana@example.com' });
    const box = q<HTMLInputElement>(w, '[data-action="email-optin"]')!;
    expect(box.checked).toBe(false);
    box.click();
    expect(q<HTMLInputElement>(w, '[data-role="optin-email"]')!.value).toBe('ana@example.com');
    q<HTMLButtonElement>(w, '[data-action="save-email"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(onReporterEmailOptIn).toHaveBeenCalledWith('ana@example.com');
    expect(q(w, '.mushi-optins')!.textContent).toContain('Check your inbox and tap the link to confirm.');
    w.destroy();
  });
});

// ── avoidSelectors — only the anchored half of the viewport counts ─────────────

describe('MushiWidget avoidSelectors', () => {
  const H = 800;
  let restoreHeight: number;

  beforeEach(() => {
    restoreHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: H });
  });

  afterEach(() => {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: restoreHeight });
    document.querySelectorAll('[data-mushi-test-avoid]').forEach((el) => el.remove());
  });

  /** Adds an element whose measured rect spans `top`..`bottom`. */
  function injectAvoided(name: string, top: number, bottom: number): void {
    const el = document.createElement('div');
    el.setAttribute('data-mushi-test-avoid', name);
    el.getBoundingClientRect = () =>
      ({ top, bottom, left: 0, right: 400, width: 400, height: bottom - top, x: 0, y: top }) as DOMRect;
    document.body.appendChild(el);
  }

  function insetsFor(config: ConstructorParameters<typeof MushiWidget>[0]): { top: string; bottom: string } {
    const w = new MushiWidget(config, noopCallbacks);
    const el = document.createElement('div');
    (w as unknown as { applyInsetVars(el: HTMLElement): void }).applyInsetVars(el);
    return {
      top: el.style.getPropertyValue('--mushi-top'),
      bottom: el.style.getPropertyValue('--mushi-bottom'),
    };
  }

  it('a top header does not push the default bottom-anchored widget off-screen', () => {
    injectAvoided('header', 0, 56);
    const { bottom } = insetsFor({ avoidSelectors: ['[data-mushi-test-avoid="header"]'] });
    // Same as no avoidance at all (it used to be innerHeight + 8px).
    expect(bottom).toBe(insetsFor({}).bottom);
  });

  it('a bottom tab bar lifts the bottom-anchored widget above it', () => {
    injectAvoided('header', 0, 56);
    injectAvoided('tabs', H - 64, H);
    const { bottom } = insetsFor({
      avoidSelectors: ['[data-mushi-test-avoid="header"]', '[data-mushi-test-avoid="tabs"]'],
    });
    expect(bottom).toBe(`${64 + 8}px`);
  });

  it('a top-anchored widget clears the header and ignores the bottom tab bar', () => {
    injectAvoided('header', 0, 56);
    injectAvoided('tabs', H - 64, H);
    const { top } = insetsFor({
      position: 'top-right',
      avoidSelectors: ['[data-mushi-test-avoid="header"]', '[data-mushi-test-avoid="tabs"]'],
    });
    expect(top).toBe(`${56 + 8}px`);
  });
});

// ── ADR 0070: colour-coded type tiles first, inline validation ──────────────

describe('MushiWidget — intent-first report screen and inline validation (ADR 0070, amended)', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(window, 'matchMedia', { writable: true, configurable: true, value: undefined });
  });

  const getShadow = (w: MushiWidget): ShadowRoot => (w as unknown as { shadow: ShadowRoot }).shadow;
  const q = <T extends Element = HTMLElement>(w: MushiWidget, sel: string): T | null =>
    getShadow(w).querySelector(sel) as T | null;
  const qa = (w: MushiWidget, sel: string) => Array.from(getShadow(w).querySelectorAll<HTMLElement>(sel));
  const panel = (w: MushiWidget) => q<HTMLElement>(w, '.mushi-panel')!;
  const type = (w: MushiWidget, text: string) => {
    const ta = q<HTMLTextAreaElement>(w, 'textarea.mushi-textarea')!;
    ta.value = text;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const typeTrying = (w: MushiWidget, text: string) => {
    const input = q<HTMLInputElement>(w, '[data-role="trying"]')!;
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const open = (config = {}, callbacks: Partial<WidgetCallbacks> = {}) => {
    const w = new MushiWidget(config, { ...noopCallbacks, ...callbacks });
    w.mount();
    w.open();
    return w;
  };
  const send = (w: MushiWidget) => q<HTMLButtonElement>(w, '[data-action="submit"]')!.click();

  it('asks ① what you were trying to do, ② what happened, ③ anything else, in that order', () => {
    const w = open();
    const lead = q(w, '[data-region="lead"]')!;
    const kids = Array.from(lead.children);
    expect(kids[0]!.matches('input[data-role="trying"]')).toBe(true);
    expect((kids[0] as HTMLInputElement).placeholder).toBe('What were you trying to do? (optional)');
    expect(kids[1]!.matches('[data-role="feeling-step"]')).toBe(true);
    expect(lead.lastElementChild?.tagName).toBe('TEXTAREA');
    expect(q<HTMLTextAreaElement>(w, 'textarea')!.placeholder).toBe('Anything else? What you saw, and what you expected (optional)');
    // Mushi Mushi works the type out: the built-in type tiles are gone.
    expect(qa(w, '.mushi-tile')).toHaveLength(0);
    w.destroy();
  });

  it('asks "What happened?" exactly once on the report screen', () => {
    for (const config of [{}, { categories: [{ id: 'billing', label: 'Billing' }] }]) {
      const w = open(config);
      const html = panel(w).outerHTML;
      expect(html.match(/What happened\?/g) ?? [], JSON.stringify(config)).toHaveLength(1);
      w.destroy();
    }
    const preset = new MushiWidget({}, noopCallbacks);
    preset.mount();
    preset.open({ category: 'bug' });
    expect(panel(preset).outerHTML.match(/What happened\?/g) ?? []).toHaveLength(1);
    preset.destroy();
  });

  it('sends with only ① filled in: the words become the description and the intent', () => {
    const onSubmit = vi.fn();
    const w = open({}, { onSubmit });
    typeTrying(w, 'Pay for my order');
    expect(q<HTMLElement>(w, '[data-action="submit"]')!.dataset.ready).toBe('true');
    send(w);
    expect(onSubmit.mock.calls[0][0]).toEqual({ category: 'other', description: 'Pay for my order', intent: 'Pay for my order' });
    w.destroy();
  });

  it('sends with only a pointed-at element: the description names it, never empty', () => {
    const onSubmit = vi.fn();
    const w = open({}, { onSubmit });
    w.setElementSelected(true);
    expect(q<HTMLElement>(w, '[data-action="submit"]')!.dataset.ready).toBe('true');
    send(w);
    expect(onSubmit.mock.calls[0][0]).toEqual({ category: 'other', description: 'Element selected' });
    w.destroy();
  });

  it('sends with only a "What happened?" answer, and Mushi Mushi derives the type from it', () => {
    const onSubmit = vi.fn();
    const w = open({}, { onSubmit });
    q<HTMLButtonElement>(w, '[data-action="feeling"][data-value="stuck_after_error"]')!.click();
    expect(q<HTMLElement>(w, '[data-action="submit"]')!.dataset.ready).toBe('true');
    send(w);
    expect(onSubmit.mock.calls[0][0]).toEqual({ category: 'bug', description: 'Stuck after an error', feeling: 'stuck_after_error' });
    w.destroy();

    const lost = vi.fn();
    const w2 = open({}, { onSubmit: lost });
    q<HTMLButtonElement>(w2, '[data-action="feeling"][data-value="dont_know_what_to_do"]')!.click();
    send(w2);
    expect(lost.mock.calls[0][0]).toEqual(expect.objectContaining({ category: 'confusing', feeling: 'dont_know_what_to_do' }));
    w2.destroy();
  });

  it('with no free text, ① and ② together make the description', () => {
    const onSubmit = vi.fn();
    const w = open({}, { onSubmit });
    typeTrying(w, 'Pay for my order');
    q<HTMLButtonElement>(w, '[data-action="feeling"][data-value="nothing_happened"]')!.click();
    send(w);
    expect(onSubmit.mock.calls[0][0]).toEqual({
      category: 'bug',
      description: 'Pay for my order · Nothing happens or it takes forever',
      intent: 'Pay for my order',
      feeling: 'nothing_happened',
    });
    w.destroy();
  });

  describe('text typed into ①, then "It\'s an idea"', () => {
    const TYPED = 'Pay for my order';
    const words = (w: MushiWidget) => q<HTMLTextAreaElement>(w, 'textarea.mushi-textarea')!.value;
    const trying = (w: MushiWidget) => q<HTMLInputElement>(w, '[data-role="trying"]')?.value;
    const flip = (w: MushiWidget) => q<HTMLButtonElement>(w, '[data-category="idea"]')!.click();

    it('moves into the empty idea box and is sent', () => {
      const onSubmit = vi.fn();
      const w = open({}, { onSubmit });
      typeTrying(w, TYPED);
      flip(w);
      expect(trying(w)).toBeUndefined();
      expect(words(w)).toBe(TYPED);
      expect(q<HTMLElement>(w, '[data-action="submit"]')!.dataset.ready).toBe('true');
      send(w);
      expect(onSubmit.mock.calls[0][0]).toEqual({ category: 'other', userCategory: 'feature', description: TYPED, intent: 'Feature request' });
      w.destroy();
    });

    it('goes in front, on its own line, when the idea box has text', () => {
      const onSubmit = vi.fn();
      const w = open({}, { onSubmit });
      typeTrying(w, TYPED);
      type(w, 'Let me split it');
      flip(w);
      expect(words(w)).toBe(`${TYPED}\nLet me split it`);
      send(w);
      expect(onSubmit.mock.calls[0][0].description).toBe(`${TYPED}\nLet me split it`);
      w.destroy();
    });

    it.each(['', 'Let me split it'])('there and back twice: both boxes as they were (idea box: "%s")', (text) => {
      const onSubmit = vi.fn();
      const w = open({}, { onSubmit });
      typeTrying(w, TYPED);
      type(w, text);
      for (let i = 0; i < 2; i++) {
        flip(w);
        expect(words(w)).toBe(text ? `${TYPED}\n${text}` : TYPED);
        flip(w);
        expect([trying(w), words(w)]).toEqual([TYPED, text]);
      }
      send(w);
      expect(onSubmit.mock.calls[0][0]).toEqual(expect.objectContaining({ description: text || TYPED, intent: TYPED }));
      w.destroy();
    });

    it('text added to the idea stays in the words on the way back', () => {
      const w = open();
      typeTrying(w, TYPED);
      flip(w);
      type(w, `${TYPED}\nwith one tap`);
      flip(w);
      expect([trying(w), words(w)]).toEqual([TYPED, 'with one tap']);
      w.destroy();
    });

    it.each([`${TYPED} with one tap`, 'Something else', ''])('changed there to "%s": it stays so, and never comes back twice', (changed) => {
      const w = open();
      typeTrying(w, TYPED);
      flip(w);
      type(w, changed);
      flip(w);
      expect([trying(w), words(w)]).toEqual(['', changed]);
      flip(w);
      expect(words(w)).toBe(changed);
      w.destroy();
    });

    it("from and to a host's own type: the same", () => {
      const w = open({ categories: [{ id: 'billing', label: 'Billing', baseCategory: 'bug' }] });
      const billing = () => q<HTMLButtonElement>(w, '[data-category="billing"]')!.click();
      billing();
      typeTrying(w, TYPED);
      flip(w);
      expect(words(w)).toBe(TYPED);
      billing();
      expect([trying(w), words(w)]).toEqual([TYPED, '']);
      w.destroy();
    });

    it('a second tap goes back, and an idea with no words can not be sent', () => {
      const w = open();
      flip(w);
      expect(q<HTMLElement>(w, '[data-action="submit"]')!.dataset.ready).toBe('false');
      flip(w);
      expect(q(w, '[data-category="idea"]')!.getAttribute('aria-pressed')).toBe('false');
      expect(trying(w)).toBe('');
      w.destroy();
    });

    it('open({ featureRequest: true }) on the open form changes nothing in it', () => {
      const w = open();
      typeTrying(w, TYPED);
      w.open({ featureRequest: true });
      expect([trying(w), words(w)]).toEqual([TYPED, '']);
      w.destroy();
    });
  });

  it('featureRequestCard: false removes the idea link', () => {
    const w = open({ featureRequestCard: false });
    expect(q(w, '[data-category="idea"]')).toBeNull();
    w.destroy();
  });

  it('a tap on a host type picks it: its quick picks show, and focus moves to the words', () => {
    const w = open({ categories: [{ id: 'billing', label: 'Billing', baseCategory: 'bug', intents: ['Card declined', 'Wrong invoice'] }] });
    expect(panel(w).dataset.cat).toBeUndefined();
    q<HTMLButtonElement>(w, '[data-category="billing"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(q(w, '[data-category="billing"]')!.getAttribute('aria-checked')).toBe('true');
    expect(q(w, '[data-intent="Card declined"]')).not.toBeNull();
    // The host type has its own picks, so "What happened?" steps aside.
    expect(q(w, '[data-role="feeling-step"]')).toBeNull();
    expect(q<HTMLTextAreaElement>(w, 'textarea')!.placeholder).toBe('Anything else? What you saw, and what you expected (optional)');
    expect(getShadow(w).activeElement).toBe(q(w, 'textarea'));
    w.destroy();
  });

  it('the idea link prompts with the host featureRequestDescription when set', () => {
    const w = open({ featureRequestDescription: 'Share an idea for the app' });
    q<HTMLButtonElement>(w, '[data-category="idea"]')!.click();
    expect(q<HTMLTextAreaElement>(w, 'textarea')!.placeholder).toBe('Share an idea for the app');
    w.destroy();
  });

  it('words alone send category other and offer no intent chips', async () => {
    const onSubmit = vi.fn();
    const w = open({}, { onSubmit });
    expect(q(w, '[data-category="other"]')).toBeNull();
    expect(q(w, '.mushi-intents')).toBeNull();
    type(w, 'Something else entirely');
    q<HTMLButtonElement>(w, '[data-action="submit"]')!.click();
    await Promise.resolve();
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ category: 'other', description: 'Something else entirely' }));
    w.destroy();
  });

  it('Send with nothing said is refused inline: the meter turns red and focus goes to ①', () => {
    vi.useFakeTimers();
    const onSubmit = vi.fn();
    const w = open({}, { onSubmit });
    const sendBtn = q<HTMLButtonElement>(w, '[data-action="submit"]')!;
    expect(sendBtn.getAttribute('aria-disabled')).toBe('false');
    sendBtn.click();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(q(w, '#mushi-hint')!.classList.contains('nudge')).toBe(true);
    expect(q(w, '#mushi-hint')!.textContent).toBe('Say what you were doing, or pick what happened');
    expect(panel(w).classList.contains('mushi-nudge')).toBe(true);
    expect(getShadow(w).activeElement).toBe(q(w, '[data-role="trying"]'));
    vi.advanceTimersByTime(50);
    expect(q(w, '[role="status"][aria-live="polite"]')!.textContent).toBe('Say what you were doing, or pick what happened');
    // Saying anything clears the error and says so once.
    typeTrying(w, 'Pay');
    expect(q(w, '#mushi-hint')!.classList.contains('nudge')).toBe(false);
    expect(panel(w).classList.contains('mushi-nudge')).toBe(false);
    vi.advanceTimersByTime(50);
    expect(q(w, '[role="status"][aria-live="polite"]')!.textContent).toBe('Ready to send');
    w.destroy();
  });

  it('typing re-renders only the meter: the textarea node survives (IME-safe)', () => {
    const w = open({ locale: 'ja' });
    const ta = q<HTMLTextAreaElement>(w, 'textarea')!;
    const lead = q(w, '[data-region="lead"]')!.innerHTML;
    for (const text of ['保', '保存', '保存でき', '保存できない']) {
      type(w, text);
      expect(q(w, 'textarea')).toBe(ta);
    }
    expect(q(w, '[data-region="lead"]')!.innerHTML).toBe(lead);
    expect(q(w, '#mushi-hint')!.textContent).toContain('Enter で送信');
    w.destroy();
  });

  it('the beta notice is a header chip that opens and closes (Escape) a disclosure', () => {
    const w = open({ betaMode: { enabled: true, appName: 'Acme', contactEmail: 'dev@acme.test' } });
    const chip = () => q<HTMLButtonElement>(w, '.mushi-header [data-action="toggle-beta"]')!;
    expect(chip().getAttribute('aria-expanded')).toBe('false');
    expect(q(w, '[data-region="body"] .mushi-beta-strip')).toBeNull();
    chip().click();
    expect(q(w, '#mushi-beta-pop a')!.getAttribute('href')).toBe('mailto:dev@acme.test');
    chip().focus();
    chip().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(q(w, '#mushi-beta-pop')).toBeNull();
    expect(w.getIsOpen()).toBe(true);
    w.destroy();
  });

  it('privacy is one lock line in the footer with the full sentence for screen readers', () => {
    const w = open();
    const line = q(w, '[data-region="footer"] .mushi-privacy')!;
    expect(line.querySelector('svg')).not.toBeNull();
    expect(line.querySelector('.mushi-privacy-text')!.textContent).toBe('Goes privately to the app’s team');
    expect(line.getAttribute('title')).toContain('Remove anything private');
    expect(line.querySelector('.mushi-sr')!.textContent).toContain('Remove anything private');
    w.destroy();
  });

  it('the success view draws a check with "Got it" and the SLA chip', async () => {
    vi.useFakeTimers();
    const w = open({}, { onSubmit: () => Promise.resolve({ reportId: 'abcdef12-3456-7890-abcd-ef1234567890', queuedOffline: false }) });
    type(w, 'The save button does nothing');
    q<HTMLButtonElement>(w, '[data-action="submit"]')!.click();
    await vi.advanceTimersByTimeAsync(500);
    expect(q(w, '.mushi-success-stamp .mushi-success-check')).not.toBeNull();
    expect(q(w, '.mushi-success-title')!.textContent).toBe('Got it');
    expect(q(w, '.mushi-success-sla svg')).not.toBeNull();
    w.destroy();
  });
});

// EU AI Act Art. 50(1)/(2): the Ask tab says it is an AI, operators cannot
// replace or hide that, and every AI reply is marked in the DOM.
describe('Ask tab AI disclosure', () => {
  afterEach(() => sessionStorage.clear());
  const q = <T extends Element = HTMLElement>(w: MushiWidget, sel: string): T | null =>
    (w as unknown as { shadow: ShadowRoot }).shadow.querySelector<T>(sel);

  const askCallbacks = (reply: { kind: 'answer'; text: string }) => ({
    ...noopCallbacks,
    assistantEnabled: true,
    assistantLabel: 'Help',
    assistantGreeting: 'Hi! I am Sam from support.',
    onAssistantAsk: vi.fn().mockResolvedValue({ ...reply, threadId: '11111111-2222-4333-8444-555555555555' }),
  });

  it('shows the AI notice at first view, even when the operator sets the label and greeting', () => {
    const w = new MushiWidget({}, askCallbacks({ kind: 'answer', text: 'x' }));
    w.mount();
    w.openAssistantTab();
    const notice = q(w, '.mushi-ai-notice');
    expect(notice?.textContent).toBe("You're chatting with an AI, not a person. Answers can be wrong.");
    expect(notice?.hasAttribute('data-ai-interaction-notice')).toBe(true);
    // One notice only, outside the scrolling log.
    expect((w as unknown as { shadow: ShadowRoot }).shadow.querySelectorAll('[data-ai-interaction-notice]')).toHaveLength(1);
    expect(notice?.getAttribute('role')).toBe('note');
    expect(q(w, '.mushi-title')?.textContent).toBe('Help');
    expect(q(w, '.mushi-assistant-greeting')?.textContent).toBe('Hi! I am Sam from support.');
    w.destroy();
  });

  it('keeps the notice after turns, and marks only AI replies with data-ai-generated', async () => {
    const cbs = askCallbacks({ kind: 'answer', text: 'Tap Settings, then Profile.' });
    const w = new MushiWidget({}, cbs);
    w.mount();
    w.openAssistantTab();
    await w.sendAssistantMessage('How do I change my name?');
    expect(q(w, '.mushi-ai-notice')).not.toBeNull();
    const mine = q(w, '.mushi-assistant-msg.mine')!;
    const ai = q(w, '.mushi-assistant-msg.dev')!;
    expect(mine.hasAttribute('data-ai-generated')).toBe(false);
    expect(ai.textContent).toBe('Tap Settings, then Profile.');
    expect(ai.getAttribute('data-ai-generated')).toBe('true');
    w.destroy();

    // Same-tab reload: the restored reply is still marked.
    const again = new MushiWidget({}, askCallbacks({ kind: 'answer', text: 'x' }));
    again.mount();
    again.openAssistantTab();
    expect(q(again, '.mushi-assistant-msg.dev')?.getAttribute('data-ai-generated')).toBe('true');
    expect(q(again, '.mushi-ai-notice')).not.toBeNull();
    again.destroy();
  });

  it('every locale has its own AI notice that names AI', async () => {
    const { getLocale, getAvailableLocales } = await import('./i18n');
    for (const code of getAvailableLocales()) {
      const notice = getLocale(code).assistant.aiNotice;
      expect(notice, code).toMatch(/\bIA\b|\bKI\b|AI/);
      if (code !== 'en') expect(notice, code).not.toBe(getLocale('en').assistant.aiNotice);
    }
  });
});

// ADR 0131: the optional "What happened?" choices on the report screen.
describe('What happened? step', () => {
  const shadow = (w: MushiWidget) => (w as unknown as { shadow: ShadowRoot }).shadow;
  const q = <T extends Element = HTMLElement>(w: MushiWidget, sel: string): T | null => shadow(w).querySelector<T>(sel);
  const qa = (w: MushiWidget, sel: string) => Array.from(shadow(w).querySelectorAll<HTMLElement>(sel));
  const LONG = 'The save button does nothing when I click it twice';
  const typeDescription = (w: MushiWidget, text: string) => {
    const ta = q<HTMLTextAreaElement>(w, 'textarea.mushi-textarea')!;
    ta.value = text;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const submit = (w: MushiWidget) => q<HTMLButtonElement>(w, '[data-action="submit"]')!.click();
  const open = (
    config: ConstructorParameters<typeof MushiWidget>[0] = {},
    onSubmit = vi.fn(),
    opts: Parameters<MushiWidget['open']>[0] = undefined,
  ) => {
    const w = new MushiWidget(config, { ...noopCallbacks, onSubmit });
    w.mount();
    w.open(opts);
    return { w, onSubmit };
  };

  it('shows seven choices as one labelled radio group with one Tab stop', () => {
    const { w } = open();
    const group = q(w, '[data-role="feeling-step"] [role="radiogroup"]')!;
    const question = shadow(w).getElementById(group.getAttribute('aria-labelledby')!)!;
    expect(question.textContent).toBe('What happened? (optional)');
    const radios = qa(w, '[role="radio"][data-action="feeling"]');
    expect(radios.map((r) => r.textContent)).toEqual([
      'Nothing happens or it takes forever',
      'Something disappeared, went back, or happened twice',
      'Not what I expected',
      'Stuck after an error',
      "I don't know what to do",
      'Something changed on its own',
      "The numbers or status don't add up",
    ]);
    expect(radios.every((r) => r.getAttribute('aria-checked') === 'false')).toBe(true);
    expect(radios.filter((r) => r.tabIndex === 0)).toHaveLength(1);
    w.destroy();
  });

  it('is skippable: Send works with no choice and sends no feeling', () => {
    const { w, onSubmit } = open();
    typeDescription(w, LONG);
    submit(w);
    expect(onSubmit.mock.calls[0][0]).toEqual({ category: 'other', description: LONG });
    w.destroy();

    const preset = open({}, vi.fn(), { category: 'bug' });
    typeDescription(preset.w, LONG);
    submit(preset.w);
    expect(preset.onSubmit.mock.calls[0][0]).toEqual({ category: 'bug', description: LONG });
    preset.w.destroy();
  });

  it('sends the chosen value, and a second tap clears it', () => {
    const { w, onSubmit } = open();
    const pick = () => q<HTMLButtonElement>(w, '[data-action="feeling"][data-value="stuck_after_error"]')!;
    pick().click();
    expect(pick().getAttribute('aria-checked')).toBe('true');
    expect(pick().tabIndex).toBe(0);
    typeDescription(w, LONG);
    submit(w);
    // No type picked: Mushi Mushi's first guess comes from the answer (the classifier decides).
    expect(onSubmit.mock.calls[0][0]).toEqual({ category: 'bug', description: LONG, feeling: 'stuck_after_error' });
    w.destroy();

    const again = open();
    q<HTMLButtonElement>(again.w, '[data-value="not_expected"]')!.click();
    q<HTMLButtonElement>(again.w, '[data-value="not_expected"]')!.click();
    expect(q(again.w, '[data-value="not_expected"]')!.getAttribute('aria-checked')).toBe('false');
    typeDescription(again.w, LONG);
    submit(again.w);
    expect(again.onSubmit.mock.calls[0][0]).not.toHaveProperty('feeling');
    again.w.destroy();
  });

  it('arrow keys move the choice and the focus together', () => {
    const { w } = open();
    const first = q<HTMLButtonElement>(w, '[data-value="nothing_happened"]')!;
    first.focus();
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    const second = q(w, '[data-value="lost_or_reverted"]')!;
    expect(second.getAttribute('aria-checked')).toBe('true');
    expect(shadow(w).activeElement).toBe(second);
    w.destroy();
  });

  it('is hidden with feelingStep: false, and for an Idea (a choice made before does not ride along)', () => {
    const off = open({ feelingStep: false });
    expect(q(off.w, '[data-role="feeling-step"]')).toBeNull();
    off.w.destroy();

    const { w, onSubmit } = open();
    q<HTMLButtonElement>(w, '[data-value="nothing_happened"]')!.click();
    q<HTMLButtonElement>(w, '[data-category="idea"]')!.click();
    expect(q(w, '[data-role="feeling-step"]')).toBeNull();
    typeDescription(w, 'Please add a CSV export for my invoices');
    submit(w);
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty('feeling');
    w.destroy();
  });

  it('asks one follow-up question per type: Bug gets "What happened?", Slow keeps its own picks', () => {
    const bug = open({}, vi.fn(), { category: 'bug' });
    expect(q(bug.w, '.mushi-intents')).toBeNull();
    expect(q(bug.w, '[data-role="feeling-step"]')).not.toBeNull();
    bug.w.destroy();

    const slow = open({}, vi.fn(), { category: 'slow' });
    expect(q(slow.w, '[data-intent="Page load"]')).not.toBeNull();
    expect(q(slow.w, '[data-role="feeling-step"]')).toBeNull();
    slow.w.destroy();

    // A host type with its own picks: an answer given before is off screen now, so it does not ride along.
    const { w, onSubmit } = open({ categories: [{ id: 'billing', label: 'Billing', intents: ['Card declined', 'Wrong invoice'] }] });
    q<HTMLButtonElement>(w, '[data-value="nothing_happened"]')!.click();
    q<HTMLButtonElement>(w, '[data-category="billing"]')!.click();
    expect(q(w, '[data-intent="Card declined"]')).not.toBeNull();
    expect(q(w, '[data-role="feeling-step"]')).toBeNull();
    typeDescription(w, LONG);
    submit(w);
    expect(onSubmit.mock.calls[0][0]).toEqual({ category: 'other', userCategory: 'billing', description: LONG });
    w.destroy();
  });

  it('derives the Bug pick only from answers that imply one, in the reporter language', () => {
    const sendBug = (value: string, config: ConstructorParameters<typeof MushiWidget>[0] = {}) => {
      const { w, onSubmit } = open(config, vi.fn(), { category: 'bug' });
      q<HTMLButtonElement>(w, `[data-value="${value}"]`)!.click();
      typeDescription(w, LONG);
      submit(w);
      w.destroy();
      return onSubmit.mock.calls[0][0] as Record<string, unknown>;
    };
    expect(sendBug('lost_or_reverted').intent).toBe('Data loss');
    expect(sendBug('nothing_happened').intent).toBe('Unresponsive');
    expect(sendBug('numbers_dont_add_up').intent).toBe('Wrong result');
    expect(sendBug('dont_know_what_to_do')).not.toHaveProperty('intent');
    expect(sendBug('lost_or_reverted', { locale: 'ja' }).intent).toBe(ja.step2.intents.bug[3]);
  });

  it('keeps the Bug quick picks when the host turns the step off or defines its own Bug type', () => {
    const off = open({ feelingStep: false }, vi.fn(), { category: 'bug' });
    expect(q(off.w, '[data-intent="Crash"]')).not.toBeNull();
    off.w.destroy();

    const custom = open({ categories: [{ id: 'bug', label: 'Problem', baseCategory: 'bug', intents: ['Checkout', 'Login'] }] } as never);
    q<HTMLButtonElement>(custom.w, '[data-category="bug"]')!.click();
    expect(q(custom.w, '[data-intent="Checkout"]')).not.toBeNull();
    expect(q(custom.w, '[data-role="feeling-step"]')).toBeNull();
    custom.w.destroy();
  });

  it('takes the host label overrides, and falls back to English for the rest', () => {
    const { w } = open({ feelingStep: { labels: { not_expected: 'Looks different from the docs', changed_on_its_own: '  ' } } });
    expect(q(w, '[data-value="not_expected"]')!.textContent).toBe('Looks different from the docs');
    // A blank override keeps the locale's wording.
    expect(q(w, '[data-value="changed_on_its_own"]')!.textContent).toBe('Something changed on its own');
    w.destroy();

    // Untyped host config (a CDN snippet): a non-string label falls back instead of breaking the screen.
    const loose = open({ feelingStep: { labels: { stuck_after_error: 5 } } } as never);
    expect(q(loose.w, '[data-value="stuck_after_error"]')!.textContent).toBe('Stuck after an error');
    loose.w.destroy();
  });

  it.each([
    ['ja', '何が起きましたか？（任意）', '表示や数字が合わない'],
    ['zh', '发生了什么？（可选）', '数字或状态对不上'],
    ['th', 'เกิดอะไรขึ้น (ไม่บังคับ)', 'ตัวเลขหรือสถานะไม่ตรงกัน'],
    ['es', '¿Qué pasó? (opcional)', 'Los números o el estado no cuadran'],
    ['de', 'Was ist passiert? (optional)', 'Die Zahlen oder der Status stimmen nicht'],
    ['fr', 'Que s’est-il passé\u00a0? (facultatif)', 'Les chiffres ou l’état ne sont pas justes'],
    ['ko', '무슨 일이 있었나요? (선택)', '숫자나 상태가 맞지 않아요'],
  ])('speaks the language of the form: %s', (locale, question, last) => {
    const { w } = open({ locale } as never);
    expect(q(w, '#mushi-feeling-q')!.textContent).toBe(question);
    const choices = qa(w, '[data-action="feeling"]').map((el) => el.textContent!);
    expect(choices).toHaveLength(7);
    expect(choices.at(-1)).toBe(last);
    // No English in the middle of the form.
    expect(choices.filter((text) => /\b(the|something|what|not|after)\b/i.test(text))).toEqual([]);
    w.destroy();
  });

  it('starts fresh on the next open', () => {
    const { w } = open();
    q<HTMLButtonElement>(w, '[data-value="dont_know_what_to_do"]')!.click();
    w.close();
    w.open();
    expect(qa(w, '[data-action="feeling"][aria-checked="true"]')).toHaveLength(0);
    w.destroy();
  });
});

describe('a report that went out leaves an empty form (seen on a phone, 2026-12-29)', () => {
  type Outcome = Awaited<ReturnType<WidgetCallbacks['onSubmit']>>;
  const TRYING = 'pay for my order';
  const WORDS = 'The pay button does nothing';
  const PICTURE = 'data:image/png;base64,AAAA';
  const root = (w: MushiWidget) => (w as unknown as { shadow: ShadowRoot }).shadow;
  const q = <T extends Element = HTMLElement>(w: MushiWidget, sel: string): T | null => root(w).querySelector<T>(sel);
  const click = (w: MushiWidget, sel: string) => q(w, sel)!.click();
  const act = (w: MushiWidget, action: string) => click(w, `[data-action="${action}"]`);
  const type = (w: MushiWidget, role: string, text: string) => {
    const box = q<HTMLTextAreaElement>(w, `[data-role="${role}"]`)!;
    box.value = text;
    box.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const field = (w: MushiWidget, role: string) => q<HTMLTextAreaElement>(w, `[data-role="${role}"]`)?.value;
  /** What stands in the form, and whether Send would take it. */
  const form = (w: MushiWidget) => ({
    trying: field(w, 'trying'),
    words: field(w, 'description'),
    picked: Array.from(root(w).querySelectorAll('[aria-checked="true"]')).map((el) => el.textContent),
    picture: q(w, 'img[src^="data:"]') !== null,
    element: q(w, '[data-action="element"]')?.classList.contains('active') === true,
  });
  const EMPTY = { trying: '', words: '', picked: [], picture: false, element: false };

  let sent: ReturnType<typeof vi.fn>;
  async function send(outcome: () => Promise<Outcome>, wait = 500) {
    vi.useFakeTimers();
    sent = vi.fn(outcome);
    const w = new MushiWidget({}, { ...noopCallbacks, onSubmit: sent as never, onReporterReportsRequest: async () => [], onElementSelectorRequest: () => {} });
    w.mount();
    w.open();
    type(w, 'trying', TRYING);
    type(w, 'description', WORDS);
    click(w, '[data-value="not_expected"]');
    w.setScreenshotAttached(true);
    w.setScreenshotPreview(PICTURE);
    w.setElementSelected(true);
    act(w, 'submit');
    await vi.advanceTimersByTimeAsync(wait);
    return w;
  }
  const settle = () => vi.advanceTimersByTimeAsync(1);
  afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

  const received = async () => ({ reportId: 'abcdef12-0000-4000-8000-000000000001', queuedOffline: false });
  const keptHere = async () => ({ reportId: null, queuedOffline: true, failureKind: 'retrying' as const });

  it.each([
    ['sent', received],
    ['kept for later', keptHere],
    ['an app that answers nothing', async () => undefined],
  ])('%s: Your reports, then the arrow: the form is empty, and Send sends nothing twice', async (_name, outcome) => {
    const w = await send(outcome as never);
    act(w, 'reports');
    await settle();
    act(w, 'back');
    expect(form(w)).toEqual(EMPTY);
    act(w, 'submit');
    await vi.advanceTimersByTimeAsync(600);
    expect(sent).toHaveBeenCalledTimes(1);
    w.destroy();
  });

  it('Track it, the thread, the list, the form: empty as well', async () => {
    const w = await send(received);
    act(w, 'track-report');
    await settle();
    while (q(w, '[data-action="back"]')) { act(w, 'back'); await settle(); }
    expect(form(w)).toEqual(EMPTY);
    w.destroy();
  });

  it('a finger that is down when the receipt comes does not bring the words back', async () => {
    const w = await send(received, 0);
    root(w).querySelector('.mushi-panel')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(500);
    window.dispatchEvent(new Event('pointerup'));
    await vi.advanceTimersByTimeAsync(2_000);
    act(w, 'reports');
    await settle();
    act(w, 'back');
    expect(form(w)).toEqual(EMPTY);
    w.destroy();
  });

  it.each([
    ['Done', (w: MushiWidget) => act(w, 'done')],
    ['X', (w: MushiWidget) => act(w, 'close')],
    ['Esc', (w: MushiWidget) => root(w).querySelector('.mushi-panel')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))],
  ])('%s, then the list the app opens, then the arrow: empty', async (_name, leave) => {
    const w = await send(received);
    leave(w);
    expect(w.getIsOpen()).toBe(false);
    w.recorderOpenMyReports();
    await settle();
    act(w, 'back');
    expect(form(w)).toEqual(EMPTY);
    w.destroy();
  });

  it('closed right after Send: the list the app opens leads to an empty form that can send', async () => {
    const w = await send(received, 0);
    w.close();
    w.recorderOpenMyReports();
    await vi.advanceTimersByTimeAsync(600);
    act(w, 'back');
    expect(form(w)).toEqual(EMPTY);
    type(w, 'description', 'Another one');
    act(w, 'submit');
    await vi.advanceTimersByTimeAsync(600);
    expect(sent).toHaveBeenCalledTimes(2);
    w.destroy();
  });

  const ALL = { trying: TRYING, words: WORDS, picked: ['Not what I expected'], picture: true, element: true };

  it('not sent: everything stays, as before', async () => {
    const w = await send(async () => ({ reportId: null, queuedOffline: false, failureKind: 'blocked' as const }));
    expect(q(w, '[data-role="not-sent"]')).not.toBeNull();
    expect(form(w)).toEqual(ALL);
    w.destroy();
  });

  const slowly = (failureKind: 'blocked' | 'permanent') => () =>
    new Promise<Outcome>((done) => setTimeout(() => done({ reportId: null, queuedOffline: false, failureKind }), 3_000));

  it('not sent, known only after the receipt: everything is back', async () => {
    const w = await send(slowly('blocked'));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(q(w, '[data-role="not-sent"]')).not.toBeNull();
    expect(form(w)).toEqual(ALL);
    w.destroy();
  });

  it('not sent, known only when the person reads the list: the words wait in the form', async () => {
    const w = await send(slowly('blocked'));
    act(w, 'reports');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(q(w, '#mushi-title')!.textContent).toBe('Your reports');
    act(w, 'back');
    expect(q(w, '[data-role="not-sent"]')).not.toBeNull();
    expect(form(w)).toEqual(ALL);
    w.destroy();
  });

  it('not sent, known only when a new report is being written: that one stays', async () => {
    const w = await send(slowly('blocked'));
    act(w, 'reports');
    await settle();
    act(w, 'back');
    type(w, 'description', 'Another one');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(form(w)).toEqual({ ...EMPTY, words: 'Another one' });
    w.destroy();
  });

  it.each([['sent', undefined], ['kept', 'retrying']])('%s, known only when the next report is begun: its pick stays', async (_name, kind) => {
    const w = await send(slowly(kind as never));
    act(w, 'reports');
    await settle();
    act(w, 'back');
    // An idea needs its words before it can be sent.
    click(w, '[data-category="idea"]');
    await vi.advanceTimersByTimeAsync(3_000);
    // Opening the list and coming back draws the form again.
    act(w, 'reports');
    await settle();
    act(w, 'back');
    expect(q(w, '[data-category="idea"]')!.getAttribute('aria-pressed')).toBe('true');
    w.destroy();
  });

  it.each([
    ['at once', async () => ({ reportId: null, queuedOffline: false, failureKind: 'permanent' as const })],
    ['after the receipt', slowly('permanent')],
  ])('refused by the server %s ("try again with a shorter note"): the words are still there', async (_name, outcome) => {
    const w = await send(outcome as never);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(q(w, '#mushi-title')!.textContent).toBe('Could not send this report');
    act(w, 'reports');
    await settle();
    act(w, 'back');
    expect(form(w)).toMatchObject({ trying: TRYING, words: WORDS, picked: ['Not what I expected'] });
    w.destroy();
  });
});
