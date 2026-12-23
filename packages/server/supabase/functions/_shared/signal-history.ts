/**
 * FILE: packages/server/supabase/functions/_shared/signal-history.ts
 * PURPOSE: What the Signals tab collects, and which guesses keep coming back
 *          (review r7 S3, 2026-12-10; lead, on the owner's delegation).
 *
 * Measured 2026-12-10: the tab said "No signals." without saying whether
 * anything was collected. In the last 7 days 7 of mushi-mushi's 929 sessions
 * counted rage clicks (all 0) and no other app's sessions counted them (web SDK
 * 1.47 not installed). And a guess leaves the tab after 14 days (ADR 0075 §7,
 * kept) while its row stays: nobody added the rows up, so a weak guess that
 * came back every few days looked new each time.
 *
 * Two answers for GET /v1/admin/bug-trail/signals (api/routes/bug-trail.ts):
 *   collection   per source the tab can have (rage clicks counted by the web
 *                SDK, rage and dead clicks from Sentry, the Sentry issues kept
 *                out of Bugs, the code audit): not collected (and why),
 *                collecting and none found, found (how many), or could not be
 *                read. Empty is not an error (three states, never merged).
 *   persistence  per group of guesses (as the tab groups them) over the last
 *                30 days, rows that already left the tab included: the hours
 *                they arrived in (the console counts days in the viewer's time
 *                zone), and how they left. Counts and words only: no
 *                probability (ADR 0133).
 *
 * The SQL is migration 20261216201000_signal_persistence.sql. Each part is
 * read on its own; a failed part is `error` (or null), never "none".
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { readRageCounts, SESSION_WEEK_DAYS, sessionWindowStartIso } from './app-sessions.ts'
import { projectsWithoutVisits } from './count-visits.ts'

/** How far back the tab adds guesses up. */
export const SIGNAL_HISTORY_DAYS = 30
/** The rage-click window: "this week", today and the 6 days before (app-sessions.ts), as Home and Judge N2. */
export const RAGE_WINDOW_DAYS = SESSION_WEEK_DAYS
/** The first web SDK that counts rage clicks per session (changeset session-rage-counts, D26). */
export const RAGE_COUNT_SDK_VERSION = '1.47'
/** Sentry auto-import runs every 15 minutes; a day without one means it is not running for the app. */
export const SENTRY_IMPORT_FRESH_MS = 24 * 3_600_000
/** At most this many groups come back, the ones seen on the most days first. */
export const PERSISTENCE_LIMIT = 200

export type CollectionState = 'not_collected' | 'collecting' | 'found' | 'unknown' | 'error'
export type CollectionSourceId = 'sdk_rage' | 'sentry_behaviour' | 'sentry_kinds' | 'code_audit'
export type NotCollectedReason = 'needs_sdk' | 'needs_sentry' | 'sentry_not_importing' | 'not_run' | 'visits_off'

export interface CollectionSource {
  id: CollectionSourceId
  state: CollectionState
  reason?: NotCollectedReason
  windowDays: number
  /** Guesses found in the window (rage clicks for sdk_rage). */
  found?: number
  /** sdk_rage: sessions in the window, and those whose SDK counted rage clicks. */
  sessions?: number
  counted?: number
  /** sdk_rage: apps in scope whose "Count visits" is off. Their sessions are in neither count. */
  appsOff?: number
  /** sentry_kinds: found per Sentry signal kind. */
  byKind?: Record<string, number>
  /** code_audit: the newest finding ever, when there is none in the window. */
  lastAt?: string | null
}

export interface RageInput {
  sessions: number
  counted: number
  rageClicks: number
  /** Apps in scope with "Count visits" off, and whether that is every one of them. */
  appsOff?: number
  allOff?: boolean
}

