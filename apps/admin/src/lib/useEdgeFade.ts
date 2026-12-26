/**
 * FILE: apps/admin/src/lib/useEdgeFade.ts
 * PURPOSE: The one overflow behaviour for a horizontal strip (tab strips, section bars, lanes):
 *          a fade at each edge that has more past it, and the chosen tab brought into the strip's
 *          view. Tab strips also draw an arrow over a faded edge (components/ui/StripScrollCue).
 *
 *          History: fresh-eyes 2026-11-18 cut tabs on a phone ("Digest", "Weekly insi…") → a
 *          right fade. Walk r9 (2026-12-11): at 390 px the fade alone read as a word cut off
 *          ("Progres", "Settin", "User activit"), so tab strips now show an arrow too, and a
 *          strip scrolled to its chosen tab fades and marks its left edge as well.
 *
 *   const fade = useEdgeFade<HTMLUListElement>(tabs.length, { selected: activeId })
 *   <StripScrollFrame fade={fade}>
 *     <ul ref={fade.ref} className={`overflow-x-auto ${fade.className}`}>…</ul>
 *   </StripScrollFrame>
 */

import { useCallback, useEffect, useRef, useState } from 'react'

// Whole literals, so Tailwind finds them. 2rem: the width of the arrow that sits over the fade.
const FADE_RIGHT = '[mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)]'
const FADE_LEFT = '[mask-image:linear-gradient(to_right,transparent,black_2rem)]'
const FADE_BOTH = '[mask-image:linear-gradient(to_right,transparent,black_2rem,black_calc(100%-2rem),transparent)]'

/** The mask for a strip with more past its left (`less`) and/or right (`more`) edge. @internal Exported for tests only. */
export function edgeFadeClass(less: boolean, more: boolean): string {
  if (less && more) return FADE_BOTH
  if (more) return FADE_RIGHT
  if (less) return FADE_LEFT
  return ''
}

export interface EdgeFade<T extends HTMLElement> {
  ref: React.RefObject<T | null>
  /** More of the strip sits past its right edge. */
  more: boolean
  /** The strip is scrolled: part of it sits past its left edge. */
  less: boolean
  className: string
  /** Scrolls the strip most of its own width left (-1) or right (1). */
  page: (dir: -1 | 1) => void
}

/** The width of the edge arrow and its fade (`w-8`, 2rem at the console's 16 px root). */
const ARROW_PX = 32

/**
 * Moves `strip` so `item` is inside it and clear of the edge arrows: a tab scrolled only to the
 * edge itself sat half under the arrow ("Unusual spik"). At either end of the strip there is no
 * arrow, so the first and last tab go right to the edge. Only the strip scrolls, never the page.
 */
function scrollItemIntoStrip(strip: HTMLElement, item: HTMLElement) {
  const s = strip.getBoundingClientRect()
  const t = item.getBoundingClientRect()
  let to = strip.scrollLeft
  if (t.right > s.right - ARROW_PX) to += t.right - s.right + ARROW_PX
  // Last, so a tab wider than the strip shows its start.
  const left = t.left - (to - strip.scrollLeft)
  if (left < s.left + ARROW_PX) to += left - s.left - ARROW_PX
  to = Math.max(0, Math.min(to, strip.scrollWidth - strip.clientWidth))
  if (Math.abs(to - strip.scrollLeft) > 1) strip.scrollLeft = to
}

export function useEdgeFade<T extends HTMLElement>(
  dep: unknown = null,
  opts: {
    /**
     * The chosen tab's id: when it changes, the tab marked `aria-selected="true"` (or a segment
     * marked `aria-checked="true"`) is brought into the strip's view. A link to `?view=holds` opened
     * with the chosen tab off screen. A strip given `selected` also marks its left edge once
     * scrolled (it can open scrolled to its chosen tab); one without (the Explore lanes) marks only
     * the right edge.
     */
    selected?: unknown
  } = {},
): EdgeFade<T> {
  const ref = useRef<T | null>(null)
  const [more, setMore] = useState(false)
  const [less, setLess] = useState(false)
  const track = 'selected' in opts
  const { selected } = opts
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => {
      setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 2)
      setLess(el.scrollLeft > 2)
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    ro?.observe(el)
    return () => {
      el.removeEventListener('scroll', update)
      ro?.disconnect()
    }
  }, [dep])
  useEffect(() => {
    const el = ref.current
    if (!track || !el) return
    const item = el.querySelector<HTMLElement>('[aria-selected="true"], [aria-checked="true"]')
    if (!item) return
    const show = () => {
      scrollItemIntoStrip(el, item)
      setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 2)
      setLess(el.scrollLeft > 2)
    }
    show()
    if (typeof ResizeObserver === 'undefined') return
    // The font and the tabs' counts arrive after the first paint and make the tabs wider, which
    // pushed the chosen one back under the edge. Follow them until the person moves the strip.
    const ro = new ResizeObserver(show)
    ro.observe(el)
    for (const tab of el.children) ro.observe(tab)
    const stop = () => ro.disconnect()
    const byHand = ['wheel', 'touchmove', 'pointerdown'] as const
    // The frame also holds the arrows, so a press on one counts.
    const frame = el.parentElement ?? el
    for (const type of byHand) frame.addEventListener(type, stop, { passive: true })
    return () => {
      stop()
      for (const type of byHand) frame.removeEventListener(type, stop)
    }
  }, [track, selected, dep])
  const page = useCallback((dir: -1 | 1) => {
    const el = ref.current
    if (!el) return
    const by = Math.max(80, Math.round(el.clientWidth * 0.7)) * dir
    if (typeof el.scrollBy === 'function') el.scrollBy({ left: by, behavior: 'smooth' })
    else el.scrollLeft += by
  }, [])
  const left = track && less
  return { ref, more, less: left, className: edgeFadeClass(left, more), page }
}
