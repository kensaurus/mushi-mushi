import type { MushiSelectedElement } from '@mushi-mushi/core';
import { MUSHI_COLORS_LIGHT } from '@mushi-mushi/core';
import { holdsPrivate } from './private';

export interface ElementSelector {
  activate(): Promise<MushiSelectedElement | null>;
  deactivate(): void;
  isActive(): boolean;
}

const PICKABLE =
  'a[href],button:not([disabled]),input:not([type="hidden"]):not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"]),[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="checkbox"],[role="radio"],[role="switch"],[contenteditable="true"],[data-testid],h1,h2,h3,h4,h5,h6,p,img,label,th,td,iframe';

const OPEN_HINT = 'Tab/arrows, Enter, Esc.';
const EMPTY_HINT = 'Nothing selected.';
const POSITION = '{n}/{m}';

export interface ElementSelectorCopy {
  openHint?: string;
  emptyHint?: string;
  /** `{n}` is the 1-based index, `{m}` the candidate count. */
  position?: string;
}

/**
 * An element's text, for anything that leaves the page: none from inside a
 * private area, or from around one; the rest scrubbed.
 */
export function publicText(el: Element, max: number, selector: string, scrub: (text: string) => string): string | undefined {
  if (selector && holdsPrivate(el, selector)) return undefined;
  const text = el.textContent?.slice(0, 2000).replace(/\s+/g, ' ').trim();
  return text ? scrub(text).slice(0, max) : undefined;
}

/**
 * @param privateSelector CSS selector for areas whose text never leaves the
 *   page (the screenshot redaction list). An element inside one, or holding
 *   one, is reported without its text.
 * @param scrubText Runs over the element text that is kept (the PII scrubber).
 */