/** Rage clicks counted by the web SDK. `null` input = could not read. @internal Exported for tests. */
export function sdkRageSource(input: RageInput | null): CollectionSource {
  const base = { id: 'sdk_rage' as const, windowDays: RAGE_WINDOW_DAYS }
  if (!input) return { ...base, state: 'error' }
  const { sessions, counted, rageClicks } = input
  const off = input.appsOff ? { appsOff: input.appsOff } : {}
  if (input.allOff) return { ...base, state: 'not_collected', reason: 'visits_off', ...off }
  if (counted === 0) return { ...base, state: 'not_collected', reason: 'needs_sdk', sessions, counted, ...off }
  return { ...base, state: rageClicks > 0 ? 'found' : 'collecting', found: rageClicks, sessions, counted, ...off }
}

export interface SentryLink {
  /** Apps in scope with a Sentry organization and token (app or organization defaults). */
  connected: number
  /** Apps whose Sentry auto-import ran in the last day, or that Sentry filed a report for in the window. */
  live: number
}

function sentrySource(id: 'sentry_behaviour' | 'sentry_kinds', link: SentryLink | null, found: number | null): CollectionSource {
  const base = { id, windowDays: SIGNAL_HISTORY_DAYS }
  if (link === null || found === null) return { ...base, state: 'error' }
  // A guess on file proves intake ran, whatever the settings say now.
  if (found > 0) return { ...base, state: 'found', found }
  if (link.live > 0) return { ...base, state: 'collecting', found: 0 }
  return { ...base, state: 'not_collected', reason: link.connected > 0 ? 'sentry_not_importing' : 'needs_sentry' }
}

export interface ArrivalRow {
  project_id: string
  measure: string
  n: number | string
  last_at: string | null
}

/**
 * The four sources from what was read. `arrivals` null = signal_sources could
 * not be read; `rage` null = the session counts could not be read; `sentry`
 * null = the Sentry settings could not be read.
 * @internal Exported for tests.
 */
export function buildCollection(input: {
  rage: RageInput | null
  sentry: SentryLink | null
  arrivals: readonly ArrivalRow[] | null
  now: number
}): CollectionSource[] {
  const { arrivals } = input
  const sum = (pred: (m: string) => boolean) => (arrivals ? arrivals.filter((r) => pred(r.measure)).reduce((n, r) => n + (Number(r.n) || 0), 0) : null)
  const byKind: Record<string, number> = {}
  for (const r of arrivals ?? []) {
    const kind = r.measure.startsWith('arrivals:') ? r.measure.slice('arrivals:'.length) : null
    if (kind && kind !== 'code_audit' && kind !== 'behaviour') byKind[kind] = (byKind[kind] ?? 0) + (Number(r.n) || 0)
  }
  // Sentry filed something for an app in the window: intake runs there, even with no fresh auto-import (a webhook).
  const filedBy = new Set((arrivals ?? []).filter((r) => r.measure === 'sentry_rows' && Number(r.n) > 0).map((r) => r.project_id))
  const sentry = input.sentry ? { connected: input.sentry.connected, live: input.sentry.live + filedBy.size } : null
  const kinds = sentrySource('sentry_kinds', sentry, sum((m) => m.startsWith('arrivals:') && m !== 'arrivals:code_audit' && m !== 'arrivals:behaviour'))
  if (kinds.state === 'found') kinds.byKind = byKind

  const codeFound = sum((m) => m === 'arrivals:code_audit')
  let code: CollectionSource
  if (codeFound === null) code = { id: 'code_audit', windowDays: SIGNAL_HISTORY_DAYS, state: 'error' }
  else if (codeFound > 0) code = { id: 'code_audit', windowDays: SIGNAL_HISTORY_DAYS, state: 'found', found: codeFound }
  else {
    const ever = (arrivals ?? []).filter((r) => r.measure === 'code_audit_ever').map((r) => r.last_at).filter((v): v is string => !!v).sort().at(-1) ?? null
    // No finding in 30 days: a run that finds nothing leaves no row, so this cannot say whether it ran.
    code = ever
      ? { id: 'code_audit', windowDays: SIGNAL_HISTORY_DAYS, state: 'unknown', found: 0, lastAt: ever }
      : { id: 'code_audit', windowDays: SIGNAL_HISTORY_DAYS, state: 'not_collected', reason: 'not_run' }
  }

  return [
    sdkRageSource(input.rage),
    sentrySource('sentry_behaviour', sentry, sum((m) => m === 'arrivals:behaviour')),
    kinds,
    code,
  ]
}

