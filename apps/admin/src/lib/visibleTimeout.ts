/**
 * FILE: apps/admin/src/lib/visibleTimeout.ts
 * PURPOSE: A setTimeout for a poll that chains its own next tick (MB-089).
 *
 * A live run the person is watching may poll every 10 s, but only while the tab is visible.
 * When the timer fires in a hidden tab, the callback waits until the tab is visible again and
 * runs then, so a hidden tab makes no reads and a returning one resumes at once. Cancel with
 * clearVisibleTimeout, which removes both the timer and the visibility listener.
 */

export interface VisibleTimeout {
  cancel: () => void
}

function hidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

/** Run `fn` after `ms`, or as soon as the tab is visible again if it is hidden by then. */
export function visibleTimeout(fn: () => void, ms: number): VisibleTimeout {
  let done = false
  let onVisible: (() => void) | null = null
  const run = () => {
    if (done) return
    done = true
    if (onVisible) document.removeEventListener('visibilitychange', onVisible)
    fn()
  }
  const timer = setTimeout(() => {
    if (!hidden()) return run()
    onVisible = () => {
      if (!hidden()) run()
    }
    document.addEventListener('visibilitychange', onVisible)
  }, ms)
  return {
    cancel: () => {
      done = true
      clearTimeout(timer)
      if (onVisible) document.removeEventListener('visibilitychange', onVisible)
    },
  }
}

/** Cancel a visibleTimeout; a null handle is ignored. */
export function clearVisibleTimeout(t: VisibleTimeout | null | undefined): void {
  t?.cancel()
}
