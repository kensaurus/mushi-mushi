import { describe, expect, it } from 'vitest';
// Vite's ?raw import: the module's source text.
import mushiSource from '../mushi.ts?raw';
import { FORM_VALUE_SELECTOR, maskFormValues, shouldMaskInputs, tabShareMaskSelectors } from './mask-inputs';
import { ALWAYS_REDACT_SELECTORS } from './screenshot';

function page(html: string): Element {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
}

describe('screenshot form-value masking (G-10)', () => {
  it('is on by default and off only with an explicit unmaskInputs: true', () => {
    expect(shouldMaskInputs(undefined)).toBe(true);
    expect(shouldMaskInputs({})).toBe(true);
    expect(shouldMaskInputs({ unmaskInputs: false })).toBe(true);
    expect(shouldMaskInputs({ unmaskInputs: true })).toBe(false);
  });

  it('replaces typed values with dots of the same length, keeping labels and buttons', () => {
    const root = page(`
      <label>Name <input type="text" value="Alex Example"></label>
      <input type="email" value="someone@example.com">
      <input type="search" value="order 1234">
      <textarea>My address is 1 Main St</textarea>
      <select><option selected>Premium plan</option><option>Basic</option></select>
      <div contenteditable="true"><p>Dear support, my card ends 4242</p></div>
      <input type="submit" value="Send report">
      <button>Cancel</button>`);
    const n = maskFormValues(root);
    expect(n).toBe(6);
    const html = root.innerHTML;
    for (const secret of ['Alex', 'someone@example.com', 'order 1234', 'Main St', 'Premium', 'card ends']) {
      expect(html).not.toContain(secret);
    }
    expect((root.querySelector('input[type="text"]') as HTMLInputElement).getAttribute('value')).toBe('•••• •••••••');
    expect(root.querySelector('textarea')!.textContent).toBe('•• ••••••• •• • •••• ••');
    // Not form values: the label, the submit button and the button text stay.
    expect(html).toContain('Name');
    expect(html).toContain('Send report');
    expect(html).toContain('Cancel');
  });

  it('leaves checkboxes, radios, hidden and contenteditable="false" alone', () => {
    const root = page(`
      <input type="checkbox" value="yes" checked>
      <input type="radio" value="b">
      <input type="hidden" value="csrf">
      <div contenteditable="false">Read-only text</div>`);
    expect(maskFormValues(root)).toBe(0);
    expect(root.innerHTML).toContain('Read-only text');
    expect(root.querySelectorAll(FORM_VALUE_SELECTOR)).toHaveLength(0);
  });
});

describe('tab-share masking (G-10)', () => {
  it('paints over typed form values by default, keeps the always-redacted fields and host selectors', () => {
    const list = tabShareMaskSelectors({ redactSelectors: ['.acct'] });
    expect(list).toContain(FORM_VALUE_SELECTOR);
    expect(list).toContain(ALWAYS_REDACT_SELECTORS);
    expect(list).toContain('.acct');
    expect(tabShareMaskSelectors(undefined)).toContain(FORM_VALUE_SELECTOR);
  });

  it.each(['data-mushi-private', 'data-private', 'data-mushi-mask', 'data-mushi-redact'])('paints over [%s], also when the host passes an empty redact list', (attr) => {
    expect(tabShareMaskSelectors({ redactSelectors: [] }).join(',')).toContain(`[${attr}]`);
  });

  it('leaves typed values only when the host sets unmaskInputs: true', () => {
    const list = tabShareMaskSelectors({ unmaskInputs: true });
    expect(list).not.toContain(FORM_VALUE_SELECTOR);
    expect(list).toContain(ALWAYS_REDACT_SELECTORS);
  });

  it('is the list the tab-share capture uses', () => {
    expect(mushiSource).toContain('grabMaskedTabFrame(stream, tabShareMaskSelectors(p))');
  });
});
