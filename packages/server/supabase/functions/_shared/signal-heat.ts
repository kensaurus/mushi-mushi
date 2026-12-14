/**
 * FILE: packages/server/supabase/functions/_shared/signal-heat.ts
 * PURPOSE: The Signals tab's 30-day strip per screen (owner's North Star UI spec, 2026-12-14,
 *          §3.5, G4, G10, T10). For each screen, per hour of the last 30 days: whether anything
 *          watched it (a measured hour) and how many weak signals arrived on it. The console
 *          buckets the hours into the viewer's own days (lib/signalHeat.ts), as "Keeps coming
 *          back" does, so the two never count a day differently.
 *
 *   Measured  a visit that started on the screen in a web SDK that counts rage clicks
 *             (`end_user_sessions.rage_clicks` not null, SDK 1.47+, bots left out). Nothing
 *             else proves a screen was watched on a given day: Sentry stores no per-screen
 *             proof that it was looking, so a Sentry signal can make a day amber but a quiet
 *             Sentry day never reads "measured, none" (G4: not measured is not zero).
 *   Signals   machine guesses that arrived on the screen (the same guesses as
 *             signal_persistence and the Signals tab: _shared/report-signal.ts isMachineGuess,
 *             the test and seed rows left out), plus every counted visit that found a rage
 *             click (once per visit). A day the SDK watched and found something is never grey.
 *
 *   Rows leave, days stay (G10): a guess leaves the list 14 days after it arrived, but its
 *   report row stays (mushi.expire_signals only stamps `signal_expired_at`; a dismissal or a
 *   promotion changes its status or lane, never deletes it). So this reads every guess that
 *   arrived in the window, whatever happened to it after, and needs no table of its own.
 *   Measured 2026-12-14: no app has a retention policy (default 365 days), so 30 days of rows
 *   are always there.
 *
 *   Code-audit findings name files, not screens: they get their own row. A guess with no page
 *   address gets one too. Neither is ever measured (nothing says when the audit looked).
 *
 * Cheap on Small compute: two indexed reads ((project_id, started_at) on end_user_sessions,
 * (project_id, created_at) on reports), counted sessions and guesses only, paged with a cap.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { normalizeRoute } from './project-home.ts'
import { isMachineGuess } from './report-signal.ts'

/** The strip's width in days (spec §3.5). */
export const HEAT_DAYS = 30
/** Screens shown, the ones with signals on the most days first; the rest are counted. */
export const HEAT_SCREENS_MAX = 12
/** Read one more day than the strip so the viewer's earliest day is whole in any time zone. */
const READ_DAYS = HEAT_DAYS + 1
const PAGE = 1000
/** Caps on rows read; past one the answer says `capped` instead of counting short. */
const MAX_SESSION_ROWS = 20_000
const MAX_GUESS_ROWS = 5_000
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

/** Seed and test reports every Signals read leaves out (signal_persistence). */
const NOT_REAL_SOURCES: ReadonlySet<string> = new Set(['admin_test_report', 'mushi-marketing-seed', 'mushi_sample'])

/** A row that is not a screen. */
export type HeatRowKind = 'screen' | 'code_audit' | 'no_page'

export interface HeatRow {
  kind: HeatRowKind
  /** The screen's path (`/reports/:id`); null for the two rows that are not screens. */
  route: string | null
  /** Hours (UTC, ISO) a counted visit started on the screen, oldest first. */
  measured: string[]
  /** Signals per hour (UTC, ISO), oldest first. */
  signals: Array<[hour: string, count: number]>
}

export interface SignalHeat {
  windowDays: number
  rows: HeatRow[]
  /** Screens with a measured hour or a signal that the strip leaves out (HEAT_SCREENS_MAX). */
  moreScreens: number
  /** A read hit its cap: the counts may be short. */
  capped: boolean
}

export interface HeatSessionRow {
  entry_route: string | null
  started_at: string
  rage_clicks: number | null
}

export interface HeatGuessRow {
  source: string | null
  signal_kind: string | null
  description: string | null
  url: string | null
  created_at: string
  meta_source?: string | null
}

function hourOf(iso: string): string | null {
  const t = Date.parse(iso)
  return Number.isFinite(t) ? new Date(Math.floor(t / HOUR_MS) * HOUR_MS).toISOString() : null
}

interface Acc {
  kind: HeatRowKind
  route: string | null
  measured: Set<string>
  signals: Map<string, number>
}

function bump(map: Map<string, number>, hour: string) {
  map.set(hour, (map.get(hour) ?? 0) + 1)
}

/** Distinct UTC days with a signal: the order only (the console recounts in the viewer's days). */
function signalDays(a: Acc): number {
  return new Set([...a.signals.keys()].map((h) => h.slice(0, 10))).size
}

