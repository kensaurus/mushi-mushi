/**
 * FILE: apps/admin/src/lib/pageHeadSlot.tsx
 * PURPOSE: One bar over every page. The frame's top bar has a place for the page's own head (its views and
 *          its actions), and the page's PageHeaderBar draws itself there. Two bars said the same name one
 *          above the other (2026-12-25). Without a place (a phone, focus mode, a page in a test) the head
 *          stays in the page. One head at a time: a second one on the same page stays where it is written.
 *          A head that does not fit beside the page's name takes the bar's next line, so no view hides behind an
 *          arrow while there is room (useHeadLines).
 */

import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'

interface Slot {
  el: HTMLElement | null
  claimant: string | null
  claim: (id: string) => void
  release: (id: string) => void
}

const PageHeadSlotContext = createContext<Slot | null>(null)

/** Around the page. `el` is the place in the top bar, null while there is none. */
export function PageHeadSlotProvider({ el, children }: { el: HTMLElement | null; children: ReactNode }) {
  const [claimant, setClaimant] = useState<string | null>(null)
  const claim = useCallback((id: string) => setClaimant((cur) => cur ?? id), [])
  const release = useCallback((id: string) => setClaimant((cur) => (cur === id ? null : cur)), [])
  const slot = useMemo(() => ({ el, claimant, claim, release }), [el, claimant, claim, release])
  return <PageHeadSlotContext.Provider value={slot}>{children}</PageHeadSlotContext.Provider>
}

/** The place in the top bar when this head is the one that stands there, else null. `wants` false gives it back. */
export function usePageHeadSlot(wants: boolean): HTMLElement | null {
  const slot = useContext(PageHeadSlotContext)
  const id = useId()
  const claim = slot?.claim
  const release = slot?.release
  // Before paint, so the head never shows in the page first.
  useLayoutEffect(() => {
    if (!wants || !claim || !release) return
    claim(id)
    return () => release(id)
  }, [wants, claim, release, id])
  return wants && slot?.claimant === id ? slot.el : null
}

/** The px between the name, the views, the page's tools and the frame's own. */
const GAP = 12

/**
 * Where a page's head stands.
 * `one`: beside the name. `two`: views and tools on the next line. `up`: the tools beside the name, and the
 * whole next line for the views. `stack`: a line for the tools and one for the views, so neither is cut.
 * `tight`: the views need their icons' room, to stay on the one line or, even so, on their own.
 */
export interface HeadLines { mode: 'one' | 'two' | 'up' | 'stack'; tight: boolean }

/** @internal Exported for tests. All in px; `icons` is what the views would save without their icons. */
export function headLines(w: { row: number; name: number; views: number; icons: number; tools: number; frame: number }): HeadLines {
  const line = (...parts: number[]) => parts.filter((p) => p > 0).reduce((n, p, i) => n + p + (i ? GAP : 0), 0)
  if (w.row <= 0 || line(w.name, w.views, w.tools, w.frame) <= w.row) return { mode: 'one', tight: false }
  // Without the views' icons all of it may still stand on one line, and the page under it stays where it is.
  if (w.icons > 0 && line(w.name, w.views - w.icons, w.tools, w.frame) <= w.row) return { mode: 'one', tight: true }
  if (line(w.views, w.tools) <= w.row) return { mode: 'two', tight: false }
  const up = line(w.name, w.tools, w.frame) <= w.row
  return { mode: up ? 'up' : 'stack', tight: w.views > w.row && w.icons > 0 }
}

const across = (el: Element | null | undefined) => {
  const first = el?.firstElementChild?.getBoundingClientRect()
  const last = el?.lastElementChild?.getBoundingClientRect()
  return first && last ? last.right - first.left : 0
}

/** The tools side by side, added up: stacked, they may stand on more than one line. */
const TOOL_GAP = 8
const sideBySide = (el: Element | null) => {
  const widths = [...(el?.children ?? [])].map((c) => c.getBoundingClientRect().width).filter((w) => w > 1)
  return widths.reduce((sum, w, i) => sum + w + (i ? TOOL_GAP : 0), 0)
}

/** The place's two parts as wide as they want to be: a scrolled strip says its whole length, not the part on screen. */
function headParts(slot: HTMLElement) {
  const views = slot.querySelector<HTMLElement>('[data-head-views]')
  const strip = views?.querySelector<HTMLElement>('[role=tablist]')
  const icon = strip?.querySelector('[role="tab"] > svg, [role="tab"] > span > svg')
  const one = icon ? icon.getBoundingClientRect().width + (parseFloat(getComputedStyle(icon.closest('[role="tab"]')!).columnGap) || 0) : 0
  return {
    views: across(strip ?? views?.firstElementChild),
    // 0 while they are hidden: the hook keeps the last width it saw.
    icons: icon && one > 0 && icon.getBoundingClientRect().width > 0 ? one * strip!.querySelectorAll('[role="tab"]').length : 0,
    tools: sideBySide(slot.querySelector('[data-head-tools]')),
  }
}

/** `slot` stands between the page's name and the frame's own tools. */
export function useHeadLines(slot: HTMLElement | null): HeadLines {
  const [lines, setLines] = useState<HeadLines>({ mode: 'one', tight: false })
  const icons = useRef(0)
  const widest = useRef<{ head: Element | null; row: number; tools: number }>({ head: null, row: 0, tools: 0 })
  useLayoutEffect(() => {
    const row = slot?.parentElement
    if (!slot || !row || typeof ResizeObserver === 'undefined') return
    const read = () => {
      const pad = getComputedStyle(row)
      const now = headParts(slot)
      const hidden = slot.dataset.tight !== undefined && now.icons === 0
      if (!hidden) icons.current = now.icons
      // Words in the tools show or hide by the width of the place, and the place changes with the mode: by
      // the last width alone, the Queue at 820 px changed its mode on every frame. The widest one counts,
      // until the row or the page's head is another.
      const w = widest.current
      const same = w.head === slot.firstElementChild && w.row === row.clientWidth
      widest.current = { head: slot.firstElementChild, row: row.clientWidth, tools: Math.max(now.tools, same ? w.tools : 0) }
      const next = headLines({
        row: row.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight),
        name: slot.previousElementSibling?.scrollWidth ?? 0,
        views: now.views + (hidden ? icons.current : 0),
        icons: icons.current,
        tools: widest.current.tools,
        frame: slot.nextElementSibling?.scrollWidth ?? 0,
      })
      setLines((cur) => (cur.mode === next.mode && cur.tight === next.tight ? cur : next))
    }
    read()
    const sized = new ResizeObserver(read)
    for (const el of [row, slot, slot.previousElementSibling, slot.nextElementSibling]) if (el) sized.observe(el)
    // The next page draws another head into the same place. Its lines are set before the browser paints: one
    // turn later, the page stood under a bar of one line first and dropped when the second one came.
    const changed = new MutationObserver(() => flushSync(read))
    changed.observe(slot, { childList: true, subtree: true, characterData: true })
    return () => {
      sized.disconnect()
      changed.disconnect()
    }
  }, [slot])
  return lines
}