export function createElementSelector(
  privateSelector: () => string = () => '',
  scrubText: (text: string) => string = (text) => text,
  copy: () => ElementSelectorCopy = () => ({}),
): ElementSelector {
  let active = false;
  let overlay: HTMLDivElement | null = null;
  let captureLayer: HTMLDivElement | null = null;
  let liveRegion: HTMLDivElement | null = null;
  let hoveredElement: Element | null = null;
  let cachedCandidates: Element[] | null = null;
  let domObserver: MutationObserver | null = null;
  let resolvePromise: ((el: MushiSelectedElement | null) => void) | null = null;

  /**
   * Walk up the DOM until we find an ancestor with `data-testid`.
   *
   * Why ascending and not descending: testids in modern apps are placed
   * on the OUTER interactive container ("BuyProButton") rather than on
   * the deepest leaf the click event hit (the SVG inside the icon).
   * Walking up matches authoring intent.
   *
   * Bounded at 20 hops so a misbehaving page can't pin the SDK in a
   * pathological tree.
   */
  function findNearestTestid(el: Element | null): string | null {
    let cur: Element | null = el;
    let hops = 0;
    while (cur && hops < 20) {
      const tid = cur.getAttribute?.('data-testid');
      if (tid) return tid;
      cur = cur.parentElement;
      hops++;
    }
    return null;
  }

  function getXPath(el: Element): string {
    const parts: string[] = [];
    let current: Element | null = el;
    while (current && current !== document.body) {
      let index = 1;
      let sibling: Element | null = current.previousElementSibling;
      while (sibling) {
        if (sibling.tagName === current.tagName) index++;
        sibling = sibling.previousElementSibling;
      }
      const tag = current.tagName.toLowerCase();
      parts.unshift(index > 1 ? `${tag}[${index}]` : tag);
      current = current.parentElement;
    }
    return '//' + parts.join('/');
  }

  function captureElement(el: Element): MushiSelectedElement {
    const rect = el.getBoundingClientRect();
    // SVG elements expose className as SVGAnimatedString, not string —
    // icons are common click targets, so read the attribute instead.
    const className =
      typeof el.className === 'string' ? el.className : el.getAttribute('class') ?? '';
    return {
      tagName: el.tagName.toLowerCase(),
      id: el.id || undefined,
      className: className || undefined,
      textContent: publicText(el, 200, privateSelector(), scrubText),
      xpath: getXPath(el),
      rect: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      // v2 (whitepaper §4.7): the closest ancestor's `data-testid` lets the
      // server map this report → an Action node in the inventory graph
      // without a fuzzy NLP guess. We walk to the body so a deeply nested
      // span inside a button-with-testid still resolves correctly.
      nearestTestid: findNearestTestid(el) || undefined,
      route: typeof window !== 'undefined' ? window.location.pathname : undefined,
    };
  }

  function createOverlay(): HTMLDivElement {
    const el = document.createElement('div');
    el.style.cssText = `
      position: fixed;
      pointer-events: none;
      z-index: 2147483647;
      border: 2px solid ${MUSHI_COLORS_LIGHT.accent};
      background: ${MUSHI_COLORS_LIGHT.accentWash};
      border-radius: 4px;
      transition: all 0.1s ease;
      display: none;
    `;
    document.body.appendChild(el);
    return el;
  }

  /**
   * Full-viewport transparent layer that owns every pointer event while the
   * picker is active. Hit-testing the page is done via elementsFromPoint()
   * underneath it instead of relying on `e.target`, which fixes two dead
   * zones the old listener-on-document approach had:
   * - <iframe>: mouse events inside a frame never reach the parent document,
   *   so hover did nothing and a click was swallowed — the picker hung with
   *   the panel hidden. With the layer, the frame element itself is pickable.
   * - Shadow DOM: `e.target` is retargeted to the shadow host; we descend
   *   into open shadow roots to capture the element the user actually sees.
   * It also stops the page's own handlers from firing mid-pick (the old code
   * only cancelled `click`, so mousedown/pointerdown still leaked through).
   */
  function createLiveRegion(): HTMLDivElement {
    const el = document.createElement('div');
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.setAttribute('aria-atomic', 'true');
    el.dataset.mushiPickerLive = 'true';
    el.style.cssText = 'position:fixed;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap';
    document.body.appendChild(el);
    return el;
  }

  function createCaptureLayer(): HTMLDivElement {
    const el = document.createElement('div');
    el.tabIndex = -1;
    el.setAttribute('role', 'application');
    el.setAttribute('aria-label', 'Element picker');
    el.style.cssText = 'position:fixed;inset:0;z-index:2147483647;cursor:crosshair;background:transparent;outline:none';
    document.body.appendChild(el);
    return el;
  }

  function isOwnUi(el: Element): boolean {
    return (
      el === captureLayer ||
      el === overlay ||
      el === liveRegion ||
      Boolean(el.closest('#mushi-mushi-widget,#mushi-selector-hint'))
    );
  }

  function resolveTargetAt(x: number, y: number): Element | null {
    let target: Element | null = null;
    for (const el of document.elementsFromPoint(x, y)) {
      if (el === captureLayer || el === overlay || el === liveRegion || el.id === 'mushi-selector-hint') continue;
      if (el.closest('#mushi-mushi-widget')) return null;
      target = el;
      break;
    }
    let hops = 0;
    while (target?.shadowRoot && hops < 20) {
      const inner = target.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === target) break;
      target = inner;
      hops++;
    }
    return target;
  }

  function isElementVisible(el: Element): boolean {
    if (isOwnUi(el) || el.closest('[hidden],[aria-hidden="true"]')) return false;
    const s = window.getComputedStyle?.(el);
    return !s || (s.display !== 'none' && s.visibility !== 'hidden');
  }

  function pickerCopy() {
    const c = copy();
    return { openHint: c.openHint || OPEN_HINT, emptyHint: c.emptyHint || EMPTY_HINT, position: c.position || POSITION };
  }

  // Keyboard list: light DOM, document order. Shadow roots stay pointer-only.
  function getCandidates(): Element[] {
    if (cachedCandidates) return cachedCandidates;
    let nodes = Array.from(document.body.querySelectorAll(PICKABLE)).filter(isElementVisible);
    if (!nodes.length) {
      nodes = Array.from(document.body.querySelectorAll('*')).filter(
        (el) => !el.children.length && isElementVisible(el) && Boolean(el.textContent?.trim()),
      );
    }
    const sized = nodes.filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 || r.height > 0;
    });
    return (cachedCandidates = sized.length ? sized : nodes);
  }

  function announceTarget(target: Element, index: number, total: number) {
    if (!liveRegion) return;
    const role = target.getAttribute('role') || target.tagName.toLowerCase();
    const rawAria = !holdsPrivate(target, privateSelector()) ? target.getAttribute('aria-label')?.trim() : undefined;
    const label = (rawAria ? scrubText(rawAria) : publicText(target, 200, privateSelector(), scrubText))?.slice(0, 80);
    const name = label ? `${role}: ${label}` : target.id ? `${role} #${target.id}` : role;
    const position = pickerCopy().position.replace('{n}', String(index + 1)).replace('{m}', String(total));
    liveRegion.textContent = `${name} (${position})`;
  }

  function positionOverlay(target: Element) {
    if (!overlay) return;
    const rect = target.getBoundingClientRect();
    overlay.style.left = `${rect.left}px`;
    overlay.style.top = `${rect.top}px`;
    overlay.style.width = `${rect.width}px`;
    overlay.style.height = `${rect.height}px`;
    overlay.style.display = 'block';
  }

  function handleMouseMove(e: MouseEvent) {
    const target = resolveTargetAt(e.clientX, e.clientY);
    if (!target) {
      hoveredElement = null;
      if (overlay) overlay.style.display = 'none';
      return;
    }
    hoveredElement = target;
    positionOverlay(target);
  }

  function swallow(e: Event) {
    e.preventDefault();
    e.stopPropagation();
  }

  function handleClick(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    const target = resolveTargetAt(e.clientX, e.clientY);
    // Click landed on the Mushi widget host — ignore, keep picking.
    if (!target) return;
    finish(captureElement(target));
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish(null);
      return;
    }
    if (
      e.key === 'Tab' ||
      e.key === 'ArrowDown' ||
      e.key === 'ArrowRight' ||
      e.key === 'ArrowUp' ||
      e.key === 'ArrowLeft'
    ) {
      e.preventDefault();
      e.stopPropagation();
      const candidates = getCandidates();
      if (candidates.length === 0) return;
      const backward = e.key === 'ArrowUp' || e.key === 'ArrowLeft' || (e.key === 'Tab' && e.shiftKey);
      const current = hoveredElement ? candidates.indexOf(hoveredElement) : -1;
      const nextIdx =
        current === -1
          ? backward
            ? candidates.length - 1
            : 0
          : (current + (backward ? -1 : 1) + candidates.length) % candidates.length;
      const next = candidates[nextIdx]!;
      hoveredElement = next;
      next.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      positionOverlay(next);
      announceTarget(next, nextIdx, candidates.length);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      swallow(e);
      if (hoveredElement?.isConnected) finish(captureElement(hoveredElement));
      else if (liveRegion) liveRegion.textContent = pickerCopy().emptyHint;
    }
  }

  function handleScroll() {
    // Keep the highlight glued to the hovered element while the page scrolls.
    if (hoveredElement?.isConnected) positionOverlay(hoveredElement);
  }

  function finish(result: MushiSelectedElement | null) {
    deactivate();
    resolvePromise?.(result);
    resolvePromise = null;
  }

  function activate(): Promise<MushiSelectedElement | null> {
    if (active) deactivate();

    return new Promise((resolve) => {
      resolvePromise = resolve;
      active = true;
      cachedCandidates = null;
      liveRegion = createLiveRegion();
      liveRegion.textContent = pickerCopy().openHint;
      overlay = createOverlay();
      captureLayer = createCaptureLayer();
      captureLayer.focus({ preventScroll: true });

      if (typeof MutationObserver !== 'undefined') {
        domObserver = new MutationObserver((records) => {
          if (records.some((r) => !(r.target instanceof Element) || !isOwnUi(r.target))) {
            cachedCandidates = null;
          }
        });
        domObserver.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['hidden', 'aria-hidden', 'disabled', 'style', 'class'],
        });
      }

      captureLayer.addEventListener('mousemove', handleMouseMove);
      captureLayer.addEventListener('click', handleClick);
      captureLayer.addEventListener('pointerdown', swallow);
      captureLayer.addEventListener('mousedown', swallow);
      captureLayer.addEventListener('mouseup', swallow);
      document.addEventListener('keydown', handleKeyDown, true);
      window.addEventListener('scroll', handleScroll, { capture: true, passive: true });
    });
  }

  function deactivate() {
    if (!active) return;
    active = false;
    hoveredElement = null;
    cachedCandidates = null;
    if (domObserver) {
      domObserver.disconnect();
      domObserver = null;
    }
    document.removeEventListener('keydown', handleKeyDown, true);
    window.removeEventListener('scroll', handleScroll, { capture: true });

    // Capture-layer listeners die with the node.
    if (captureLayer) {
      captureLayer.remove();
      captureLayer = null;
    }
    if (overlay) {
      overlay.remove();
      overlay = null;
    }
    if (liveRegion) {
      liveRegion.remove();
      liveRegion = null;
    }
  }

  return { activate, deactivate, isActive: () => active };
}
