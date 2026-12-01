/**
 * FILE: apps/admin/src/components/screens/ScreensRunningCheck.tsx
 * PURPOSE: One thin line while a website check runs: "Checking now: 6 of 25
 *          · Cancel" (live walk 2026-12-01: the half-done check replaced the
 *          finished one on Overview, "Screens 0 · Typical score —"). Overview
 *          keeps showing the last finished check underneath.
 *
 *          The server runs the check (batch 4), so nobody has to keep the
 *          page open. The line reads the running check from
 *          GET …/ux-site-check (`active`, with `progress` on the batch 4
 *          server) and asks again every few seconds; when the check is gone
 *          it tells the page to load the new result. On a server that does
 *          not report progress yet, each poll is one advance step instead
 *          (the same step the Add screens view takes), so a check left
 *          running still finishes when Screens is opened again.
 */

import { useEffect, useRef, useState } from 'react'
import { apiFetchMutate } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { cancelSiteCheckPath, hasServerProgress, runningCheck, runningCheckLine, type ActiveSiteCheck, type UxScorecardRun } from '../../lib/uxScorecard'

const POLL_MS = 8000

interface AdvanceStep {
  status: 'running' | 'done' | 'failed' | 'stopped'
  total: number
  captured: number
}

export function ScreensRunningCheck({ projectId, runs, onFinished }: { projectId: string; runs: readonly UxScorecardRun[]; onFinished: () => void }) {
  const info = usePageData<{ active: ActiveSiteCheck | null }>(`/v1/admin/projects/${projectId}/ux-site-check`)
  const active = info.data?.active ?? null
  const [stepped, setStepped] = useState<AdvanceStep | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const seen = useRef<string | null>(null)
  const finish = useRef(onFinished)
  finish.current = onFinished

  // A check that was running and is gone has finished (or was stopped): load the result once.
  useEffect(() => {
    if (active) {
      seen.current = active.runId
      return
    }
    if (seen.current && info.data) {
      seen.current = null
      setStepped(null)
      finish.current()
    }
  }, [active?.runId, info.data])

  const serverProgress = hasServerProgress(active)
  useEffect(() => {
    if (!active) return
    let stop = false
    const tick = async () => {
      if (stop) return
      if (!serverProgress) {
        // An older server: take one step of the job, which also says how far it got.
        const r = await apiFetchMutate<AdvanceStep>(`/v1/admin/projects/${projectId}/ux-site-check/${encodeURIComponent(active.runId)}/advance`, { method: 'POST', body: '{}' })
        if (stop) return
        if (r.ok && r.data) {
          setStepped(r.data)
          if (r.data.status !== 'running') {
            info.reload()
            return
          }
        }
      } else {
        info.reload()
      }
      if (!stop) timer = setTimeout(() => void tick(), POLL_MS)
    }
    let timer = setTimeout(() => void tick(), serverProgress ? POLL_MS : 500)
    return () => {
      stop = true
      clearTimeout(timer)
    }
  }, [active?.runId, serverProgress, projectId])

  if (!active) return null
  const now = runningCheck(runs, stepped ? { ...active, progress: { captured: stepped.captured, total: stepped.total } } : active)
  if (!now) return null

  const cancel = async () => {
    setCancelling(true)
    setNote(null)
    const r = await apiFetchMutate<unknown>(cancelSiteCheckPath(projectId, active.runId), { method: 'POST', body: '{}' })
    setCancelling(false)
    if (!r.ok) {
      setNote(r.error?.message ?? 'The check could not be stopped. Try again in a moment.')
      return
    }
    info.reload()
  }

  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-fg-secondary" role="status" data-testid="screens-running-check">
      <span className="inline-block h-1.5 w-1.5 rounded-full bg-brand motion-safe:animate-pulse" aria-hidden />
      <span>{runningCheckLine(now)}</span>
      <span aria-hidden className="text-fg-muted">·</span>
      <button type="button" onClick={() => void cancel()} disabled={cancelling} className="font-medium text-brand hover:underline disabled:opacity-50" data-testid="screens-running-cancel">
        {cancelling ? 'Cancelling…' : 'Cancel'}
      </button>
      <span className="text-fg-muted">You can leave this page: the check carries on.</span>
      {note ? <span className="w-full text-danger" role="alert">{note}</span> : null}
    </p>
  )
}
