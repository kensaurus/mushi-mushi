/**
 * FILE: apps/admin/src/components/command-palette/useSearchPanel.ts
 * PURPOSE: The search panel as a window of its own: Tab stays inside it, closing it gives the focus back, and on
 *          a phone it is as tall as what the keyboard leaves free, so no result hides behind the keys.
 */

import { useEffect, useState, type CSSProperties, type RefObject } from 'react'
import { takeOpener } from '../../lib/useCommandPalette'

/** Keep Tab inside `panel`, and return the focus to where it was unless something else took it. */
export function usePanelFocus(open: boolean, panel: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!open) return
    const onTab = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !panel.current) return
      const stops = [...panel.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input, textarea, [tabindex="0"]')]
      if (stops.length === 0) return
      const at = stops.indexOf(document.activeElement as HTMLElement)
      const next = e.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : at === stops.length - 1 ? 0 : at + 1
      if (at !== -1 && next === (e.shiftKey ? at - 1 : at + 1)) return
      e.preventDefault()
      stops[next]!.focus()
    }
    document.addEventListener('keydown', onTab)
    return () => {
      document.removeEventListener('keydown', onTab)
      const back = takeOpener()
      // The panel leaves after this. If a page or dialog has the focus by then, it keeps it.
      setTimeout(() => {
        const now = document.activeElement
        if (back?.isConnected && (now === null || now === document.body || panel.current?.contains(now))) back.focus()
      }, 0)
    }
  }, [open, panel])
}

/** The part of a phone's screen above its keyboard, or undefined off a phone and where the browser cannot say. */
export function useAboveKeyboard(on: boolean): CSSProperties | undefined {
  const [box, setBox] = useState<{ height: number; top: number } | null>(null)
  useEffect(() => {
    const seen = window.visualViewport
    if (!on || !seen) return
    const read = () => setBox({ height: Math.round(seen.height), top: Math.round(seen.offsetTop) })
    read()
    seen.addEventListener('resize', read)
    seen.addEventListener('scroll', read)
    return () => {
      seen.removeEventListener('resize', read)
      seen.removeEventListener('scroll', read)
      setBox(null)
    }
  }, [on])
  return box ? { height: box.height, marginTop: box.top } : undefined
}
