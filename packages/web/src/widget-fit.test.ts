/**
 * The panel tells its styles how much room there is: `data-tight` (the answers
 * become one row, so the text box stays on screen) and `data-lift` (keyboard
 * open or a short screen: use the height down to the edge).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MushiWidget } from './widget';

class FakeViewport extends EventTarget {
  height = 844;
  scale = 1;
  offsetTop = 0;
}

describe('the panel fits the room it has', () => {
  let vv: FakeViewport;
  let widget: MushiWidget;
  const panel = () => document.getElementById('mushi-mushi-widget')!.shadowRoot!.querySelector<HTMLElement>('.mushi-panel')!;
  const resize = (change: Partial<FakeViewport>) => {
    Object.assign(vv, change);
    vv.dispatchEvent(new Event('resize'));
  };
  const room = () => ({
    tight: panel().hasAttribute('data-tight'),
    lift: panel().hasAttribute('data-lift'),
    inset: panel().style.getPropertyValue('--mushi-keyboard-inset'),
  });

  beforeEach(() => {
    vv = new FakeViewport();
    vi.stubGlobal('visualViewport', vv);
    vi.stubGlobal('innerHeight', 844);
    vi.stubGlobal('innerWidth', 390);
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    });
    widget = new MushiWidget({}, { onSubmit: vi.fn(), onOpen: vi.fn(), onClose: vi.fn(), onScreenshotRequest: vi.fn() });
    widget.mount();
  });

  afterEach(() => {
    widget.destroy();
    vi.unstubAllGlobals();
  });

  it('a tall phone has room', () => {
    widget.open();
    expect(room()).toEqual({ tight: false, lift: false, inset: '0px' });
  });

  it('a phone on its side is tight and lifted', () => {
    vv.height = 390;
    vi.stubGlobal('innerHeight', 390);
    widget.open();
    expect(room()).toEqual({ tight: true, lift: true, inset: '0px' });
  });

  it('a narrow phone is tight', () => {
    vi.stubGlobal('innerWidth', 320);
    widget.open();
    expect(room().tight).toBe(true);
  });

  it('the keyboard lifts the panel, a redraw keeps it lifted, and closing the keyboard puts it back', () => {
    widget.open();
    resize({ height: 508 });
    expect(room()).toEqual({ tight: true, lift: true, inset: '336px' });
    widget.setScreenshotCapturing(true);
    expect(room()).toEqual({ tight: true, lift: true, inset: '336px' });
    resize({ height: 844 });
    expect(room()).toEqual({ tight: false, lift: false, inset: '0px' });
  });

  describe('in an app whose page keeps its height, the Keyboard plugin tells it', () => {
    // As Capacitor's native bridge sends them: a plain event on window with the height on it.
    const plugin = (name: string, keyboardHeight?: number) =>
      window.dispatchEvent(Object.assign(new Event(name), keyboardHeight === undefined ? {} : { keyboardHeight }));
    const page = (innerHeight: number, innerWidth = 390) => {
      vi.stubGlobal('innerHeight', innerHeight);
      vi.stubGlobal('innerWidth', innerWidth);
      resize({ height: innerHeight });
    };

    it('lifts the panel above the keyboard, keeps the field in view, and goes back down', () => {
      widget.open();
      const field = panel().querySelector<HTMLElement>('[data-role="description"]')!;
      field.focus();
      field.scrollIntoView = vi.fn();
      plugin('keyboardWillShow', 336);
      expect(room()).toEqual({ tight: true, lift: true, inset: '336px' });
      expect(field.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
      plugin('keyboardDidShow', 336);
      expect(room().inset).toBe('336px');
      plugin('keyboardWillHide');
      expect(room()).toEqual({ tight: false, lift: false, inset: '0px' });
    });

    it.each([
      ['before', () => { page(508); plugin('keyboardWillShow', 336); }],
      ['after', () => { plugin('keyboardWillShow', 336); page(508); }],
      ['in part before', () => { page(556); plugin('keyboardWillShow', 336); }],
    ])('counts the keyboard once when Android makes the page lower %s the event', (_when, show) => {
      widget.open();
      show();
      expect(room()).toMatchObject({ lift: false, inset: '0px' });
      plugin('keyboardDidShow', 336);
      expect(room()).toMatchObject({ lift: false, inset: '0px' });
      plugin('keyboardWillHide');
      plugin('keyboardDidHide');
      page(844);
      expect(room()).toEqual({ tight: false, lift: false, inset: '0px' });
    });

    it('lifts by the rest when the page got only part of the room', () => {
      widget.open();
      page(744);
      plugin('keyboardWillShow', 336);
      expect(room().inset).toBe('236px');
    });

    it('counts it once when visualViewport sees the same keyboard', () => {
      widget.open();
      resize({ height: 508 });
      plugin('keyboardWillShow', 336);
      expect(room().inset).toBe('336px');
    });

    it('a turned phone is measured anew', () => {
      widget.open();
      page(390, 844);
      plugin('keyboardWillShow', 200);
      expect(room().inset).toBe('200px');
    });

    it('stops listening when the panel closes', () => {
      const add = vi.spyOn(window, 'addEventListener');
      const remove = vi.spyOn(window, 'removeEventListener');
      const keyboard = (spy: typeof add | typeof remove) =>
        spy.mock.calls.filter(([name]) => String(name).startsWith('keyboard')).map(([name, fn]) => [name, fn]);
      widget.open();
      expect(keyboard(add).map(([name]) => name)).toEqual(['keyboardWillShow', 'keyboardWillHide']);
      widget.close();
      expect(keyboard(remove)).toEqual(keyboard(add));
      add.mockRestore();
      remove.mockRestore();
    });
  });

  it('pinch zoom is not a keyboard', () => {
    widget.open();
    resize({ height: 422, scale: 2, offsetTop: 200 });
    expect(room()).toEqual({ tight: false, lift: false, inset: '0px' });
  });
});