export interface SentrySettingsRow {
  project_id: string
  sentry_org_slug?: string | null
  sentry_auth_token_ref?: string | null
  sentry_auto_import_last_at?: string | null
}

function present(v: string | null | undefined): boolean {
  return typeof v === 'string' && v.trim().length > 0
}

/**
 * Connected = an organization slug and a token, on the app or its
 * organization's defaults (the Sentry card's two required fields,
 * setup-signals.ts deriveIntegrationSignals). Live = the auto-import ran in
 * the last day. @internal Exported for tests.
 */
export function sentryLink(input: {
  projects: ReadonlyArray<{ id: string; organization_id: string | null }>
  settings: readonly SentrySettingsRow[]
  orgs: ReadonlyArray<{ organization_id: string; sentry_org_slug?: string | null; sentry_auth_token_ref?: string | null }>
  now: number
}): SentryLink {
  const settingsBy = new Map(input.settings.map((s) => [s.project_id, s]))
  const orgBy = new Map(input.orgs.map((o) => [o.organization_id, o]))
  let connected = 0
  let live = 0
  for (const p of input.projects) {
    const s = settingsBy.get(p.id)
    const o = p.organization_id ? orgBy.get(p.organization_id) : undefined
    if ((present(s?.sentry_org_slug) || present(o?.sentry_org_slug)) && (present(s?.sentry_auth_token_ref) || present(o?.sentry_auth_token_ref))) connected++
    const at = Date.parse(s?.sentry_auto_import_last_at ?? '')
    if (Number.isFinite(at) && input.now - at <= SENTRY_IMPORT_FRESH_MS) live++
  }
  return { connected, live }
}

export interface PersistenceGroup {
  projectId: string
  projectName: string | null
  kind: string
  leadId: string
  headline: string
  /** The hours (UTC, ISO) a guess of this group arrived in, oldest first. */
  hours: string[]
  /** Distinct UTC days (the console recounts in the viewer's own days). */
  utcDays: number
  arrivals: number
  /** Still on the Signals tab now. */
  onList: number
  /** Left after 14 days with no decision (signal_expired_at). */
  expired: number
  /** Dismissed by a person, an agent or an expiry close (not Mushi Mushi's own clean-up; the same split as signal_trail). */
  dismissed: number
  /** Cleared by Mushi Mushi's own clean-up (duplicates, the open cap). */
  cleared: number
  promoted: number
  firstAt: string
  lastAt: string
}

const num = (v: unknown) => Number(v) || 0

/** One row of signal_persistence as the API sends it. @internal Exported for tests. */
export function persistenceGroupOf(r: Record<string, unknown>): PersistenceGroup {
  const hours = Array.isArray(r.hours) ? (r.hours as unknown[]).map((h) => new Date(String(h)).toISOString()) : []
  return {
    projectId: String(r.project_id),
    projectName: typeof r.project_name === 'string' ? r.project_name : null,
    kind: String(r.kind),
    leadId: String(r.lead_id),
    headline: String(r.headline ?? 'Untitled'),
    hours,
    utcDays: num(r.utc_days),
    arrivals: num(r.arrivals),
    onList: num(r.on_list),
    expired: num(r.expired),
    dismissed: num(r.dismissed),
    cleared: num(r.cleared),
    promoted: num(r.promoted),
    firstAt: new Date(String(r.first_at)).toISOString(),
    lastAt: new Date(String(r.last_at)).toISOString(),
  }
}

