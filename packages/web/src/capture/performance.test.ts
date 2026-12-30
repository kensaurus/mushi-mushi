/**
 * FILE: packages/web/src/capture/performance.test.ts
 * PURPOSE: Unit tests for the SDK's PerformanceObserver-based capture
 *          surface — primarily the new INP path (Google Core Web Vital
 *          since March 2024), plus the existing FCP/LCP/CLS/longTask
 *          observers. The tests fake `PerformanceObserver` so they can
 *          run in jsdom (which doesn't ship one) and synthesise event
 *          entries to assert INP attribution math.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPerformanceCapture, visitVitals } from './performance.js';

interface FakeObserverInstance {
  callback: PerformanceObserverCallback;
  options: PerformanceObserverInit | undefined;
  emit(entries: PerformanceEntry[]): void;
  disconnected: boolean;
}

let observers: FakeObserverInstance[] = [];

beforeEach(() => {
  observers = [];

  // jsdom doesn't ship PerformanceObserver — install a fake that records
  // every observe() call so tests can synthesise the entry types each
  // observer was registered for.
  class FakePerformanceObserver implements PerformanceObserver {
    private cb: PerformanceObserverCallback;

    constructor(cb: PerformanceObserverCallback) {
      this.cb = cb;
    }

    observe(opts?: PerformanceObserverInit): void {
      const instance: FakeObserverInstance = {
        callback: this.cb,
        options: opts,
        emit: (entries) => {
          this.cb(
            { getEntries: () => entries } as PerformanceObserverEntryList,
            this,
            { droppedEntriesCount: 0 } as PerformanceObserverCallbackOptions,
          );
        },
        disconnected: false,
      };
      observers.push(instance);
    }

    disconnect(): void {
      const idx = observers.findIndex(o => o.callback === this.cb);
      if (idx >= 0) observers[idx]!.disconnected = true;
    }

    takeRecords(): PerformanceEntryList {
      return [];
    }
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (globalThis as any).PerformanceObserver = FakePerformanceObserver;
});

afterEach(() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  delete (globalThis as any).PerformanceObserver;
  vi.restoreAllMocks();
});

function findObserverFor(type: string): FakeObserverInstance {
  const obs = observers.find(o => o.options?.type === type);
  if (!obs) throw new Error(`No observer registered for type "${type}". Saw: ${observers.map(o => o.options?.type).join(', ')}`);
  return obs;
}

function makeEventTiming(opts: {
  interactionId: number;
  duration: number;
  startTime?: number;
  processingStart?: number;
  processingEnd?: number;
  name?: string;
  target?: Element | null;
}): PerformanceEventTiming {
  const startTime = opts.startTime ?? 1000;
  const processingStart = opts.processingStart ?? startTime + 5;
  const processingEnd = opts.processingEnd ?? processingStart + 30;
  return {
    name: opts.name ?? 'pointerdown',
    entryType: 'event',
    startTime,
    duration: opts.duration,
    processingStart,
    processingEnd,
    interactionId: opts.interactionId,
    target: opts.target ?? null,
    cancelable: true,
    toJSON: () => ({}),
  } as unknown as PerformanceEventTiming;
}

describe('createPerformanceCapture — INP', () => {
  it('registers an event-timing observer with durationThreshold 40ms (web-vitals spec)', () => {
    createPerformanceCapture();
    const evt = findObserverFor('event');
    expect(evt.options).toMatchObject({
      type: 'event',
      durationThreshold: 40,
      buffered: true,
    });
  });

  it('records the worst observed interaction as INP', () => {
    const cap = createPerformanceCapture();
    const evt = findObserverFor('event');

    evt.emit([
      makeEventTiming({ interactionId: 1, duration: 60 }),
      makeEventTiming({ interactionId: 2, duration: 220 }),
      makeEventTiming({ interactionId: 3, duration: 90 }),
    ]);

    expect(cap.getMetrics().inp).toBe(220);
  });

  // web.dev/articles/inp: "we ignore one highest interaction for every 50 interactions".
  describe('over a long visit', () => {
    afterEach(() => { Reflect.deleteProperty(performance, 'interactionCount'); });
    const counted = (n: number) => Object.defineProperty(performance, 'interactionCount', { configurable: true, value: n });
    const taps = [900, 800, 700, 60].map((duration, i) => makeEventTiming({ interactionId: 7 * (i + 1), duration, name: `tap-${duration}` }));

    it.each([[49, 900], [50, 800], [149, 700], [5_000, 60]])('%i taps: %i ms', (n, inp) => {
      const cap = createPerformanceCapture();
      findObserverFor('event').emit(taps);
      counted(n);
      expect(cap.getMetrics()).toMatchObject({ inp, inpAttribution: { eventType: `tap-${inp}` } });
    });

    it('a browser that does not count the taps (Chrome before 144): the slowest', () => {
      const cap = createPerformanceCapture();
      findObserverFor('event').emit(taps);
      expect(cap.getMetrics().inp).toBe(900);
    });

    it('the parts of one tap count once, and only the ten longest are kept', () => {
      const cap = createPerformanceCapture();
      const evt = findObserverFor('event');
      evt.emit([300, 500, 400].map((duration) => makeEventTiming({ interactionId: 7, duration })));
      evt.emit(Array.from({ length: 20 }, (_, i) => makeEventTiming({ interactionId: 14 + 7 * i, duration: 100 + i })));
      counted(50);
      expect(cap.getMetrics().inp).toBe(119);
      counted(5_000);
      expect(cap.getMetrics().inp).toBe(111);
    });
  });

  it('a browser without the performance API: nothing is measured, and nothing throws', () => {
    vi.stubGlobal('performance', undefined);
    try {
      const cap = createPerformanceCapture();
      expect(cap.getMetrics()).toEqual({});
      expect(visitVitals({ lcp: 1200 })).toMatchObject({ lcp_ms: 1200 });
      const thrown = vi.fn((e: ErrorEvent) => e.preventDefault());
      window.addEventListener('error', thrown);
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      window.removeEventListener('error', thrown);
      expect(thrown).not.toHaveBeenCalled();
      cap.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // A phone that slept, or another tab in front: that wait is not the page's.
  it.each(['event', 'first-input'])('leaves out an answer during which the page was hidden (%s)', (type) => {
    const cap = createPerformanceCapture();
    const now = vi.spyOn(performance, 'now').mockReturnValue(5_000);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    now.mockRestore();
    const observer = findObserverFor(type);
    observer.emit([makeEventTiming({ interactionId: 7, startTime: 4_900, duration: 600_000 })]);
    expect(cap.getMetrics().inp).toBeUndefined();
    observer.emit([makeEventTiming({ interactionId: 14, startTime: 4_000, duration: 120 })]);
    observer.emit([makeEventTiming({ interactionId: 21, startTime: 700_000, duration: 80 })]);
    expect(cap.getMetrics().inp).toBe(120);
  });

  it('a first tap under the threshold is an INP too, and the event for the same tap does not count twice', () => {
    const cap = createPerformanceCapture();
    findObserverFor('first-input').emit([makeEventTiming({ interactionId: 7, duration: 16 })]);
    expect(cap.getMetrics().inp).toBe(16);
    findObserverFor('event').emit([makeEventTiming({ interactionId: 7, duration: 48 })]);
    expect(cap.getMetrics().inp).toBe(48);
  });

  it('attaches attribution (event type, target selector, sub-phase timings)', () => {
    const cap = createPerformanceCapture();
    const evt = findObserverFor('event');

    // Fake DOM target so describeElement can build a selector.
    const fakeTarget = {
      tagName: 'BUTTON',
      id: 'submit',
      classList: { length: 1, 0: 'primary', item: (i: number) => i === 0 ? 'primary' : null },
    } as unknown as Element;
    // Make classList[0] indexable (DOMTokenList semantics in jsdom are partial).
    Object.defineProperty(fakeTarget.classList, '0', { value: 'primary', enumerable: true });

    evt.emit([
      makeEventTiming({
        interactionId: 1,
        duration: 1200,
        startTime: 1000,
        processingStart: 1010,
        processingEnd: 1900,
        name: 'pointerdown',
        target: fakeTarget,
      }),
    ]);

    const metrics = cap.getMetrics();
    expect(metrics.inp).toBe(1200);
    expect(metrics.inpAttribution).toMatchObject({
      eventType: 'pointerdown',
      targetSelector: 'button#submit.primary',
      inputDelay: 10,
      processingDuration: 890,
      presentationDelay: 1000 + 1200 - 1900, // 300
    });
  });

  it('ignores entries without an interactionId (per the spec)', () => {
    const cap = createPerformanceCapture();
    const evt = findObserverFor('event');

    evt.emit([makeEventTiming({ interactionId: 0, duration: 9999 })]);
    expect(cap.getMetrics().inp).toBeUndefined();
  });

  it('FID fallback fires on browsers without event-timing support', () => {
    const cap = createPerformanceCapture();
    // Find the first-input observer (always registered as a fallback).
    const fid = findObserverFor('first-input');

    fid.emit([makeEventTiming({ interactionId: 1, duration: 80, startTime: 1000, processingStart: 1042 })]);
    expect(cap.getMetrics().fid).toBe(42);
  });

  it('destroy() disconnects every registered observer', () => {
    const cap = createPerformanceCapture();
    const before = observers.length;
    cap.destroy();
    const disconnectedCount = observers.filter(o => o.disconnected).length;
    expect(disconnectedCount).toBe(before);
  });
});

// Promise N2 reads ordinary visits (2026-12-17): these numbers go with the session requests.
describe('visitVitals', () => {
  const shift = (startTime: number, value: number, hadRecentInput = false) => ({ entryType: 'layout-shift', name: '', startTime, value, hadRecentInput }) as unknown as PerformanceEntry;

  function supported(types: string[]) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (globalThis as any).PerformanceObserver.supportedEntryTypes = types;
  }

  function hiddenAt(...times: number[]) {
    const entries = times.map((startTime) => ({ entryType: 'visibility-state', name: 'hidden', startTime }));
    Object.defineProperty(performance, 'getEntriesByType', { configurable: true, value: (type: string) => (type === 'visibility-state' ? entries : []) });
  }

  afterEach(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (performance as any).getEntriesByType;
  });

  it('counts the worst burst of shifts, not the sum over a long visit', () => {
    const cap = createPerformanceCapture();
    const cls = findObserverFor('layout-shift');
    cls.emit([shift(300, 0.05), shift(900, 0.05)]);
    for (let i = 1; i <= 20; i++) cls.emit([shift(i * 10_000, 0.04)]);
    cls.emit([shift(300_000, 0.9, true)]);
    expect(cap.getMetrics().cls).toBeCloseTo(0.1);
  });

  it('ends a burst after 5 seconds even when shifts keep coming', () => {
    const cap = createPerformanceCapture();
    const cls = findObserverFor('layout-shift');
    for (let t = 0; t <= 10_000; t += 500) cls.emit([shift(t, 0.01)]);
    expect(cap.getMetrics().cls).toBeCloseTo(0.11);
  });

  it('is a measured 0 for a page that never shifted, and nothing where the browser cannot tell', () => {
    supported(['layout-shift']);
    expect(visitVitals({}).cls).toBe(0);
    supported([]);
    expect(visitVitals({}).cls).toBeUndefined();
  });

  it('takes the first input when every answer was under the event threshold, so fast pages count too', () => {
    const cap = createPerformanceCapture();
    findObserverFor('first-input').emit([makeEventTiming({ interactionId: 1, duration: 16 })]);
    expect(cap.getMetrics().inp).toBe(16);
    findObserverFor('event').emit([makeEventTiming({ interactionId: 2, duration: 220 })]);
    expect(cap.getMetrics()).toMatchObject({ inp: 220, inpAttribution: { eventType: 'pointerdown' } });
  });

  it('leaves out the load time of a page that was in the background before it painted', () => {
    hiddenAt(0);
    expect(visitVitals({ lcp: 90_000, inp: 48 })).toMatchObject({ lcp_ms: undefined, inp_ms: 48 });
    hiddenAt(5_000);
    expect(visitVitals({ lcp: 1_234.6 }).lcp_ms).toBe(1235);
  });

  it('sends three rounded numbers and nothing else', () => {
    expect(Object.keys(visitVitals({ lcp: 1, cls: 0.12345, inp: 2.4, inpAttribution: { targetSelector: '#secret' } as never })).sort()).toEqual(['cls', 'inp_ms', 'lcp_ms']);
    expect(visitVitals({ cls: 0.12345 }).cls).toBe(0.123);
  });

  it('never throws in a browser without PerformanceObserver', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (globalThis as any).PerformanceObserver;
    expect(visitVitals({})).toEqual({ lcp_ms: undefined, cls: undefined, inp_ms: undefined });
  });
});
