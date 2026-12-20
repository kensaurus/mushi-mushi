import type { MushiPerformanceMetrics, MushiSessionEventPayload } from '@mushi-mushi/core';

export interface PerformanceCapture {
  getMetrics(): MushiPerformanceMetrics;
  destroy(): void;
}

/**
 * INP `durationThreshold` recommended by the spec — interactions shorter
 * than this are below human perception and inflate noise. 40 ms is the
 * official web-vitals default.
 */
const INP_DURATION_THRESHOLD_MS = 40;

/**
 * Build a stable, short selector for an element so the triage UI can
 * surface "the slow click was on <button.checkout>" rather than just
 * "1200 ms INP". Mirrors the web-vitals attribution-build heuristic
 * (tag + #id + .firstClass). Does not read `value`, `aria-label`, or
 * text content; however `el.id` and `el.classList` can contain
 * application-defined identifiers (e.g. `user-123`, `order-456`).
 * Keep this in mind when reviewing collected reports for PII exposure.
 */
function describeElement(target: EventTarget | null | undefined): string | undefined {
  if (!target || !(target as Element).tagName) return undefined;
  const el = target as Element;
  const tag = el.tagName.toLowerCase();
  const id = el.id ? `#${el.id}` : '';
  const cls = el.classList && el.classList.length > 0 ? `.${el.classList[0]}` : '';
  return `${tag}${id}${cls}`;
}

/**
 * The page's load, jumps and slowest answer to a tap for its session (promise N2): three numbers,
 * no element, address or text. A page that never shifted is a measured 0 where the browser can
 * tell. A page first opened in a background tab has no load time: it painted when someone looked.
 */
export function visitVitals(m: MushiPerformanceMetrics): Partial<MushiSessionEventPayload> {
  const { lcp, inp, cls = globalThis.PerformanceObserver?.supportedEntryTypes?.includes('layout-shift') ? 0 : undefined } = m;
  const hidden = performance.getEntriesByType?.('visibility-state')?.some((e) => e.name === 'hidden' && e.startTime < lcp!);
  return {
    lcp_ms: lcp === undefined || hidden ? undefined : Math.round(lcp),
    cls: cls === undefined ? cls : Math.round(cls * 1000) / 1000,
    inp_ms: inp === undefined ? inp : Math.round(inp),
  };
}

export function createPerformanceCapture(): PerformanceCapture {
  const metrics: MushiPerformanceMetrics = {};
  const observers: PerformanceObserver[] = [];

  /** Call `each` with every entry of one kind. A browser without that kind measures nothing. */
  function watch<T extends PerformanceEntry>(type: string, each: (entry: T) => void, options?: PerformanceObserverInit): void {
    try {
      const observer = new PerformanceObserver((list) => (list.getEntries() as T[]).forEach(each));
      observer.observe({ type, buffered: true, ...options });
      observers.push(observer);
    } catch {
      // PerformanceObserver or this entry type is not supported (Safari < 16.4 has no event timing).
    }
  }

  watch('paint', (entry) => {
    if (entry.name === 'first-contentful-paint') metrics.fcp = entry.startTime;
  });

  watch('largest-contentful-paint', (entry) => {
    metrics.lcp = entry.startTime;
  });

  // The worst burst of shifts, as Web Vitals counts CLS: shifts under 1 s apart, 5 s at most.
  // A plain sum grew for as long as a tab stayed open.
  let burst = 0;
  let first = 0;
  let last = -Infinity;
  watch<PerformanceEntry & { hadRecentInput?: boolean; value?: number }>('layout-shift', (entry) => {
    if (entry.hadRecentInput) return;
    const at = entry.startTime;
    if (at - last > 1000 || at - first > 5000) {
      burst = 0;
      first = at;
    }
    last = at;
    burst += entry.value ?? 0;
    metrics.cls = Math.max(metrics.cls ?? 0, burst);
  });

  watch('longtask', () => {
    metrics.longTasks = (metrics.longTasks ?? 0) + 1;
  });

  // ---------------------------------------------------------------
  // Interaction to Next Paint (INP) — a Google Core Web Vital since
  // March 2024 (replaced First Input Delay). We track the worst
  // observed interaction since SDK init and attach lightweight
  // attribution (event type, target selector, sub-phase timings) so
  // the report reads "1200ms click on <button.checkout>" rather than
  // a bare number. For sites with very few interactions (typical
  // bug-report sessions: 1–10 clicks) the longest interaction IS the
  // INP per the spec's rule. Extending to a full buffer would add
  // ~2KB for negligible accuracy on this workload.
  // SOURCE: https://web.dev/articles/inp
  // ---------------------------------------------------------------
  watch<PerformanceEventTiming>('event', (entry) => {
    if (!entry.interactionId || entry.duration <= (metrics.inp ?? 0)) return;
    metrics.inp = entry.duration;
    // Sub-phase timings let consumers pinpoint whether INP was
    // dominated by input delay (e.g. a long task on the main
    // thread blocking the input), processing (slow handler), or
    // presentation (heavy paint). The web-vitals attribution
    // build computes these the same way.
    metrics.inpAttribution = {
      eventType: entry.name,
      targetSelector: describeElement(entry.target),
      inputDelay: Math.max(0, entry.processingStart - entry.startTime),
      processingDuration: Math.max(0, entry.processingEnd - entry.processingStart),
      presentationDelay: Math.max(0, entry.startTime + entry.duration - entry.processingEnd),
    };
    // `durationThreshold` filters out fast (< 40 ms) interactions that sit below human perception.
  }, { durationThreshold: INP_DURATION_THRESHOLD_MS } as PerformanceObserverInit);

  // first-input fires once: FID for browsers without event timing. It is also an INP: the event
  // observer skips answers under its threshold, so without this only slow pages would have one
  // (web-vitals feeds it the first input too).
  watch<PerformanceEventTiming>('first-input', (entry) => {
    metrics.fid ??= entry.processingStart - entry.startTime;
    metrics.inp ??= entry.duration;
  });

  // Navigation timing for TTFB
  try {
    const [nav] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    if (nav) metrics.ttfb = nav.responseStart - nav.requestStart;
  } catch {
    // navigation timing not available
  }

  return {
    getMetrics() {
      return { ...metrics };
    },
    destroy() {
      for (const obs of observers) {
        obs.disconnect();
      }
      observers.length = 0;
    },
  };
}
