/**
 * FILE: apps/admin/src/lib/useKeptScroll.ts
 * PURPOSE: A page or a bug opens at its top, and Back or Forward returns to where you read. The console
 *          scrolls inside <main>, so the browser does neither: a page opened from halfway down another
 *          one started halfway down too, and Back landed on the other page's place (walk of 2027-01-02).
 */
import { useLayoutEffect, useRef, type RefObject } from 'react'
import { useNavigationType } from 'react-router-dom'

const FOLLOW_MS = 8000

/** Where each page and bug was read to, for this visit. */
const readTo = new Map<string, number>()

/** `hash`: the address names a place itself (useScrollToHash goes there). */
export function useKeptScroll(ref: RefObject<HTMLElement | null>, id: string, hash = '') {
  const back = useNavigationType() === 'POP'
  const now = useRef({ back, hash })
  now.current = { back, hash }
  // Before the other effects: a scroll to a `#place` comes after this one.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const goal = now.current.back && !now.current.hash ? (readTo.get(id) ?? 0) : 0
    el.scrollTop = goal
    // The words load after the page: follow until the place exists, the person scrolls, or FOLLOW_MS are over.
    let waiting = goal > 0
    const stop = () => { waiting = false }
    const grow = goal > 0 && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      if (!waiting) return
      el.scrollTop = goal
      if (Math.abs(el.scrollTop - goal) < 2) stop()
    }) : null
    for (const child of el.children) grow?.observe(child)
    const onScroll = () => { if (!waiting) readTo.set(id, el.scrollTop) }
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('wheel', stop, { passive: true })
    el.addEventListener('pointerdown', stop, { passive: true })
    el.addEventListener('keydown', stop)
    const timer = setTimeout(stop, FOLLOW_MS)
    return () => {
      clearTimeout(timer)
      grow?.disconnect()
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('wheel', stop)
      el.removeEventListener('pointerdown', stop)
      el.removeEventListener('keydown', stop)
    }
  }, [ref, id])
}
