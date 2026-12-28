/**
 * FILE: apps/admin/src/components/reports/useReportPreview.ts
 * PURPOSE: The one read behind `?preview=<id>`: the whole report, for the side panel and the drawer.
 *          Only a bug somebody opened is read, with `seen=0`: the panel never shows the reporter's answer,
 *          so "New reply" stays until somebody opens the bug itself.
 */

import { useEffect, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { useFreshScreenshot } from '../../lib/useFreshScreenshot'
import type { AssessableReport } from '../../lib/assessment'
import type { ReportBreadcrumb, ReportSentryContext, ReportSentryLink } from '../report-detail/types'
import type { ReportRow } from './types'

/** GET /v1/admin/reports/:id: the list row's fields and more, flat in `data`. */
type ReportPreview = Omit<ReportRow, 'breadcrumbs'> &
  Omit<AssessableReport, 'custom_metadata' | 'breadcrumbs' | 'environment' | 'source'> & {
    screenshot_url?: string | null
    breadcrumbs?: ReportBreadcrumb[] | null
    sentry_event_id?: string | null
    sentry_replay_id?: string | null
    sentry_links?: ReportSentryLink[] | null
    custom_metadata?: { source?: string; sentry?: ReportSentryContext; [k: string]: unknown } | null
  }

export interface ReportPreviewState {
  report: ReportPreview | null
  loading: boolean
  error: string | null
  shot: ReturnType<typeof useFreshScreenshot>
  /** It was read before something happened to the bug; the new read is on its way. */
  stale?: boolean
}

/**
 * It is read again after a change made here (`changed` counts them), and when the bug leaves the list it was in
 * (`inList` goes false; null while the list loads): the old answer still offered the step just taken.
 */
export function useReportPreview(previewId: string | null, { inList = null, changed = 0 }: { inList?: boolean | null; changed?: number } = {}): ReportPreviewState {
  const [listed, setListed] = useState<string | null>(null)
  if (inList && previewId && listed !== previewId) setListed(previewId)
  const turn = `${changed}${inList === false && listed === previewId ? ' left' : ''}`
  const [loaded, setLoaded] = useState<{ id: string; turn: string; report: ReportPreview | null; error: string | null } | null>(null)
  // An answer for another bug is not this one's: nothing of the last bug shows under the next title.
  const current = loaded?.id === previewId ? loaded : null
  // The link lasts an hour: a failed load asks for a fresh one, once.
  const shot = useFreshScreenshot(previewId, current?.report?.screenshot_url)

  useEffect(() => {
    if (!previewId) return
    const controller = new AbortController()
    void (async () => {
      // `no-store` skips apiFetch's shared in-flight request: under StrictMode another caller's abort
      // surfaced here as "Could not load preview".
      const res = await apiFetch<ReportPreview>(`/v1/admin/reports/${previewId}?seen=0`, { signal: controller.signal, cache: 'no-store' })
      if (controller.signal.aborted) return
      if (res.ok && res.data) setLoaded({ id: previewId, turn, report: res.data, error: null })
      else setLoaded({ id: previewId, turn, report: null, error: res.error?.message ?? 'Failed to load preview' })
    })()
    return () => controller.abort()
  }, [previewId, turn])

  return { report: current?.report ?? null, loading: Boolean(previewId) && !current, error: current?.error ?? null, shot, stale: current !== null && current.turn !== turn }
}

/** Long enough to run past a bug with `j` held down, short enough not to be waited for. */
const STAY_MS = 350

/** The bug somebody has stayed on; null while they move. */
export function useStayedOn(id: string | null): string | null {
  const [stayed, setStayed] = useState<string | null>(null)
  useEffect(() => {
    if (!id) return
    const timer = setTimeout(() => setStayed(id), STAY_MS)
    return () => clearTimeout(timer)
  }, [id])
  return stayed === id ? stayed : null
}
