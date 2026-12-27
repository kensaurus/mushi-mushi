/**
 * FILE: apps/admin/src/lib/useFollowRun.ts
 * PURPOSE: Follow a job a button started until its result is there (owner, 2026-12-26: "everything
 *          should have immediate feedback for user so they know if its working or not").
 *
 * The server often only accepts a job and finishes it minutes later. The page keeps what its newest
 * finished result was when the button was pressed (`before`), reads again while the tab is visible,
 * and the job has ended when the newest result is another one: no clock is compared, so a wrong
 * clock cannot end it. After `limitMs` with no new result the state is `late`: the page says no answer
 * came and where to look. It never says the job failed: nobody reported that. A result that lands
 * after that still ends it. Components/signal/RunLine.tsx draws the state.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { LIVE_RUN_POLL_MS, tabVisible, useFocusRefresh } from './useFocusRefresh'

export type FollowState = 'idle' | 'running' | 'ended' | 'late'

interface FollowRunOptions {
  /** Names the newest finished result the page has read (its id or time); undefined until one read is back. */
  mark: string | null | undefined
  /** Reads the page's data again. */
  read: () => void
  /** With no new result after this long, say that no answer came. */
  limitMs: number
  /** Time between two reads; longer for a job of an hour. */
  pollMs?: number
}

interface FollowRun {
  state: FollowState
  /** The server took the job. `before` is the mark from when the button was pressed. */
  start: (before: string | null | undefined) => void
  clear: () => void
}

export function useFollowRun({ mark, read, limitMs, pollMs = LIVE_RUN_POLL_MS }: FollowRunOptions): FollowRun {
  // `turn` starts the clock again for a second press.
  const [run, setRun] = useState<{ state: FollowState; before: string | null | undefined; turn: number }>({ state: 'idle', before: undefined, turn: 0 })
  const readRef = useRef(read)
  readRef.current = read
  const { state, before, turn } = run
  const open = state === 'running' || state === 'late'

  useEffect(() => {
    if (!open || mark === undefined) return
    // Pressed before the first read was back: that read is what the result is compared with.
    if (before === undefined) setRun((r) => ({ ...r, before: mark }))
    // Null is "no result on the list" (it can drop off a short list), never a new result.
    else if (mark !== null && mark !== before) setRun((r) => ({ ...r, state: 'ended' }))
  }, [open, mark, before])

  // Not through the idle gate: a person who only watches the run still gets its end.
  useEffect(() => {
    if (state !== 'running') return
    const poll = setInterval(() => {
      if (tabVisible()) readRef.current()
    }, pollMs)
    const limit = setTimeout(() => {
      readRef.current()
      setRun((r) => (r.state === 'running' ? { ...r, state: 'late' } : r))
    }, limitMs)
    return () => {
      clearInterval(poll)
      clearTimeout(limit)
    }
  }, [state, turn, limitMs, pollMs])
  // Coming back to the tab reads at once; after the limit it reads now and then.
  useFocusRefresh(() => readRef.current(), { enabled: open, intervalMs: state === 'late' ? 60_000 : undefined })

  const start = useCallback((from: string | null | undefined) => setRun((r) => ({ state: 'running', before: from, turn: r.turn + 1 })), [])
  const clear = useCallback(() => setRun((r) => (r.state === 'idle' ? r : { ...r, state: 'idle' })), [])
  return { state, start, clear }
}