export interface SignalHistory {
  collection: CollectionSource[]
  persistence: { windowDays: number; groups: PersistenceGroup[]; truncated: boolean } | null
}

type Db = SupabaseClient

async function readRage(db: Db, inScope: string[], now: number): Promise<RageInput | null> {
  // The same reader and window as Judge N2 (review r8 #13): both said "this week" over different starts.
  // An app with "Count visits" off is left out: its count would be a zero, or visits from before.
  const off = await projectsWithoutVisits(db, inScope)
  const ids = inScope.filter((id) => !off.has(id))
  if (ids.length === 0) return { sessions: 0, counted: 0, rageClicks: 0, appsOff: off.size, allOff: true }
  const c = await readRageCounts(db, ids, sessionWindowStartIso(RAGE_WINDOW_DAYS, new Date(now)))
  return c ? { sessions: c.sessions, counted: c.counted, rageClicks: c.rageClicks, ...(off.size > 0 ? { appsOff: off.size } : {}) } : null
}

async function readSentryLink(db: Db, ids: string[], now: number): Promise<SentryLink | null> {
  const [projects, settings] = await Promise.all([
    db.from('projects').select('id, organization_id').in('id', ids),
    db.from('project_settings').select('project_id, sentry_org_slug, sentry_auth_token_ref, sentry_auto_import_last_at').in('project_id', ids),
  ])
  if (projects.error || settings.error) return null
  const projectRows = (projects.data ?? []) as Array<{ id: string; organization_id: string | null }>
  const orgIds = [...new Set(projectRows.map((p) => p.organization_id).filter((v): v is string => !!v))]
  let orgs: Array<{ organization_id: string; sentry_org_slug?: string | null; sentry_auth_token_ref?: string | null }> = []
  if (orgIds.length > 0) {
    const res = await db.from('organization_integration_settings').select('organization_id, sentry_org_slug, sentry_auth_token_ref').in('organization_id', orgIds)
    if (res.error) return null
    orgs = (res.data ?? []) as typeof orgs
  }
  return sentryLink({ projects: projectRows, settings: (settings.data ?? []) as SentrySettingsRow[], orgs, now })
}

/** Both answers for the apps in scope. Never throws: a part that cannot be read is `error` or null. */
export async function readSignalHistory(db: Db, projectIds: string[], now = Date.now()): Promise<SignalHistory> {
  if (projectIds.length === 0) {
    return { collection: buildCollection({ rage: { sessions: 0, counted: 0, rageClicks: 0 }, sentry: { connected: 0, live: 0 }, arrivals: [], now }), persistence: { windowDays: SIGNAL_HISTORY_DAYS, groups: [], truncated: false } }
  }
  const since = new Date(now - SIGNAL_HISTORY_DAYS * 86_400_000).toISOString()
  const safe = <T>(p: PromiseLike<T>): Promise<T | null> => Promise.resolve(p).then((v) => v, () => null)
  const [rage, sentry, sources, groups] = await Promise.all([
    safe(readRage(db, projectIds, now)),
    safe(readSentryLink(db, projectIds, now)),
    safe(db.rpc('signal_sources', { p_project_ids: projectIds, p_since: since })),
    safe(db.rpc('signal_persistence', { p_project_ids: projectIds, p_since: since, p_limit: PERSISTENCE_LIMIT })),
  ])
  const arrivals = sources && !sources.error ? ((sources.data ?? []) as ArrivalRow[]) : null
  const persisted = groups && !groups.error ? ((groups.data ?? []) as Array<Record<string, unknown>>).map(persistenceGroupOf) : null
  return {
    collection: buildCollection({ rage, sentry, arrivals, now }),
    persistence: persisted ? { windowDays: SIGNAL_HISTORY_DAYS, groups: persisted, truncated: persisted.length >= PERSISTENCE_LIMIT } : null,
  }
}
