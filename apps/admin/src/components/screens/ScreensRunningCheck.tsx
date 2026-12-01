/**
 * FILE: apps/admin/src/components/screens/ScreensRunningCheck.tsx
 * PURPOSE: One thin line while a website check runs: "Checking now: 6 of 25
 *          · Cancel" (live walk 2026-12-01: the half-done check replaced the
 *          finished one on Overview, "Screens 0 · Typical score —"). Overview
 *          keeps showing the last finished check underneath.
 *
 *          The server runs the check (batch 4), so nobody has to keep the
 *          page open. The line starts from the scorecard's `checking` and asks
 *          the light GET …/ux-site-check (`active`) again every few seconds;
 *          when the check is gone it tells the page to load the result.
 */

import { useEffect, useRef, useState } from 'react'
import { apiFetchMutate } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { cancelSiteCheckPath, runningCheckLine, type UxCheckingNow } from '../../lib/uxScorecard'

const POLL_MS = 8000

export function ScreensRunningCheck({ projectId, checking, onFinished }: { projectId: string; checking: UxCheckingNow | null; onFinished: () => void }) {
  // Asked only while a check runs: the scorecard said so, or the last answer did.
  const [watching, setWatching] = useState(!!checking)
  // Only an answer fetched after watching began counts (the hook may first show a cached one).
  const since = useRef(Date.now())
  useEffect(() => {
    if (checking) {
      since.current = Date.now()
      setWatching(true)
    }
  }, [checking?.runId])
  const info = usePageData<{ active: UxCheckingNow | null }>(watching ? `/v1/admin/projects/${projectId}/ux-site-check` : null)
  const [cancelling, setCancelling] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const finish = useRef(onFinished)
  finish.current = onFinished

  const answered = info.data != null && !!info.lastFetchedAt && Date.parse(info.lastFetchedAt) >= since.current - 1000
  const active = answered ? (info.data!.active ?? null) : checking
  const reload = useRef(info.reload)
  reload.current = info.reload

  // Ask again every few seconds while it runs; once it is gone, load the result once.
  useEffect(() => {
    if (!watching) return
    if (answered && !active) {
      setWatching(false)
      finish.current()
      return
    }
    const t = setTimeout(() => reload.current(), POLL_MS)
    return () => clearTimeout(t)
  }, [watching, answered, active?.runId, active?.captured, active?.scored, active?.step, info.data])

  if (!active) return null

  const cancel = async () => {
    setCancelling(true)
    setNote(null)
    const r = await apiFetchMutate<UxCheckingNow>(cancelSiteCheckPath(projectId, active.runId), { method: 'POST', body: '{}' })
    setCancelling(false)
    if (!r.ok) {
      setNote(r.error?.message ?? 'The check could not be stopped. Try again in a moment.')
      return
    }
    reload.current()
  }

  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-fg-secondary" role="status" data-testid="screens-running-check">
      <span className="inline-block h-1.5 w-1.5 rounded-full bg-brand motion-safe:animate-pulse" aria-hidden />
      <span>{runningCheckLine(active)}</span>
      <span aria-hidden className="text-fg-muted">·</span>
      <button type="button" onClick={() => void cancel()} disabled={cancelling} className="font-medium text-brand hover:underline disabled:opacity-50" data-testid="screens-running-cancel">
        {cancelling ? 'Cancelling…' : 'Cancel'}
      </button>
      <span className="text-fg-muted">You can leave this page: the check carries on.</span>
      {note ? <span className="w-full text-danger" role="alert">{note}</span> : null}
    </p>
  )
}
