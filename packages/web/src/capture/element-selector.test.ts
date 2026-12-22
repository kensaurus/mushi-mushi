import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createElementSelector } from './element-selector';
import { privateSelector } from './private';

async function waitForKeyboardPicker() {
  await vi.waitFor(() => {
    expect(document.querySelector('[data-mushi-picker-live="true"]')).not.toBeNull();
  });
}

describe('createElementSelector', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="app"><button class="btn">Click me</button></div>';
  });

  it('creates a selector that is initially inactive', () => {
    const selector = createElementSelector();
    expect(selector.isActive()).toBe(false);
  });

  it('becomes active after activate()', () => {
    const selector = createElementSelector();
    selector.activate();
    expect(selector.isActive()).toBe(true);
    selector.deactivate();
  });

  it('becomes inactive after deactivate()', () => {
    const selector = createElementSelector();
    selector.activate();
    selector.deactivate();
    expect(selector.isActive()).toBe(false);
  });

  it('returns null when Escape is pressed', async () => {
    const selector = createElementSelector();
    const promise = selector.activate();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    const result = await promise;

    expect(result).toBeNull();
    expect(selector.isActive()).toBe(false);
  });

  it('cleans up overlay on deactivate', () => {
    const selector = createElementSelector();
    selector.activate();
    const overlays = document.querySelectorAll('div[style*="pointer-events: none"]');
    expect(overlays.length).toBeGreaterThan(0);

    selector.deactivate();
    const overlaysAfter = document.querySelectorAll('div[style*="pointer-events: none"]');
    expect(overlaysAfter.length).toBe(0);
  });

  describe('the text of the picked element', () => {
    const PRIVATE = '[data-private],.secret';

    async function pick(target: Element, ...args: Parameters<typeof createElementSelector>) {
      document.elementsFromPoint = () => [target];
      const selector = createElementSelector(...args);
      const result = selector.activate();
      const layer = [...document.body.children].at(-1) as HTMLElement;
      layer.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 1, clientY: 1 }));
      return result;
    }

    it('is kept, scrubbed, outside private areas', async () => {
      document.body.innerHTML = '<button id="b">Mail jake@example.com</button>';
      const el = await pick(document.getElementById('b')!, () => PRIVATE, (t) => t.replace('jake@example.com', '[EMAIL]'));
      expect(el?.textContent).toBe('Mail [EMAIL]');
    });

    it('is dropped inside a private area', async () => {
      document.body.innerHTML = '<section data-private><p id="p">members-only post</p></section>';
      const el = await pick(document.getElementById('p')!, () => PRIVATE);
      expect(el?.tagName).toBe('p');
      expect(el?.textContent).toBeUndefined();
    });

    it.each(['data-mushi-private', 'data-mushi-redact'])('is dropped inside %s, with the SDK\'s private selector', async (attr) => {
      document.body.innerHTML = `<section ${attr}><p id="p">members-only post</p></section>`;
      const el = await pick(document.getElementById('p')!, () => privateSelector({ redactSelectors: [] }));
      expect(el?.textContent).toBeUndefined();
    });

    it('is dropped when the element holds a private area', async () => {
      document.body.innerHTML = '<div id="d"><span class="secret">members-only post</span></div>';
      const el = await pick(document.getElementById('d')!, () => PRIVATE);
      expect(el?.textContent).toBeUndefined();
    });

    it('is dropped when the private selector is invalid', async () => {
      document.body.innerHTML = '<p id="p">text</p>';
      const el = await pick(document.getElementById('p')!, () => '[[bad');
      expect(el?.textContent).toBeUndefined();
    });
  });

  // mushi-report: 5ec5f9e8-0f0a-474e-955b-3310e0ef4f51
  it('navigates visible elements with Tab and arrow keys, announces the target in a live region, and selects on Enter', async () => {
    document.body.innerHTML = `
      <div id="mushi-mushi-widget"><button id="widget-btn">Widget</button></div>
      <main>
        <button id="first">Save changes</button>
        <button id="hidden-btn" hidden>Hidden action</button>
        <a id="second" href="/pricing">Pricing</a>
      </main>
    `;
    const selector = createElementSelector();
    const promise = selector.activate();
    await waitForKeyboardPicker();

    // Tab moves highlight to the first visible page element, skipping the widget host.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    const live = document.querySelector('[aria-live="polite"]');
    expect(live).not.toBeNull();
    expect(live!.textContent).toContain('Save changes');

    // ArrowDown moves to the next visible element, skipping the hidden button.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(live!.textContent).toContain('Pricing');

    // Shift+Tab moves back to the first element.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    expect(live!.textContent).toContain('Save changes');

    // ArrowRight moves forward again, then Enter confirms the highlighted element.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

    const result = await promise;
    expect(result?.id).toBe('second');
    expect(result?.tagName).toBe('a');
    expect(selector.isActive()).toBe(false);
    expect(document.querySelector('[data-mushi-picker-live="true"]')).toBeNull();
  });

  // mushi-report: 5ec5f9e8-0f0a-474e-955b-3310e0ef4f51
  it('omits private element text from the keyboard picker live region', async () => {
    document.body.innerHTML = '<section data-private><button id="secret-btn">Account balance $4200</button></section>';
    const selector = createElementSelector(() => '[data-private]');
    const promise = selector.activate();
    await waitForKeyboardPicker();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    const live = document.querySelector('[aria-live="polite"]');
    expect(live?.textContent).toContain('button');
    expect(live?.textContent).not.toContain('4200');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(await promise).toBeNull();
  });

  // mushi-report: 5ec5f9e8-0f0a-474e-955b-3310e0ef4f51
  it('announces instructions on open, guides on Enter with no selection, and caches candidates across keystrokes', async () => {
    document.body.innerHTML = '<main><button id="a">First</button><button id="b">Second</button></main>';
    const styleSpy = vi.spyOn(window, 'getComputedStyle');
    const selector = createElementSelector();
    const promise = selector.activate();
    await waitForKeyboardPicker();

    const live = document.querySelector('[data-mushi-picker-live="true"]')!;
    expect(live.textContent).toMatch(/Tab/);

    // Enter with nothing highlighted announces guidance instead of silently doing nothing.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(live.textContent).toMatch(/Tab\+Enter/);
    expect(selector.isActive()).toBe(true);

    // First Tab collects candidates; subsequent key presses reuse the cache without recomputing styles.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    const callsAfterFirst = styleSpy.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    // Flush microtasks so MutationObserver processes overlay/liveRegion updates.
    await Promise.resolve();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(styleSpy.mock.calls.length).toBe(callsAfterFirst);

    // A real DOM change invalidates the cache so newly added elements become reachable.
    const added = document.createElement('button');
    added.id = 'c';
    added.textContent = 'Third';
    document.querySelector('main')!.appendChild(added);
    await Promise.resolve();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(live.textContent).toContain('Third');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(await promise).toBeNull();
    styleSpy.mockRestore();
  });

  // mushi-report: 5ec5f9e8-0f0a-474e-955b-3310e0ef4f51
  it('speaks the on-screen hint on open and on an empty Enter, then the position', async () => {
    document.body.innerHTML = '<main><button id="a">First</button><button id="b">Second</button></main>';
    const selector = createElementSelector(() => '', (t) => t, () => 'Clic o Tab+Enter');
    const promise = selector.activate();
    await waitForKeyboardPicker();
    const live = document.querySelector('[data-mushi-picker-live="true"]')!;
    expect(live.textContent).toBe('Clic o Tab+Enter');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(live.textContent).toBe('Clic o Tab+Enter');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(live.textContent).toContain('(1/2)');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(await promise).toBeNull();
  });

  // mushi-report: 5ec5f9e8-0f0a-474e-955b-3310e0ef4f51
  it.each([' ', 'Enter'])('holding %j while picking does not press the button that gets the focus back', async (key) => {
    document.body.innerHTML = '<main><button id="a">First</button></main>';
    const press = (type: string, repeat = false) => {
      const e = new KeyboardEvent(type, { key, repeat, bubbles: true, cancelable: true });
      document.getElementById('a')!.dispatchEvent(e);
      return e.defaultPrevented;
    };
    const promise = createElementSelector().activate();
    await waitForKeyboardPicker();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    press('keydown');
    expect((await promise)?.id).toBe('a');

    expect(press('keydown', true)).toBe(true);
    expect(press('keyup')).toBe(true);
    // Released: the next press belongs to the page again.
    expect(press('keydown')).toBe(false);
    expect(press('keyup')).toBe(false);
  });

  it('names the picker in the language of the form', () => {
    const selector = createElementSelector(() => '', (t) => t, () => 'Clic', () => 'Señalar');
    void selector.activate();
    expect(document.querySelector('[role="application"]')!.getAttribute('aria-label')).toBe('Señalar');
    selector.deactivate();
  });

  it('gives the form back when the keyboard file does not load and a key was pressed', async () => {
    vi.resetModules();
    vi.doMock('./element-selector-keyboard', () => {
      throw new Error('chunk gone');
    });
    try {
      const fresh = await import('./element-selector');
      const promise = fresh.createElementSelector().activate();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      expect(await promise).toBeNull();
      expect(document.querySelector('[role="application"]')).toBeNull();
    } finally {
      vi.doUnmock('./element-selector-keyboard');
      vi.resetModules();
    }
  });

  it('a tap on the hint cancels, so a phone without an Esc key can get out', async () => {
    document.body.innerHTML = '<main><button id="a">First</button></main><div id="mushi-selector-hint">Tap ✕</div>';
    const hint = document.getElementById('mushi-selector-hint')!;
    const button = document.getElementById('a')!;
    document.elementsFromPoint = vi.fn(() => [hint, button]);
    const promise = createElementSelector().activate();
    const layer = document.body.lastElementChild!;
    layer.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(await promise).toBeNull();
  });

  // mushi-report: 5ec5f9e8-0f0a-474e-955b-3310e0ef4f51
  it('walks interactive elements and headings, skipping paragraphs, and leaves shadow roots to the pointer', async () => {
    document.body.innerHTML = `
      <main>
        <h1 id="title">Checkout</h1>
        <p id="blurb">A long paragraph a keyboard user should not have to tab through.</p>
        <button id="pay">Pay now</button>
        <div id="host"></div>
      </main>
    `;
    const host = document.getElementById('host')!;
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<button id="shadow-btn">Inside shadow</button>';

    const selector = createElementSelector();
    const promise = selector.activate();
    await waitForKeyboardPicker();
    const live = document.querySelector('[data-mushi-picker-live="true"]')!;

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(live.textContent).toContain('Checkout');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(live.textContent).toContain('Pay now');
    expect(live.textContent).not.toContain('paragraph');
    expect(live.textContent).not.toContain('Inside shadow');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(await promise).toBeNull();
  });
});
