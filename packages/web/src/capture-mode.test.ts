/**
 * FILE: packages/web/src/capture-mode.test.ts
 * PURPOSE: The capture switch (R1, owner's re-check 2026-12-01: Mushi's own
 *          "Send feedback" sheet was in three pictures of a website check,
 *          and the review blamed the app for it). In capture mode the widget
 *          is hidden and never opens.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { CAPTURE_STORAGE_KEY, readCaptureMode } from './capture-mode';
import { MushiWidget, type WidgetCallbacks } from './widget';

const store = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

describe('readCaptureMode', () => {
  it('is on for the window flag, the tab flag or a monitor address, and remembers it for the tab', () => {
    const s = store();
    expect(readCaptureMode({ __MUSHI_CAPTURE__: true, sessionStorage: s })).toBe(true);
    expect(s.m.get(CAPTURE_STORAGE_KEY)).toBe('1');
    // The app's next page in that tab is still a capture.
    expect(readCaptureMode({ sessionStorage: s, location: { search: '' } })).toBe(true);
    expect(readCaptureMode({ sessionStorage: store(), location: { search: '?lang=en&mushi_monitor=qa' } })).toBe(true);
  });

  it('is off for a person, and when storage throws', () => {
    expect(readCaptureMode({ sessionStorage: store(), location: { search: '?tab=1' } })).toBe(false);
    const throwing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(readCaptureMode({ sessionStorage: throwing, location: { search: '' } })).toBe(false);
    expect(readCaptureMode({ __MUSHI_CAPTURE__: true, sessionStorage: throwing })).toBe(true);
    expect(readCaptureMode(undefined)).toBe(false);
  });
});

describe('the widget in capture mode', () => {
  const callbacks: WidgetCallbacks = { onSubmit: () => {}, onOpen: () => {}, onClose: () => {}, onScreenshotRequest: () => {} };
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('is hidden and never opens, and closes a sheet that was open', () => {
    const w = new MushiWidget({}, callbacks);
    w.mount();
    w.open();
    expect((w as unknown as { isOpen: boolean }).isOpen).toBe(true);
    w.setCaptureMode(true);
    expect((w as unknown as { isOpen: boolean }).isOpen).toBe(false);
    w.open();
    expect((w as unknown as { isOpen: boolean }).isOpen).toBe(false);
    expect(document.getElementById('mushi-mushi-widget')!.style.display).toBe('none');
  });
});
