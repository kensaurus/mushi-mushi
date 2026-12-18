/**
 * FILE: apps/admin/src/lib/useWideBody.ts
 * PURPOSE: Whether an element is at least this many rem wide. For a page that puts a panel beside its
 *          list only when there is room, and does something else on a click when there is not: CSS alone
 *          would mount both. Null until measured, so neither mounts for one frame. It measures the element, not the window, because the sidebar folds.
 */

import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

export function useWideBody<T extends HTMLElement>(rem: number): [RefObject<T | null>, boolean | null] {
  const ref = useRef<T | null>(null)
  const [wide, setWide] = useState<boolean | null>(null)
  // A layout effect, so the first painted frame already has the right shape.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setWide(el.getBoundingClientRect().width >= rem * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16))
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [rem])
  return [ref, wide]
}
