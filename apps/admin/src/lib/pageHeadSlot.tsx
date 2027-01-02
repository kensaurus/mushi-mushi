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

/**
 * `el`: the place in the top bar when this head is the one that stands there, else null. `wants` false gives it back.
 * `names`: the frame has no bar, so this head is what names the page (the bar's breadcrumb does it elsewhere). One
 * that never takes the place, an open bug's, names the page while no other head does.
 */
export function usePageHeadSlot(wants: boolean): { el: HTMLElement | null; names: boolean } {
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
  if (!slot) return { el: null, names: false }
  const first = wants && slot.claimant === id
  return { el: first ? slot.el : null, names: slot.el === null && (first || (!wants && slot.claimant === null)) }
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

/** Where the page's head stands in the top bar (components/Layout.tsx). `up` takes it apart: the tools go beside
 *  the name, the views have the next line alone. `stack` gives each a line. The measuring decides, never a width.
 *  Empty, `up` and `stack` keep the room of those lines: the head comes later, and the page must not drop for it. */
export const HEAD_PLACE: Record<HeadLines['mode'], string> = {
  one: '@container min-w-0 flex-1 max-lg:order-last max-lg:basis-full',
  two: '@container order-last min-w-0 basis-full',
  stack: '@container order-last min-w-0 basis-full empty:min-h-20! [&>[data-page-header]]:flex-wrap [&_[data-head-tools]]:max-w-full [&_[data-head-tools]]:shrink [&_[data-head-tools]]:flex-wrap [&_[data-head-tools]]:justify-end [&_[data-head-views]]:order-last [&_[data-head-views]]:basis-full',
  up: 'contents empty:block empty:order-last empty:basis-full [&>[data-page-header]]:contents [&_[data-head-tools]]:order-1 [&_[data-head-tools]]:ml-auto [&_[data-head-views]]:order-last [&_[data-head-views]]:basis-full [&_[data-head-views]]:pt-1',
}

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

/** All that stands before the place: the page's name and, with its note put away, "Explain this page". */
function nameWidth(slot: HTMLElement): number {
  let sum = 0
  for (let el = slot.previousElementSibling; el; el = el.previousElementSibling) if (el.scrollWidth > 0) sum += el.scrollWidth + (sum > 0 ? GAP : 0)
  return sum
}

const ONE: HeadLines = { mode: 'one', tight: false }
/** A page whose head has not come by then has none this time (it failed, or the app is not open): its room is given back. */
const HEAD_WAIT_MS = 8_000
/** How the bar stood on each page when its head was last drawn, in this browser. */
const SEEN_KEY = 'mushi:head-lines'
const SEEN_MAX = 80
type Seen = Record<string, HeadLines & { row: number }>

/** One name for every bug's page, and the same bar for "/reports" and "/reports/". */
const seenName = (pathname: string) => pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, ':id').replace(/(.)\/$/, '$1')

function readSeen(): Seen {
  try {
    const seen: unknown = JSON.parse(window.localStorage.getItem(SEEN_KEY) ?? '{}')
    return seen && typeof seen === 'object' ? (seen as Seen) : {}
  } catch {
    return {}
  }
}

/** The bar this page had in a window this wide, or one line when that is not known. */
function linesSeen(pathname: string, row: number): HeadLines {
  const was = readSeen()[seenName(pathname)]
  const known = was && was.row === row && ['one', 'two', 'up', 'stack'].includes(was.mode)
  return known ? { mode: was.mode, tight: was.tight === true } : ONE
}

function keepSeen(pathname: string, row: number, lines: HeadLines): void {
  const seen = readSeen()
  const name = seenName(pathname)
  const was = seen[name]
  if (was && was.row === row && was.mode === lines.mode && was.tight === lines.tight) return
  delete seen[name]
  seen[name] = { ...lines, row }
  try {
    window.localStorage.setItem(SEEN_KEY, JSON.stringify(Object.fromEntries(Object.entries(seen).slice(-SEEN_MAX))))
  } catch {
    // No storage: the bar starts at one line, as on a first visit.
  }
}

/**
 * `slot` stands between the page's name and the frame's own tools. A page's head arrives with the page's
 * code, after the frame: until then the bar stands as it last stood on this page, so the page under it does
 * not drop when a second line comes.
 */
export function useHeadLines(slot: HTMLElement | null, pathname = ''): HeadLines {
  const [lines, setLines] = useState<HeadLines>(ONE)
  const icons = useRef(0)
  const widest = useRef<{ head: Element | null; row: number; tools: number }>({ head: null, row: 0, tools: 0 })
  useLayoutEffect(() => {
    const row = slot?.parentElement
    if (!slot || !row || typeof ResizeObserver === 'undefined') return
    const take = (next: HeadLines) => setLines((cur) => (cur.mode === next.mode && cur.tight === next.tight ? cur : next))
    let waited = false
    const read = () => {
      if (!slot.firstElementChild) return take(waited ? ONE : linesSeen(pathname, row.clientWidth))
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
        name: nameWidth(slot),
        views: now.views + (hidden ? icons.current : 0),
        icons: icons.current,
        tools: widest.current.tools,
        frame: slot.nextElementSibling?.scrollWidth ?? 0,
      })
      keepSeen(pathname, row.clientWidth, next)
      take(next)
    }
    read()
    const patience = window.setTimeout(() => {
      waited = true
      if (!slot.firstElementChild) take(ONE)
    }, HEAD_WAIT_MS)
    const sized = new ResizeObserver(read)
    for (const el of [row, ...row.children]) sized.observe(el)
    // The next page draws another head into the same place. Its lines are set before the browser paints: one
    // turn later, the page stood under a bar of one line first and dropped when the second one came.
    const changed = new MutationObserver(() => flushSync(read))
    changed.observe(slot, { childList: true, subtree: true, characterData: true })
    // "Explain this page" comes and goes beside the name.
    changed.observe(row, { childList: true })
    return () => {
      window.clearTimeout(patience)
      sized.disconnect()
      changed.disconnect()
    }
  }, [slot, pathname])
  return lines
}
