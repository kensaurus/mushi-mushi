import type { MushiPrivacyConfig } from '@mushi-mushi/core';
import { ALWAYS_REDACT_SELECTORS } from './screenshot';

/**
 * @internal Exported for tests. Form values are masked in every screenshot unless the host opts out with
 * `privacy.unmaskInputs: true` (DPA review G-10). What a person typed into a
 * form (names, addresses, messages, search terms) is the most personal text
 * on a page, and a bug report almost never needs it. Labels, placeholders and
 * buttons stay readable, so the layout still shows what went wrong.
 *
 * Covers text-like inputs, textareas, the chosen option of a select, and
 * contenteditable regions. Passwords and card fields are already blacked out
 * by ALWAYS_REDACT_SELECTORS; that baseline is not affected by the opt-out.
 */
export const FORM_VALUE_SELECTOR = [
  'input:not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="hidden"])' +
    ':not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="color"])' +
    ':not([type="image"]):not([type="file"])',
  'textarea',
  'select',
  '[contenteditable]:not([contenteditable="false"])',
].join(',');

const BULLET = '•';

/** Same length, no content: keeps line breaks and spaces so the layout holds. */
function dots(text: string): string {
  return text.replace(/\S/g, BULLET);
}

export function shouldMaskInputs(privacy?: MushiPrivacyConfig): boolean {
  return privacy?.unmaskInputs !== true;
}

/**
 * What a tab share paints over before its one frame is read. A tab share is
 * pixels, so typed form values are painted over too, unless the host opted out.
 */
export function tabShareMaskSelectors(privacy?: MushiPrivacyConfig): string[] {
  return [
    ALWAYS_REDACT_SELECTORS,
    '[data-mushi-redact]',
    ...(privacy?.redactSelectors ?? []),
    ...(privacy?.maskSelectors ?? []),
    ...(privacy?.blockSelectors ?? []),
    ...(shouldMaskInputs(privacy) ? [FORM_VALUE_SELECTOR] : []),
  ];
}

function maskTextNodes(el: Element): void {
  const doc = el.ownerDocument;
  const walker = doc.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  for (const t of nodes) t.data = dots(t.data);
}

/** Mask every form value under `root` (the cloned document, never the live page). */
export function maskFormValues(root: Element): number {
  let masked = 0;
  let nodes: Element[];
  try {
    nodes = Array.from(root.querySelectorAll(FORM_VALUE_SELECTOR));
  } catch {
    return 0;
  }
  for (const el of nodes) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'input') {
      const input = el as HTMLInputElement;
      const current = input.getAttribute('value') ?? input.value ?? '';
      input.value = '';
      if (current) input.setAttribute('value', dots(current));
      else input.removeAttribute('value');
    } else if (tag === 'textarea') {
      const area = el as HTMLTextAreaElement;
      const current = area.textContent || area.value || '';
      area.value = '';
      area.textContent = dots(current);
    } else if (tag === 'select') {
      for (const opt of Array.from(el.querySelectorAll('option'))) {
        opt.textContent = dots(opt.textContent ?? '');
        if (opt.hasAttribute('label')) opt.setAttribute('label', dots(opt.getAttribute('label') ?? ''));
      }
    } else {
      maskTextNodes(el);
    }
    el.setAttribute('data-mushi-masked', 'input');
    masked++;
  }
  return masked;
}
