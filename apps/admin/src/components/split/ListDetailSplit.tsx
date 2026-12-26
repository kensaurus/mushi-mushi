/**
 * FILE: apps/admin/src/components/split/ListDetailSplit.tsx
 * PURPOSE: A list and the thing you opened from it, side by side, for a page whose frame is `panes`
 *          (lib/pageLayout.ts pageFrameForPath). The line between them drags, or moves with the arrow
 *          keys, and the width is remembered in this browser. With one pane the page passes only that
 *          one to look at; the list stays mounted behind it, so its rows and its place are kept.
 *          On paper there is one pane, the one the page names.
 */

import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { usePersistentState } from '../../lib/usePersistentState'

/** In rem, so the line keeps its place when a person changes the text size. */
const MIN = 30
const MAX = 80
/** What the other pane always keeps. */
const DETAIL_MIN = 28
const STEP = 2
/** Wide enough for the longest usual title at 1440, and a little more on a big screen. */
const DEFAULT_WIDTH = 'clamp(41rem, 42%, 52rem)'

const isWidth = (v: unknown): v is number | null => v === null || (typeof v === 'number' && v >= MIN && v <= MAX)
const clamp = (n: number) => Math.min(MAX, Math.max(MIN, Math.round(n * 2) / 2))
const rootRem = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16

interface Props {
  /** Storage key of the remembered width. */
  id: string
  /** What the line resizes, e.g. "bug list". */
  listName: string
  list: ReactNode
  /** Null when the list has the whole width. */
  detail: ReactNode | null
  /** Only one fits: `list` or `detail` is shown and the other is hidden, still mounted. */
  only: 'list' | 'detail' | null
  /** The usual width of the list, where the page knows better than the default. */
  usualWidth?: string
  /** The pane a print shows, at full length. */
  onPaper: 'list' | 'detail'
}

export function ListDetailSplit({ id, listName, list, detail, only, onPaper, usualWidth = DEFAULT_WIDTH }: Props) {
  const [width, setWidth] = usePersistentState<number | null>(`split:${id}`, null, { validate: isWidth })
  const listRef = useRef<HTMLDivElement | null>(null)
  const both = detail !== null && only === null
  const measured = () => clamp((listRef.current?.getBoundingClientRect().width ?? 0) / rootRem())
  // The usual width follows the window, so the line says what it is now.
  const [usual, setUsual] = useState<number | null>(null)
  useLayoutEffect(() => {
    const el = listRef.current
    if (!el || !both || width !== null) return
    const read = () => setUsual(clamp(el.getBoundingClientRect().width / rootRem()))
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [both, width])

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const line = e.currentTarget
    const left = listRef.current?.getBoundingClientRect().left ?? 0
    line.setPointerCapture(e.pointerId)
    line.focus({ preventScroll: true })
    const move = (ev: globalThis.PointerEvent) => setWidth(clamp((ev.clientX - left) / rootRem()))
    const stop = () => {
      line.removeEventListener('pointermove', move)
      line.removeEventListener('pointerup', stop)
      line.removeEventListener('pointercancel', stop)
    }
    line.addEventListener('pointermove', move)
    line.addEventListener('pointerup', stop)
    line.addEventListener('pointercancel', stop)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = e.key === 'ArrowLeft' ? clamp(measured() - STEP) : e.key === 'ArrowRight' ? clamp(measured() + STEP) : e.key === 'Home' ? MIN : e.key === 'End' ? MAX : e.key === 'Enter' ? null : undefined
    if (next === undefined) return
    e.preventDefault()
    e.stopPropagation()
    setWidth(next)
  }

  const listWidth = width === null ? usualWidth : `${width}rem`
  return (
    <div
      className={`grid min-h-0 min-w-0 flex-1 grid-rows-[minmax(0,1fr)] ${both ? '' : 'grid-cols-[minmax(0,1fr)]'}`}
      style={both ? { gridTemplateColumns: `minmax(${MIN}rem, min(${listWidth}, 100% - ${DETAIL_MIN}rem)) 1px minmax(0, 1fr)` } : undefined}
      data-testid="list-detail-split"
      data-only={only ?? undefined}
    >
      <div ref={listRef} className={`flex min-h-0 min-w-0 flex-col ${onPaper === 'detail' ? 'no-print' : ''}`} hidden={only === 'detail'} style={only === 'detail' ? { display: 'none' } : undefined}>
        {list}
      </div>
      {both ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={`Width of the ${listName}`}
          aria-valuemin={MIN}
          aria-valuemax={MAX}
          aria-valuenow={width ?? usual ?? MIN}
          aria-valuetext={width === null ? `Usual width, ${usual ?? MIN} rem` : `${width} rem`}
          tabIndex={0}
          title="Drag to change the width, or use the arrow keys. Double-click for the usual width."
          onPointerDown={onPointerDown}
          onDoubleClick={() => setWidth(null)}
          onKeyDown={onKeyDown}
          // The line is 1 px; the hand gets 13.
          className="no-print relative z-10 cursor-col-resize touch-none bg-edge select-none before:absolute before:inset-y-0 before:-inset-x-1.5 before:content-[''] hover:bg-accent focus-visible:bg-accent focus-visible:outline-2 focus-visible:outline-accent"
          data-testid="split-line"
        />
      ) : null}
      {detail !== null && only !== 'list' ? <div className={`relative min-h-0 min-w-0 ${onPaper === 'list' ? 'no-print' : ''}`}>{detail}</div> : null}
    </div>
  )
}
