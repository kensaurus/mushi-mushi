/**
 * FILE: apps/admin/src/components/reports/useReportPreview.ts
 * PURPOSE: The one read behind `?preview=<id>`: the whole report, for the side panel and the drawer.
 *          Only a bug somebody opened is read. The server stamps `admin_seen_at` on this read, which
 *          clears the reporter's reply mark for the team, so moving along the list never causes it.
 */

import { useEffect, useRef, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { useFreshScreenshot } from '../../lib/useFreshScreenshot'
import type { AssessableReport } from '../../lib/assessment'
import type { ReportBreadcrumb, ReportSentryContext, ReportSentryLink } from '../report-detail/types'
import type { ReportRow } from './types'

/** GET /v1/admin/reports/:id: the list row's fields and more, flat in `data`. */
type ReportPreview = Omit<ReportRow, 'breadcrumbs'> &
  Omit<AssessableReport, 'custom_metadata' | 'breadcrumbs' | 'environment' | 'source'> & {
    /** Paste-ready fix prompt composed server-side by composeFixPacket(). */
    fix_packet?: string | null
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
}

export function useReportPreview(previewId: string | null, onSeen?: (reportId: string) => void): ReportPreviewState {
  const [loaded, setLoaded] = useState<{ id: string; report: ReportPreview | null; error: string | null } | null>(null)
  // An answer for another bug is not this one's: nothing of the last bug shows under the next title.
  const current = loaded?.id === previewId ? loaded : null
  // The link lasts an hour: a failed load asks for a fresh one, once.
  const shot = useFreshScreenshot(previewId, current?.report?.screenshot_url)
  // Read through a ref so a new callback identity never refetches the report.
  const onSeenRef = useRef(onSeen)
  useEffect(() => {
    onSeenRef.current = onSeen
  }, [onSeen])

  useEffect(() => {
    if (!previewId) return
    const controller = new AbortController()
    void (async () => {
      // `no-store` skips apiFetch's shared in-flight request: under StrictMode another caller's abort
      // surfaced here as "Could not load preview".
      const res = await apiFetch<ReportPreview>(`/v1/admin/reports/${previewId}`, { signal: controller.signal, cache: 'no-store' })
      if (controller.signal.aborted) return
      if (res.ok && res.data) {
        setLoaded({ id: previewId, report: res.data, error: null })
        onSeenRef.current?.(previewId)
      } else setLoaded({ id: previewId, report: null, error: res.error?.message ?? 'Failed to load preview' })
    })()
    return () => controller.abort()
  }, [previewId])

  return { report: current?.report ?? null, loading: Boolean(previewId) && !current, error: current?.error ?? null, shot }
}
