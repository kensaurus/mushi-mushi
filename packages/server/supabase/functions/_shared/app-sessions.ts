/**
 * FILE: packages/server/supabase/functions/_shared/app-sessions.ts
 * PURPOSE: One definition of an app session, its window and its page paths
 *          (review r8 #13 #30, 2026-12-11).
 *
 * The walk read six session figures for one app: Home "App sessions this week
 * 750", Signals "23 of 942 sessions this week", Overview "941 sessions", User
 * activity "1.1k (30d)", Journeys 21, Judge "27 visits". Home counted UTC days
 * (today and the 6 before) with bots; Signals, Judge and Overview counted the
 * last 168 hours without bots. At 00:25 UTC Home's week was 6 days long.
 *
 *   App session   an end_user_sessions row whose is_bot is false (the web SDK
 *                 starts one per visit; automated agents are marked is_bot).
 *   N-day window  reportWindowStartIso(N): UTC midnight N-1 days ago, so "this
 *                 week" / "last 7 days" is today plus the 6 days before. The
 *                 bug counts and /reports?days=N use the same start, and so do
 *                 the SQL summaries (migration 20261216211000).
 *
 * canonicalRoute: the console moved from kensaur.us/mushi-mushi/admin to its
 * own host (ADR 0091), so one page was counted under two paths ("/reports" and
 * "/mushi-mushi/admin/reports"). Read side only: stored rows keep their path.
 * The same rule is in SQL as public.app_route_key (that migration).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { reportWindowStartIso } from './report-list-filters.ts'

/** "This week" in every session count. */
export const SESSION_WEEK_DAYS = 7

/** Start of an N-day session window: the report windows' start (UTC midnight, today included). */
export function sessionWindowStartIso(days: number, now: Date = new Date()): string {
  return reportWindowStartIso(days, now)
}

/** The console's old base path (ADR 0091). Only Mushi Mushi's own app has rows under it. */
export const RETIRED_CONSOLE_BASE = '/mushi-mushi/admin'
const RETIRED_BASE_RE = /^\/mushi-mushi\/admin(?=\/|$)/

/** One page, one path: "/mushi-mushi/admin/reports" → "/reports", "/mushi-mushi/admin" → "/". */
export function canonicalRoute(route: string): string {
  if (!RETIRED_BASE_RE.test(route)) return route
  return route.replace(RETIRED_BASE_RE, '') || '/'
}

export interface RageCounts {
  /** App sessions in the window. */
  sessions: number
  /** Those whose SDK counted rage taps (rage_clicks not null: web SDK 1.47 or later). */
  counted: number
  rageClicks: number
  /** The newest counted session's start. */
  lastAt: string | null
}

export interface SessionVitals {
  /** App sessions in the window. */
  sessions: number
  /** Those that carried at least one of the three. */
  measured: number
  lcp: number[]
  cls: number[]
  inp: number[]
  /** The newest measured session's start. */
  lastAt: string | null
}

/** The newest measured sessions read for a percentile: past it the sample is the newest ones, which a percentile allows. */
const MAX_VITAL_ROWS = 5_000

/**
 * Page vitals of ordinary visits in the window (N2): every human session whose SDK measured them,
 * whoever reported or not. Null when a read failed.
 */
export async function readSessionVitals(db: SupabaseClient, projectIds: readonly string[], since: string): Promise<SessionVitals | null> {
  const all = await db.from('end_user_sessions').select('id', { count: 'exact', head: true }).in('project_id', [...projectIds]).gte('started_at', since).eq('is_bot', false)
  if (all.error) return null
  const out: SessionVitals = { sessions: all.count ?? 0, measured: 0, lcp: [], cls: [], inp: [], lastAt: null }
  for (let from = 0; from < MAX_VITAL_ROWS; from += PAGE) {
    const { data, error } = await db.from('end_user_sessions').select('lcp_ms, cls, inp_ms, started_at')
      .in('project_id', [...projectIds]).gte('started_at', since).eq('is_bot', false).or('lcp_ms.not.is.null,cls.not.is.null,inp_ms.not.is.null')
      .order('started_at', { ascending: false })
      .range(from, from + PAGE - 1)
    if (error) return null
    const page = (data ?? []) as Array<{ lcp_ms: number | null; cls: number | string | null; inp_ms: number | null; started_at: string }>
    out.lastAt ??= page[0]?.started_at ?? null
    out.measured += page.length
    for (const r of page) {
      if (r.lcp_ms != null) out.lcp.push(r.lcp_ms)
      if (r.cls != null) out.cls.push(Number(r.cls))
      if (r.inp_ms != null) out.inp.push(r.inp_ms)
    }
    if (page.length < PAGE) break
  }
  return out
}

/** Sessions with a rage tap read to sum them; past it the sum is unknown, so null. */
const MAX_RAGE_ROWS = 20_000
const PAGE = 1000

/**
 * Rage taps in the window, for Signals and promise health (Judge N2) alike: both said "this
 * week" / "last 7 days" over different starts. Null when any part could not be read or there
 * are more rage sessions than MAX_RAGE_ROWS (a partial sum would understate the rate).
 */
export async function readRageCounts(db: SupabaseClient, projectIds: readonly string[], since: string): Promise<RageCounts | null> {
  const sessions = () => db.from('end_user_sessions').select('id', { count: 'exact', head: true }).in('project_id', [...projectIds]).gte('started_at', since).eq('is_bot', false)
  const [all, counted, newest] = await Promise.all([
    sessions(),
    sessions().not('rage_clicks', 'is', null),
    db.from('end_user_sessions').select('started_at').in('project_id', [...projectIds]).gte('started_at', since).eq('is_bot', false).not('rage_clicks', 'is', null)
      .order('started_at', { ascending: false }).limit(1),
  ])
  if (all.error || counted.error || newest.error) return null
  let rageClicks = 0
  for (let from = 0; ; from += PAGE) {
    if (from >= MAX_RAGE_ROWS) return null
    const { data, error } = await db.from('end_user_sessions').select('rage_clicks')
      .in('project_id', [...projectIds]).gte('started_at', since).eq('is_bot', false).gt('rage_clicks', 0)
      .order('started_at', { ascending: false })
      .range(from, from + PAGE - 1)
    if (error) return null
    const page = (data ?? []) as Array<{ rage_clicks: number | null }>
    for (const r of page) rageClicks += r.rage_clicks ?? 0
    if (page.length < PAGE) break
  }
  const lastAt = ((newest.data ?? []) as Array<{ started_at: string }>)[0]?.started_at ?? null
  return { sessions: all.count ?? 0, counted: counted.count ?? 0, rageClicks, lastAt }
}
