/**
 * A combined fix (ADR 0111): its children carry the lead's pull request URL,
 * branch and state, so every lookup that treats one attempt as "the PR" reads
 * lead rows only (combined_into IS NULL). Otherwise a webhook, a sweep or a
 * review would pick a child (`.limit(1)` newest first) or handle one PR once
 * per report. Each named lookup must keep its filter; and one report's own fix
 * never reuses or closes a combined PR.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.hoisted(() => {
  ;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: () => undefined } }
})
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})

import { loadReportFixPrs } from '../../supabase/functions/_shared/fix-supersede.ts'

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')
const read = (rel: string) => readFileSync(resolve(FUNCTIONS, rel), 'utf8')

/** The text of the query chain that starts at `anchor` (up to the next `;` or blank line). */
function chainAt(src: string, anchor: string, nth = 0): string {
  let at = -1
  for (let i = 0; i <= nth; i++) at = src.indexOf(anchor, at + 1)
  expect(at, `anchor not found: ${anchor}`).toBeGreaterThan(-1)
  const start = src.lastIndexOf('await', at)
  // The statement's end: a `;` that closes a line (a comment inside the chain may hold one).
  const m = /;[ \t]*(\r?\n|$)/.exec(src.slice(at))
  const end = m ? at + m.index : src.length
  return src.slice(Math.max(start, at - 600), end)
}

const LEAD_ONLY: Array<[file: string, anchor: string, nth?: number]> = [
  ['webhooks-github-indexer/index.ts', ".eq('branch_name', headRef)"],
  ['webhooks-github-indexer/index.ts', ".eq('report_id', parsed.reportId)"],
  ['webhooks-github-indexer/index.ts', ".in('pr_url', prUrlForms)", 0],
  ['webhooks-github-indexer/index.ts', ".in('pr_url', prUrlForms)", 1],
  ['webhooks-github-indexer/index.ts', "select('id, project_id, check_run_status, check_run_conclusion, ci_infra')"],
  ['webhooks-github-indexer/index.ts', ".eq('branch', branch)"],
  ['_shared/agent-adapters.ts', ".neq('id', target.attemptId)"],
  ['_shared/fix-review-db.ts', ".eq('pr_number', input.number)"],
  ['api/routes/ci-job-debug.ts', ".eq('pr_number', row.pr_number)"],
  ['_shared/ci-steps.ts', '.or(sweepDueFilter(nowMs))'],
  ['_shared/fix-release-ship.ts', '.gte(\'created_at\', new Date(openedSince).toISOString())'],
  ['_shared/fix-release-ship.ts', 'BACKFILL_WINDOW_DAYS * DAY_MS).toISOString())'],
  ['agent-pr-review/index.ts', '.in(\'agent\', [...DISPATCHABLE_CLOUD_AGENTS, ...FIX_WORKER_AGENTS])'],
  ['agent-status-poll/index.ts', ".lt('started_at', maxAgeIso)"],
  ['agent-status-poll/index.ts', ".lt('started_at', minAgeIso)"],
  ['merge-queue/auto-decide.ts', ".or('pr_state.is.null,pr_state.in.(open,draft)')"],
  ['fix-verifier/index.ts', ".is('live_at', null)"],
  ['api/routes/project-home.ts', "count('prs week'"],
]

describe('lookups by pull request read lead attempts only', () => {
  for (const [file, anchor, nth = 0] of LEAD_ONLY) {
    it(`${file}: ${anchor}${nth ? ` (#${nth + 1})` : ''}`, () => {
      expect(chainAt(read(file), anchor, nth)).toContain(".is('combined_into', null)")
    })
  }
})

describe("one report's own fix and a combined PR", () => {
  const PR = 'https://github.com/o/r/pull/'
  const row = (id: string, report: string, pr: number, over: Record<string, unknown> = {}) => ({
    id, project_id: 'p', report_id: report, pr_url: `${PR}${pr}`, pr_number: pr, pr_state: 'open', status: 'completed', created_at: '2026-12-04T00:00:00Z', combined_into: null, ...over,
  })

  it("never offers a combined PR for reuse or supersede: not the lead's, not a child's", async () => {
    const db = makeFakeDb({
      fix_attempts: [
        row('lead', 'r1', 7),
        row('kid', 'r2', 7, { combined_into: 'lead' }),
        row('own1', 'r1', 5),
        row('own2', 'r2', 6),
      ],
    })
    expect((await loadReportFixPrs(db as never, 'p', 'r1'))!.map((r) => r.id)).toEqual(['own1'])
    expect((await loadReportFixPrs(db as never, 'p', 'r2'))!.map((r) => r.id)).toEqual(['own2'])
  })

  // 2026-12-07: the rows here are pushed to or closed by a newer fix.
  it("never reuses nor closes a person's own pull request that was adopted as a fix", async () => {
    const pr = (id: string, agent: string) => ({ id, project_id: 'p', report_id: 'r1', agent, pr_url: `https://github.com/o/r/pull/${id}`, pr_state: 'open', combined_into: null, created_at: '2026-12-07T00:00:00Z' })
    const db = makeFakeDb({ fix_attempts: [pr('1', 'outside'), pr('2', 'cursor_cloud')] })
    expect((await loadReportFixPrs(db as never, 'p', 'r1'))!.map((r) => r.id)).toEqual(['2'])
  })

  it('never pushes to nor closes the pull request of an upkeep run (ADR 0161), known by its run', async () => {
    const pr = (id: string, agent: string, n: number) => ({ id, project_id: 'p', report_id: 'run', agent, pr_url: `https://github.com/o/r/pull/${n}`, pr_state: 'open', combined_into: null, created_at: '2026-12-07T00:00:00Z' })
    const rows = () => ({ fix_attempts: [pr('run', 'upkeep', 1), pr('2', 'cursor_cloud', 2)] })
    const ids = async (db: unknown) => (await loadReportFixPrs(db as never, 'p', 'run'))!.map((r) => r.id)
    expect(await ids(makeFakeDb({ ...rows(), skill_runs: [{ id: 'run', kind: 'upkeep' }] }))).toEqual(['2'])
    // Not readable: left alone. A name without a run is a fix like any other.
    expect(await ids(makeFakeDb(rows(), { failRead: (t) => (t === 'skill_runs' ? 'statement timeout' : null) }))).toEqual(['2'])
    expect((await ids(makeFakeDb({ ...rows(), skill_runs: [] }))).sort()).toEqual(['2', 'run'])
  })

  it('refuses a single fix of a report inside an open combined PR', () => {
    const src = read('api/routes/fix-dispatch.ts')
    expect(src).toContain("code: 'IN_COMBINED_FIX'")
    expect(src).toContain('(j.dispatch_metadata!.together!.report_ids as unknown[]).includes(body.reportId)')
  })
})
