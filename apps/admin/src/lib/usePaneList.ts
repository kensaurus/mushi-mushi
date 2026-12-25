/**
 * FILE: apps/admin/src/lib/usePaneList.ts
 * PURPOSE: The row in hand of a list that shows it in a pane beside itself (components/split), and the
 *          keys that move it: j and k anywhere, the arrows in the list. One rule for Fixes, Signals and
 *          Sign-offs.
 *
 *          The row is the one that was picked, else the first of the list as it was when the page opened.
 *          A live update never puts another row under the person's eyes: one that leaves the list stays,
 *          marked `gone`. After their own action (`settled`) the next one takes its place.
 */

import { useRef } from 'react'
import { pressedOnControl, useHotkeys } from './useHotkeys'

interface Options<R> {
  /** The rows the list draws, in its order. */
  rows: readonly R[]
  idOf: (row: R) => string
  /** Whether a row answers to this id; for a row that stands for several (one cause, many reports). */
  has?: (row: R, id: string) => boolean
  /** The id that was picked, from the address or the page's own state. */
  picked: string | null
  /** What the list is about: its app, its filter. Another one starts again at its first row. */
  scopeKey: string | null
  onPick: (id: string) => void
  /** Both panes are drawn; the keys only move the pick then. */
  wide: boolean | null
  /** One row, in the shortcut list ("fix"). */
  noun: string
}

interface InHand<R> {
  scopeKey: string | null
  row: R | null
  at: number
  settled: R | null
}

export function usePaneList<R>({ rows, idOf, has = (r, id) => idOf(r) === id, picked, scopeKey, onPick, wide, noun }: Options<R>) {
  const last = useRef<InHand<R>>({ scopeKey, row: null, at: 0, settled: null })
  if (last.current.scopeKey !== scopeKey) last.current = { scopeKey, row: null, at: 0, settled: null }
  const held = last.current
  const heldId = held.row ? idOf(held.row) : null
  const indexOf = (id: string | null) => (id === null ? -1 : rows.findIndex((r) => has(r, id)))
  // A row settled here is done with, though the address still names it, until it is picked again.
  const named = picked !== null && held.settled && has(held.settled, picked) ? null : picked
  let at = indexOf(named)
  let gone = false
  let missing = false
  if (at < 0) {
    const reading = named === null || (held.row !== null && has(held.row, named))
    at = indexOf(heldId)
    if (at < 0 && reading && held.row && (!held.settled || idOf(held.settled) !== heldId)) gone = true
    else if (at < 0) at = Math.min(held.at, rows.length - 1)
    // The address names a row this list does not have, and another is drawn: the page says so.
    missing = !reading && rows.length > 0
  }
  if (at >= 0) last.current = { ...held, row: rows[at]!, at }
  const row = at >= 0 ? rows[at]! : gone ? held.row : null
  const rowId = row ? idOf(row) : null

  // The address changes a moment after the key: the next key counts from the row asked for, not the one drawn.
  const asked = useRef<string | null>(null)
  if (asked.current === rowId) asked.current = null
  const pick = (id: string) => {
    asked.current = id
    last.current = { ...last.current, settled: null }
    onPick(id)
  }

  const listRef = useRef<HTMLDivElement | null>(null)
  const step = (e: KeyboardEvent, delta: number, arrow = false) => {
    if (!wide || rows.length === 0 || pressedOnControl(e)) return
    // Tabs and the pane line have arrows of their own; beside the list they scroll.
    if (arrow && e.target !== document.body && !(e.target instanceof Node && listRef.current?.contains(e.target))) return
    const next = rows[Math.min(rows.length - 1, Math.max(0, indexOf(asked.current ?? rowId) + delta))]
    if (!next) return
    if (arrow) e.preventDefault()
    pick(idOf(next))
    const link = listRef.current?.querySelector<HTMLElement>(`[data-pane-row="${CSS.escape(idOf(next))}"] a`)
    link?.scrollIntoView({ block: 'nearest' })
    // Someone who is in the list with the keyboard takes the focus along; nobody else loses theirs.
    if (listRef.current?.contains(document.activeElement)) link?.focus({ preventScroll: true })
  }
  useHotkeys([
    { key: 'j', description: `Next ${noun}`, handler: (e) => step(e, 1) },
    { key: 'k', description: `Previous ${noun}`, handler: (e) => step(e, -1) },
    { key: 'ArrowDown', description: `Next ${noun} (in the list)`, handler: (e) => step(e, 1, true) },
    { key: 'ArrowUp', description: `Previous ${noun} (in the list)`, handler: (e) => step(e, -1, true) },
  ])

  return {
    row,
    rowId,
    gone,
    /** Where the row stands in the list; for a `gone` one, where it stood. */
    at: gone ? Math.min(held.at, rows.length) : at,
    missing,
    pick,
    /** Where the pane stands alone it steps by its own buttons. */
    onPrevious: at > 0 ? () => pick(idOf(rows[at - 1]!)) : undefined,
    onNext: at >= 0 && at < rows.length - 1 ? () => pick(idOf(rows[at + 1]!)) : undefined,
    /** Their own action is done with this row: the next one may take its place. Not if they moved on meanwhile. */
    settled: (id: string) => {
      const now = last.current
      if (now.row && has(now.row, id)) last.current = { ...now, settled: now.row }
    },
    listRef,
  }
}

/** The address with one parameter set, or without it (`null`). */
export function withParam(from: URLSearchParams, key: string, value: string | null): URLSearchParams {
  const next = new URLSearchParams(from)
  if (value === null) next.delete(key)
  else next.set(key, value)
  return next
}
