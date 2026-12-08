/**
 * FILE: apps/admin/src/lib/fixViewAttention.ts
 * PURPOSE: A console view of a fix as review attention (ADR 0124), and, since
 *          ADR 0132, the evidence a person read a high-risk fix's diff before
 *          it merges. One request per view, with its length; who looked is
 *          never sent. A view ends when it closes, when the tab goes to the
 *          background (a new view starts when it comes back), or:
 *            - `sendAfterMs` (the diff reader): once it has been open that
 *              long while visible, so the merge button can unlock without
 *              closing the diff;
 *            - `flushFixViews(fixId)` (the merge dialog): every open view of
 *              that fix is sent now and starts again, so a person who already
 *              read the fix's detail is not asked to wait for the view to end.
 */

import { useEffect, useRef } from 'react'
import { apiFetch } from './supabase'
import { automationField } from './automatedBrowser'

type Flush = () => Promise<void>
const openViews = new Map<string, Set<Flush>>()

function newViewId(): string {
  try {
    return crypto.randomUUID().replace(/-/g, '')
  } catch {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
  }
}

/** Send every open view of this fix now (each then starts a new one). */
export async function flushFixViews(fixId: string): Promise<void> {
  const views = [...(openViews.get(fixId) ?? [])]
  await Promise.all(views.map((f) => f()))
}

export function useViewAttention(fixId: string, opts: { enabled?: boolean; sendAfterMs?: number; onSent?: () => void } = {}): void {
  const { enabled = true, sendAfterMs } = opts
  const onSent = useRef(opts.onSent)
  onSent.current = opts.onSent
  useEffect(() => {
    if (!enabled) return
    let viewId = newViewId()
    let started = Date.now()
    let sent = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const send = async (): Promise<void> => {
      if (sent) return
      sent = true
      if (timer) clearTimeout(timer)
      await apiFetch(`/v1/admin/fixes/${fixId}/attention`, {
        method: 'POST',
        body: JSON.stringify({ viewId, dwellMs: Date.now() - started, ...automationField() }),
      }).catch(() => undefined)
      onSent.current?.()
    }
    const arm = () => {
      if (!sendAfterMs) return
      timer = setTimeout(() => {
        if (document.visibilityState !== 'hidden') void send()
      }, sendAfterMs)
    }
    const restart = () => {
      viewId = newViewId()
      started = Date.now()
      sent = false
      arm()
    }
    const flush: Flush = async () => {
      await send()
      restart()
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') void send()
      else if (sent) restart()
    }
    const set = openViews.get(fixId) ?? new Set<Flush>()
    set.add(flush)
    openViews.set(fixId, set)
    arm()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      set.delete(flush)
      if (set.size === 0) openViews.delete(fixId)
      void send()
    }
  }, [fixId, enabled, sendAfterMs])
}
