/**
 * FILE: packages/web/src/capture/private.ts
 * PURPOSE: What is private on the page, in one place, for every capture path:
 *          click text, the element picker, replay, screenshots (DOM and tab
 *          share) and the discovery summary.
 *
 * Mark an area `data-mushi-private`. The older `data-private`,
 * `data-mushi-mask` and `data-mushi-redact` mean the same and keep working.
 * Password and card fields are private everywhere. A host's `redactSelectors`,
 * `maskSelectors` and `blockSelectors` add to this; none can remove from it.
 */
import type { MushiPrivacyConfig } from '@mushi-mushi/core';

/** The markers a host puts on an area. `data-mushi-private` is the one to use. */
export const PRIVATE_MARKERS = '[data-mushi-private],[data-private],[data-mushi-mask],[data-mushi-redact]';

/** Private whatever the host config says: the markers, passwords and card fields. */
export const ALWAYS_PRIVATE = `input[type="password"],input[autocomplete^="cc-"],${PRIVATE_MARKERS}`;

/** Everything private on this page: the floor plus the host's redact, mask and block selectors. */
export function privateSelector(privacy?: MushiPrivacyConfig): string {
  return [
    ALWAYS_PRIVATE,
    ...(privacy?.redactSelectors ?? []),
    ...(privacy?.maskSelectors ?? []),
    ...(privacy?.blockSelectors ?? []),
  ].join(',');
}

/**
 * True when `el` is inside a private area, or is one. A host selector the
 * browser rejects counts as private: keep nothing rather than guess.
 */
export function isPrivate(el: Element | null | undefined, selector: string): boolean {
  if (!el) return false;
  try {
    return el.closest(selector) !== null;
  } catch {
    return true;
  }
}

/** True when `el` is private, or holds a private area (its text would carry that area's). */
export function holdsPrivate(el: Element, selector: string): boolean {
  if (isPrivate(el, selector)) return true;
  try {
    return el.querySelector(selector) !== null;
  } catch {
    return true;
  }
}
