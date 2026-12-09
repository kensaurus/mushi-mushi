/**
 * FILE: packages/server/supabase/functions/_shared/close-notice-db.ts
 * PURPOSE: The reads every close path needs to apply close-notice.ts: the report's reporter
 *          fields and the app's reporter-update settings. Each close path then writes the record
 *          into `custom_metadata.close_notice` in the same update that sets `dismissed`, and hands
 *          it to the reporter notice (report-status-notify.ts).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { decideCloseNotice, type CloseBy, type CloseNoticeRecord, type CloseNoticeRequest } from './close-notice.ts'
import { reporterIsAddressable } from './reporter-token.ts'

/**
 * The `reports` columns `closeNoticeFor` reads: reporter_token_hash, reporter_kind, source,
 * custom_metadata. Each close path spells them out in its own select (a literal keeps the row typed).
 */
export interface CloseNoticeRow {
  reporter_token_hash?: string | null
  reporter_kind?: string | null
  source?: string | null
  custom_metadata?: unknown
}

export interface ReporterUpdateSettings {
  /** project_settings.reporter_notifications_enabled: on unless set false. */
  updatesOn: boolean
  /** project_settings.reporter_updates_mode is review: a notice waits in the Outbox. */
  reviewMode: boolean
}

/**
 * The app's reporter-update settings. A read error reads as on and in review, the notifier's own
 * fallbacks (report-status-notify.ts treats a missing row as on; notifications.ts holds on error).
 */
export async function readReporterUpdateSettings(db: SupabaseClient, projectId: string): Promise<ReporterUpdateSettings> {
  const { data, error } = await db
    .from('project_settings')
    .select('reporter_notifications_enabled, reporter_updates_mode')
    .eq('project_id', projectId)
    .maybeSingle()
  if (error) return { updatesOn: true, reviewMode: true }
  const row = data as { reporter_notifications_enabled?: boolean | null; reporter_updates_mode?: string | null } | null
  return { updatesOn: row?.reporter_notifications_enabled !== false, reviewMode: row?.reporter_updates_mode === 'review' }
}

/** The close-notice record for one row closing to `dismissed`; null when no end user wrote it. */
export function closeNoticeFor(input: {
  row: CloseNoticeRow
  closedReason: string | null
  request?: CloseNoticeRequest
  settings: ReporterUpdateSettings
  by: CloseBy
  now: Date
}): CloseNoticeRecord | null {
  const meta = (input.row.custom_metadata && typeof input.row.custom_metadata === 'object' ? input.row.custom_metadata : {}) as Record<string, unknown>
  const str = (v: unknown) => (typeof v === 'string' ? v : null)
  return decideCloseNotice({
    report: {
      reporter_kind: input.row.reporter_kind ?? null,
      source: input.row.source ?? null,
      metadata_source: str(meta.source),
      filed_via: str(meta.filed_via),
      addressable: reporterIsAddressable(input.row.reporter_token_hash),
    },
    closedReason: input.closedReason,
    request: input.request,
    updatesOn: input.settings.updatesOn,
    reviewMode: input.settings.reviewMode,
    by: input.by,
    now: input.now,
  })
}
