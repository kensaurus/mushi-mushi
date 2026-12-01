// ============================================================
// reporter-update-funnel.ts — did the people who reported bugs hear back?
//
// The console's Reporter updates page (console journeys 2026-10-27) leads
// with a funnel counted in bug reports, not messages:
//   told    — reports whose reporter was sent at least one update
//             (held and discarded Outbox rows never reached them);
//   opened  — of those, reports where the reporter opened an update;
//   replied — of those told, reports where the reporter wrote back after
//             the first update (reports.last_reporter_reply_at).
//
// Only reports a person sent count (live walk 2026-12-01, glot.it: "Told
// 500 · Opened 0 · Replied 0"). An error or crash the SDK captured on its
// own still has a reporter token, so it gets updates, but nobody wrote it
// and nobody will open them. Those reports are counted apart (`leftOut`).
// ============================================================

import type { getServiceClient } from './db.ts'
import { reportFromPerson } from './bug-state.ts'
import { reportSourceKindOf } from './report-source-kind.ts'

export interface ReporterUpdateFunnel {
  told: number
  opened: number
  replied: number
  /** Told reports left out because no person wrote them (auto-captured errors, checks, test reports). */
  leftOut?: number
}

/** The report columns the funnel reads (aliases match bug-state's list input). */
export interface FunnelReportRow {
  id: string
  last_reporter_reply_at: string | null
  source?: string | null
  proactive_trigger?: string | null
  metadata_source?: string | null
}

/**
 * A person wrote this report and is a real reporter: not an error the SDK
 * captured on its own, not a check, and not the console's test report.
 */
export function isPersonSentReport(r: Pick<FunnelReportRow, 'source' | 'proactive_trigger' | 'metadata_source'>): boolean {
  return reportFromPerson(r) && reportSourceKindOf(r) !== 'test'
}

export interface FunnelNotificationRow {
  report_id: string | null
  read_at: string | null
  created_at: string
  status?: string | null
}

/** Pure: reports told / opened, and the first update each report got. */
export function toldReports(rows: readonly FunnelNotificationRow[]): { firstToldAt: Map<string, string>; opened: Set<string> } {
  const firstToldAt = new Map<string, string>()
  const opened = new Set<string>()
  for (const r of rows) {
    if (!r.report_id || r.status === 'held' || r.status === 'discarded') continue
    const prev = firstToldAt.get(r.report_id)
    if (!prev || r.created_at < prev) firstToldAt.set(r.report_id, r.created_at)
    if (r.read_at) opened.add(r.report_id)
  }
  return { firstToldAt, opened }
}

/**
 * Pure: the funnel, given each told report's last reporter reply (or null).
 * `personSent`, when given, keeps only those report ids; the rest are `leftOut`.
 */
export function reporterUpdateFunnel(
  rows: readonly FunnelNotificationRow[],
  lastReplyAt: ReadonlyMap<string, string | null>,
  personSent?: ReadonlySet<string>,
): ReporterUpdateFunnel {
  const { firstToldAt, opened } = toldReports(rows)
  let told = 0
  let openedCount = 0
  let replied = 0
  let leftOut = 0
  for (const [reportId, toldAt] of firstToldAt) {
    if (personSent && !personSent.has(reportId)) {
      leftOut += 1
      continue
    }
    told += 1
    if (opened.has(reportId)) openedCount += 1
    const reply = lastReplyAt.get(reportId)
    if (reply && reply >= toldAt) replied += 1
  }
  return { told, opened: openedCount, replied, leftOut }
}

const REPLY_CHUNK = 100

type Db = ReturnType<typeof getServiceClient>

/**
 * The funnel for these notification rows: reads each told report's last
 * reporter reply in chunks (an `in` list stays short). `null` when a read
 * fails, so the console says the funnel is unknown instead of "0 replied".
 */
export async function readReporterUpdateFunnel(db: Db, rows: readonly FunnelNotificationRow[]): Promise<ReporterUpdateFunnel | null> {
  const ids = [...toldReports(rows).firstToldAt.keys()]
  const lastReplyAt = new Map<string, string | null>()
  const personSent = new Set<string>()
  for (let i = 0; i < ids.length; i += REPLY_CHUNK) {
    const chunk = ids.slice(i, i + REPLY_CHUNK)
    const { data, error } = await db.from('reports').select(FUNNEL_REPORT_COLUMNS).in('id', chunk)
    if (error) return null
    for (const r of (data ?? []) as unknown as FunnelReportRow[]) {
      lastReplyAt.set(r.id, r.last_reporter_reply_at)
      if (isPersonSentReport(r)) personSent.add(r.id)
    }
  }
  return reporterUpdateFunnel(rows, lastReplyAt, personSent)
}

/** @internal Exported for unit tests only. */
export const FUNNEL_REPORT_COLUMNS = 'id, last_reporter_reply_at, source, proactive_trigger, metadata_source:custom_metadata->>source'
