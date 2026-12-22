/**
 * FILE: packages/server/supabase/functions/_shared/looked-again.ts
 * PURPOSE: Of the shipped fixes nobody confirmed, which did something look at again after they went
 *          live, and what did it see? (owner's recheck 2026-12-16: "5 of 74 confirmed" read as 69
 *          failures; ADR 0139 says what confirms.)
 *
 *   came_back  The problem was seen after the fix went live: the report was reopened, its reporter
 *              said "not fixed", its error was seen again, its acceptance check failed, or a later
 *              page check found the same problem on one of the same pages.
 *   not_seen   Something looked and did not see it, which is not proof (ADR 0139): its acceptance
 *              check passed, or later page checks scored every page it was on.
 *   (absent)   No chance yet: not live, nothing ran, or only some of its pages were looked at.
 *
 * Asking the reporter is not a look: an unanswered question confirms and denies nothing. Anything
 * from before the fix went live counts for nothing.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

export type LookedAgain = 'came_back' | 'not_seen'

const ID_CHUNK = 100
const PAGE = 1000
/** Later page checks read, newest first, and the scored pages of those. */
const MAX_RUNS = 100
const MAX_SURFACES = 10_000

interface PageCheckFinding {
  patternKey?: string
  pages?: Array<{ key?: string }> | null
}

/** One page, one key: checks have written `/team?view=audit`, `/team_view_audit` and `team-view-audit`. */
export function pageKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'home'
}

const pagesOf = (findings: unknown, patternKey: string): Set<string> =>
  new Set((Array.isArray(findings) ? (findings as PageCheckFinding[]) : []).filter((f) => f.patternKey === patternKey).flatMap((f) => f.pages ?? []).flatMap((p) => (p.key ? [pageKey(p.key)] : [])))

/** A page-check problem's outcome from the checks captured after its fix went live. Pure. */
export function pageCheckOutcome(patternKey: string, pages: ReadonlySet<string>, later: ReadonlyArray<{ findings: unknown; scored: ReadonlySet<string> }>): LookedAgain | null {
  if (pages.size === 0) return null
  // The same pattern on another page is another problem.
  if (later.some((run) => [...pagesOf(run.findings, patternKey)].some((p) => pages.has(p)))) return 'came_back'
  return [...pages].every((p) => later.some((run) => run.scored.has(p))) ? 'not_seen' : null
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

function rowsOf<T>(res: { data: unknown; error: { message: string } | null }): T[] {
  if (res.error) throw new Error(res.error.message)
  return (res.data ?? []) as T[]
}

/**
 * What looked at each fix again. `live`: report id → when its fix went live, for the shipped fixes
 * nobody confirmed. Throws when a read fails: the split is then left out, never guessed.
 */
export async function readLookedAgain(db: SupabaseClient, projectId: string, live: ReadonlyMap<string, string>): Promise<Map<string, LookedAgain>> {
  const out = new Map<string, LookedAgain>()
  const after = (at: string | null | undefined, id: string) => !!at && Date.parse(at) >= Date.parse(live.get(id)!)
  // Seen again beats a clean look, whichever was read first.
  const note = (id: string, seen: LookedAgain) => { if (out.get(id) !== 'came_back') out.set(id, seen) }
  const pageChecks: Array<{ id: string; pattern: string; run: string }> = []

  for (const part of chunk([...live.keys()], ID_CHUNK)) {
    const [reports, stories, links] = await Promise.all([
      db.from('reports').select('id, source, pattern_key, reopened_at, regression_count, custom_metadata').in('id', part),
      db.from('qa_stories').select('id, origin_report_id').eq('project_id', projectId).in('origin_report_id', part).limit(PAGE),
      db.from('report_external_issues').select('report_id, last_seen_at').eq('project_id', projectId).eq('system', 'sentry').in('report_id', part).limit(PAGE),
    ])
    type ReportRow = { id: string; source: string | null; pattern_key: string | null; reopened_at: string | null; regression_count: number | null; custom_metadata: { run?: unknown } | null }
    for (const r of rowsOf<ReportRow>(reports)) {
      if (after(r.reopened_at, r.id) || (r.regression_count ?? 0) > 0) note(r.id, 'came_back')
      const run = r.custom_metadata?.run
      if (r.source === 'ux_scorecard' && r.pattern_key && typeof run === 'string') pageChecks.push({ id: r.id, pattern: r.pattern_key, run })
    }
    for (const l of rowsOf<{ report_id: string; last_seen_at: string | null }>(links)) if (after(l.last_seen_at, l.report_id)) note(l.report_id, 'came_back')
    const reportOf = new Map(rowsOf<{ id: string; origin_report_id: string }>(stories).map((s) => [s.id, s.origin_report_id]))
    for (const ids of chunk([...reportOf.keys()], ID_CHUNK)) {
      const runs = await db.from('qa_story_runs').select('story_id, status, finished_at').in('story_id', ids).in('status', ['passed', 'failed']).order('finished_at', { ascending: false }).limit(PAGE)
      for (const r of rowsOf<{ story_id: string; status: string; finished_at: string | null }>(runs)) {
        const id = reportOf.get(r.story_id)!
        if (after(r.finished_at, id)) note(id, r.status === 'failed' ? 'came_back' : 'not_seen')
      }
    }
  }
  if (pageChecks.length > 0) await notePageChecks(db, projectId, live, pageChecks, note)
  return out
}

/** The page checks (UX scorecard) captured since: what they found again, and the pages they scored. */
async function notePageChecks(db: SupabaseClient, projectId: string, live: ReadonlyMap<string, string>, reports: ReadonlyArray<{ id: string; pattern: string; run: string }>, note: (id: string, seen: LookedAgain) => void): Promise<void> {
  const since = reports.map((r) => live.get(r.id)!).sort()[0]!
  const runs = () => db.from('ux_runs').select('id, local_run_id, started_at, captured_at, findings').eq('project_id', projectId).eq('kind', 'scorecard')
  type RunRow = { id: string; local_run_id: string; started_at: string; captured_at: string | null; findings: unknown }
  const [first, later] = await Promise.all([
    runs().in('local_run_id', [...new Set(reports.map((r) => r.run))]).limit(MAX_RUNS),
    runs().eq('status', 'done').gte('started_at', since).order('started_at', { ascending: false }).limit(MAX_RUNS),
  ])
  const firstOf = new Map(rowsOf<RunRow>(first).map((r) => [r.local_run_id, r.findings]))
  const laterRuns = rowsOf<RunRow>(later).map((r) => ({ id: r.id, at: r.captured_at ?? r.started_at, findings: r.findings, scored: new Set<string>() }))
  const byId = new Map(laterRuns.map((r) => [r.id, r]))
  if (byId.size === 0) return
  for (let from = 0; from < MAX_SURFACES; from += PAGE) {
    const page = rowsOf<{ run_id: string; path: string | null; surface_key: string }>(await db.from('ux_surfaces').select('run_id, path, surface_key').in('run_id', [...byId.keys()]).not('score', 'is', null).order('id', { ascending: true }).range(from, from + PAGE - 1))
    for (const s of page) byId.get(s.run_id)?.scored.add(pageKey(s.path ?? s.surface_key))
    if (page.length < PAGE) break
  }
  for (const r of reports) {
    const seen = pageCheckOutcome(r.pattern, pagesOf(firstOf.get(r.run), r.pattern), laterRuns.filter((run) => Date.parse(run.at) >= Date.parse(live.get(r.id)!)))
    if (seen) note(r.id, seen)
  }
}