/**
 * The strip from the rows read. Pure.
 * @internal Exported for tests.
 */
export function buildSignalHeat(input: {
  sessions: readonly HeatSessionRow[]
  guesses: readonly HeatGuessRow[]
  capped?: boolean
  screensMax?: number
}): SignalHeat {
  const screens = new Map<string, Acc>()
  const screen = (route: string): Acc => {
    let a = screens.get(route)
    if (!a) {
      a = { kind: 'screen', route, measured: new Set(), signals: new Map() }
      screens.set(route, a)
    }
    return a
  }
  const codeAudit: Acc = { kind: 'code_audit', route: null, measured: new Set(), signals: new Map() }
  const noPage: Acc = { kind: 'no_page', route: null, measured: new Set(), signals: new Map() }

  for (const s of input.sessions) {
    // Only a visit whose SDK counted rage clicks watched its screen.
    if (s.rage_clicks == null) continue
    const route = normalizeRoute(s.entry_route)
    const hour = hourOf(s.started_at)
    if (!route || !hour) continue
    const a = screen(route)
    a.measured.add(hour)
    if (s.rage_clicks > 0) bump(a.signals, hour)
  }

  for (const g of input.guesses) {
    if (g.meta_source && NOT_REAL_SOURCES.has(g.meta_source)) continue
    if (!isMachineGuess(g)) continue
    const hour = hourOf(g.created_at)
    if (!hour) continue
    if (g.source === 'code_audit') {
      bump(codeAudit.signals, hour)
      continue
    }
    const route = normalizeRoute(g.url)
    bump(route ? screen(route).signals : noPage.signals, hour)
  }

  const max = input.screensMax ?? HEAT_SCREENS_MAX
  const ranked = [...screens.values()].sort(
    (a, b) => signalDays(b) - signalDays(a) || b.measured.size - a.measured.size || (a.route ?? '').localeCompare(b.route ?? ''),
  )
  const out = (a: Acc): HeatRow => ({
    kind: a.kind,
    route: a.route,
    measured: [...a.measured].sort(),
    signals: [...a.signals.entries()].sort((x, y) => x[0].localeCompare(y[0])),
  })
  const rows = ranked.slice(0, max).map(out)
  for (const extra of [codeAudit, noPage]) if (extra.signals.size > 0) rows.push(out(extra))
  return { windowDays: HEAT_DAYS, rows, moreScreens: Math.max(0, ranked.length - max), capped: Boolean(input.capped) }
}

type Db = SupabaseClient

async function readPaged<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: unknown }>, cap: number): Promise<{ rows: T[]; capped: boolean } | null> {
  const rows: T[] = []
  for (let from = 0; ; from += PAGE) {
    if (from >= cap) return { rows, capped: true }
    const { data, error } = await page(from, from + PAGE - 1)
    if (error) return null
    const got = (data ?? []) as T[]
    rows.push(...got)
    if (got.length < PAGE) return { rows, capped: false }
  }
}

/**
 * The strip for the apps in scope. Null when a read failed: the console then says it could not
 * read the strip, never that nothing happened.
 */
export async function readSignalHeat(db: Db, projectIds: string[], now = Date.now()): Promise<SignalHeat | null> {
  if (projectIds.length === 0) return buildSignalHeat({ sessions: [], guesses: [] })
  const since = new Date(now - READ_DAYS * DAY_MS).toISOString()
  const [sessions, guesses] = await Promise.all([
    readPaged<HeatSessionRow>(
      (from, to) =>
        db.from('end_user_sessions').select('entry_route, started_at, rage_clicks')
          .in('project_id', projectIds).gte('started_at', since).eq('is_bot', false).not('rage_clicks', 'is', null)
          .order('started_at', { ascending: true }).range(from, to),
      MAX_SESSION_ROWS,
    ),
    readPaged<HeatGuessRow>(
      (from, to) =>
        db.from('reports')
          .select('source, signal_kind, description, url:environment->>url, created_at, meta_source:custom_metadata->>source')
          .in('project_id', projectIds).gte('created_at', since)
          // The machine-guess predicate, narrowed in SQL; isMachineGuess decides exactly.
          .or('source.eq.code_audit,signal_kind.not.is.null,and(source.eq.sentry,description.ilike.rage*),and(source.eq.sentry,description.ilike.dead*)')
          .order('created_at', { ascending: true }).range(from, to),
      MAX_GUESS_ROWS,
    ),
  ]).then((r) => r, () => [null, null] as const)
  if (!sessions || !guesses) return null
  return buildSignalHeat({ sessions: sessions.rows, guesses: guesses.rows, capped: sessions.capped || guesses.capped })
}
