/**
 * Keyboard navigation for the element picker. Loaded on demand when the
 * picker opens so the core SDK bundle stays inside the 97.5 KB gzip cap.
 *
 * Candidates are light-DOM interactive elements and headings, in document
 * order. Open shadow roots and iframe contents stay pointer-only.
 */
import type { MushiSelectedElement } from '@mushi-mushi/core';
import { holdsPrivate } from './private';
import { publicText } from './element-selector';

const PICKABLE =
  'a[href],button:not([disabled]),input:not([type="hidden"]):not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"]),[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="checkbox"],[role="radio"],[role="switch"],[contenteditable="true"],h1,h2,h3,h4,h5,h6';

export interface KeyboardPickerHost {
  isActive(): boolean;
  isOwnUi(el: Element): boolean;
  hovered(): Element | null;
  setHovered(el: Element | null): void;
  positionOverlay(target: Element): void;
  captureElement(el: Element): MushiSelectedElement;
  finish(result: MushiSelectedElement | null): void;
  privateSelector: () => string;
  scrubText: (text: string) => string;
  /** The hint shown on screen, in the reporter's language: also what a screen reader hears. */
  hint: () => string;
}

export interface KeyboardPickerSession {
  handleKeyDown(e: KeyboardEvent): void;
  destroy(): void;
}

function swallow(e: Event) {
  e.preventDefault();
  e.stopPropagation();
}

/**
 * The pick gives the focus back to the form's button while the key is still
 * down. Its repeats and its release would press that button and open the
 * picker again, so they are dropped until the key is up.
 */
function dropHeldKey(key: string) {
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== key) return;
    if (e.type === 'keyup' || e.repeat) swallow(e);
    if (e.type === 'keydown' && e.repeat) return;
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('keyup', onKey, true);
  };
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKey, true);
}

export function startKeyboardPicker(host: KeyboardPickerHost): KeyboardPickerSession {
  let liveRegion: HTMLDivElement | null = document.createElement('div');
  liveRegion.setAttribute('role', 'status');
  liveRegion.setAttribute('aria-live', 'polite');
  liveRegion.setAttribute('aria-atomic', 'true');
  liveRegion.dataset.mushiPickerLive = 'true';
  liveRegion.style.cssText = 'position:fixed;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap';
  document.body.appendChild(liveRegion);

  let cachedCandidates: Element[] | null = null;
  let domObserver: MutationObserver | null = null;

  liveRegion.textContent = host.hint();

  function isElementVisible(el: Element): boolean {
    if (host.isOwnUi(el) || el.closest('[hidden],[aria-hidden="true"]')) return false;
    const s = window.getComputedStyle?.(el);
    return !s || (s.display !== 'none' && s.visibility !== 'hidden');
  }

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
    const rawAria = !holdsPrivate(target, host.privateSelector()) ? target.getAttribute('aria-label')?.trim() : undefined;
    const label = (rawAria ? host.scrubText(rawAria) : publicText(target, 200, host.privateSelector(), host.scrubText))?.slice(0, 80);
    const name = label ? `${role}: ${label}` : target.id ? `${role} #${target.id}` : role;
    liveRegion.textContent = `${name} (${index + 1}/${total})`;
  }

  if (typeof MutationObserver !== 'undefined') {
    domObserver = new MutationObserver((records) => {
      if (records.some((r) => !(r.target instanceof Element) || !host.isOwnUi(r.target))) {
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

  function handleKeyDown(e: KeyboardEvent) {
    if (!host.isActive()) return;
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
      const current = host.hovered() ? candidates.indexOf(host.hovered()!) : -1;
      const nextIdx =
        current === -1
          ? backward
            ? candidates.length - 1
            : 0
          : (current + (backward ? -1 : 1) + candidates.length) % candidates.length;
      const next = candidates[nextIdx]!;
      host.setHovered(next);
      next.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      host.positionOverlay(next);
      announceTarget(next, nextIdx, candidates.length);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      swallow(e);
      const hovered = host.hovered();
      if (hovered?.isConnected) {
        // A held key from before the first highlight must not pick.
        if (e.repeat) return;
        dropHeldKey(e.key);
        host.finish(host.captureElement(hovered));
      } else if (liveRegion) liveRegion.textContent = host.hint();
    }
  }

  function destroy() {
    if (domObserver) {
      domObserver.disconnect();
      domObserver = null;
    }
    cachedCandidates = null;
    if (liveRegion) {
      liveRegion.remove();
      liveRegion = null;
    }
  }

  return { handleKeyDown, destroy };
}
