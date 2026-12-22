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

  it('pinch zoom is not a keyboard', () => {
    widget.open();
    resize({ height: 422, scale: 2, offsetTop: 200 });
    expect(room()).toEqual({ tight: false, lift: false, inset: '0px' });
  });
});
