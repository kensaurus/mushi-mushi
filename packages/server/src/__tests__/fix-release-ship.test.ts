/**
 * FILE: packages/server/src/__tests__/fix-release-ship.test.ts
 * PURPOSE: A closed fix whose change shipped in a release PR is merged
 *          (console batch 4, W1; live walk 2026-12-01: #1214 shipped in #1217).
 *          The GitHub reads (cached, budgeted), the promotion through
 *          finalizeFixMerge (source 'release_train', merged_via_pr_* in their
 *          own update), the double-count guard, the dry-run backfill and the
 *          merged-PR scan. Regression cases cover comment-only folds, stable
 *          open-attempt keyset paging, a recorded fold the batch body omits,
 *          the recorded batch checked before the merged-PR list, a listed
 *          open fix read before closed fixes spend the GitHub budget, a
 *          content-only squash under that budget, a commit match that keeps
 *          its pull when another candidate needs a diff, a recorded fold
 *          paged by repository, and an open fix past the first page of
 *          report ids.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeDb, findQueries, type FakeQuery } from './__stubs__/fake-query-recorder.ts'

const { logWarn } = vi.hoisted(() => ({ logWarn: vi.fn() }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: logWarn, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/github.ts', () => ({
  fetchPullRequest: vi.fn(),
  markPullRequestReady: vi.fn(),
  updatePullRequestBranch: vi.fn(),
  parseGithubRepoUrl: (url: string | null | undefined) => {
    const m = /github\.com\/([^/\s]+)\/([^/\s#?]+)/.exec(url ?? '')
    return m ? { owner: m[1], repo: m[2] } : null
  },
}))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEventDetached: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/team-notify.ts', () => ({ notifyTeamFixEvent: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/report-status-notify.ts', () => ({ notifyReportStatusTransition: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/integrations.ts', () => ({ resolveExternalIssue: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/product-events.ts', () => ({ emitProductEvent: vi.fn() }))
vi.mock('../../supabase/functions/_shared/sentry-resolve-back.ts', () => ({ resolveLinkedSentryIssues: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/background.ts', () => ({ keepAlive: () => undefined }))
vi.mock('../../supabase/functions/_shared/report-pipelines-close.ts', () => ({ closeReportPipelines: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/funnel-steps.ts', () => ({
  decideFirstStep: () => 'not_first',
  emitFunnelStep: vi.fn(async () => undefined),
  funnelStepMemo: { claim: () => false, release: () => {} },
}))

import { findFoldingPr, findReleaseForClosedFix, promoteShippedFix, reconcileReleaseShips, REPORT_ID_PAGE, shipCheckClosedFix, shipScanMergedPr } from '../../supabase/functions/_shared/fix-release-ship.ts'
import { ShipGithub, toPullFacts } from '../../supabase/functions/_shared/release-ship-github.ts'
import { dispatchPluginEventDetached } from '../../supabase/functions/_shared/plugins.ts'
import { notifyTeamFixEvent } from '../../supabase/functions/_shared/team-notify.ts'
import { notifyReportStatusTransition } from '../../supabase/functions/_shared/report-status-notify.ts'

const REPO = 'kensaurus/mushi-mushi'
const FIX_SHA = 'f'.repeat(40)
const NOW = new Date('2026-12-01T00:00:00Z')

const rawPull = (n: number, over: Record<string, unknown> = {}) => ({
  number: n,
  state: 'closed',
  merged_at: null,
  closed_at: '2026-11-21T08:00:00Z',
  created_at: '2026-11-20T09:00:00Z',
  updated_at: '2026-11-22T10:00:00Z',
  title: `fix: thing ${n}`,
  body: null,
  html_url: `https://github.com/${REPO}/pull/${n}`,
  head: { ref: `mushi/fix-${n}`, sha: n === 1214 ? FIX_SHA : String(n).padStart(40, '0') },
  base: { ref: 'master' },
  ...over,
})

const RELEASE = rawPull(1217, {
  merged_at: '2026-11-22T10:00:00Z',
  closed_at: '2026-11-22T10:00:00Z',
  title: 'release(console): batch (#1210, #1211, #1212, #1213, #1214, #1215, #1216) (#1217)',
  head: { ref: 'release/console-batch', sha: 'e'.repeat(40) },
})
const SUPERSEDER = rawPull(1220, { merged_at: '2026-11-23T10:00:00Z', title: 'fix(repo): smaller copy (#1220)', body: 'Supersedes #1214.' })

function github(opts: { releaseCommits?: string[] } = {}) {
  const calls: string[] = []
  const fetchImpl = async (url: string) => {
    const u = new URL(url)
    calls.push(`${u.pathname}${u.search}`)
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'x-ratelimit-remaining': '4000' } })
    const base = `/repos/${REPO}`
    if (u.pathname === base) return json({ default_branch: 'master' })
    if (u.pathname === `${base}/pulls`) return json([RELEASE, SUPERSEDER, rawPull(1199, { merged_at: '2026-11-25T00:00:00Z', title: 'docs: readme (#1199)' })])
    if (u.pathname === `${base}/pulls/1214`) return json(rawPull(1214))
    if (u.pathname === `${base}/pulls/1215`) return json(rawPull(1215))
    if (u.pathname === `${base}/pulls/1217/commits`) return json((opts.releaseCommits ?? ['a'.repeat(40), FIX_SHA]).map((sha) => ({ sha })))
    if (/\/pulls\/\d+\/files$/.test(u.pathname)) return json([])
    return json({}, 404)
  }
  return { gh: new ShipGithub(fetchImpl as never, 'ghs_token', 40), calls, fetchImpl: fetchImpl as never }
}

describe('findReleaseForClosedFix', () => {
  it('#1214 shipped in #1217: the release lists it and carries its head commit', async () => {
    const { gh, calls } = github()
    const fix = toPullFacts(rawPull(1214))!
    const m = await findReleaseForClosedFix(gh, REPO, fix, NOW)
    expect(m).toMatchObject({ evidence: 'commit', release: { number: 1217, url: `https://github.com/${REPO}/pull/1217` } })
    // The superseding PR and the unrelated docs PR are never read closely.
    expect(calls.some((c) => c.includes('/pulls/1220/'))).toBe(false)
    expect(calls.some((c) => c.includes('/pulls/1199/'))).toBe(false)
  })

  it('reads the merged list and the release commits once per run, for every fix it checks', async () => {
    const { gh, calls } = github({ releaseCommits: ['a'.repeat(40)] })
    await findReleaseForClosedFix(gh, REPO, toPullFacts(rawPull(1214))!, NOW)
    await findReleaseForClosedFix(gh, REPO, toPullFacts(rawPull(1215))!, NOW)
    expect(calls.filter((c) => c.startsWith(`/repos/${REPO}/pulls?`))).toHaveLength(1)
    expect(calls.filter((c) => c.endsWith('/pulls/1217/commits?per_page=100&page=1'))).toHaveLength(1)
  })

  it('stops reading at its budget and answers "not found", never a guess', async () => {
    const { calls } = github()
    const tight = new ShipGithub((async (url: string) => {
      calls.push(url)
      return new Response(JSON.stringify({ default_branch: 'master' }), { status: 200 })
    }) as never, 't', 1)
    expect(await findReleaseForClosedFix(tight, REPO, toPullFacts(rawPull(1214))!, NOW)).toBeNull()
    expect(tight.calls).toBe(1)
  })

  it('reads a comment-only fold directly when the merged PR list is empty', async () => {
    const lines = ['const a = fixed(1)', 'const b = fixed(2)', 'const c = fixed(3)', 'log(a, b, c)', 'export const fixed = true', 'return fixed']
    const files = [{ filename: 'src/fix.ts', patch: ['@@ -1 +1,6 @@', ...lines.map((line) => `+${line}`)].join('\n') }]
    const batch = rawPull(1300, {
      merged_at: '2026-11-22T10:00:00Z',
      closed_at: '2026-11-22T10:00:00Z',
      title: 'fix: folded batch (#1300)',
      head: { ref: 'fix/folded-batch', sha: 'b'.repeat(40) },
    })
    const gh = new ShipGithub((async (url: string) => {
      const u = new URL(url)
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'x-ratelimit-remaining': '4000' } })
      const base = `/repos/${REPO}`
      if (u.pathname === base) return json({ default_branch: 'master' })
      if (u.pathname === `${base}/pulls`) return json([])
      if (u.pathname === `${base}/issues/1214/comments`) return json([{ body: 'Folded into #1300', author_association: 'OWNER' }])
      if (u.pathname === `${base}/pulls/1300`) return json(batch)
      if (u.pathname === `${base}/pulls/1300/commits`) return json([{ sha: 'b'.repeat(40) }])
      if (u.pathname === `${base}/pulls/1214/files` || u.pathname === `${base}/pulls/1300/files`) return json(files)
      return json({}, 404)
    }) as never, 'ghs_token', 40)

    expect(await findReleaseForClosedFix(gh, REPO, toPullFacts(rawPull(1214))!, NOW)).toMatchObject({
      evidence: 'content',
      release: { number: 1300 },
    })
  })
})

const ATTEMPT = {
  id: 'fa-1214',
  project_id: 'proj-1',
  report_id: 'rep-1',
  agent: 'claude_code',
  branch: 'mushi/fix-1214',
  commit_sha: FIX_SHA,
  pr_url: `https://github.com/${REPO}/pull/1214`,
  pr_number: 1214,
  merged_at: null,
  pr_state: 'closed',
  created_at: '2026-11-20T09:00:00Z',
}

const MATCH = {
  release: { number: 1217, title: 'release', body: null, url: `https://github.com/${REPO}/pull/1217`, mergedAt: '2026-11-22T10:00:00Z', baseRef: 'master' },
  evidence: 'commit' as const,
  overlap: null,
}

function scripted(opts: { siblingMerged?: number; report?: Record<string, unknown> | null; closed?: unknown[]; open?: unknown[]; members?: unknown[]; openError?: string } = {}) {
  return createFakeDb((q: FakeQuery) => {
    if (q.table === 'fix_attempts' && q.op === 'select' && q.columns?.startsWith('id, project_id')) {
      const openLookup = q.filters.some((f) => f.method === 'in' && f.args[0] === 'pr_state' && Array.isArray(f.args[1]) && (f.args[1] as string[]).includes('open'))
      if (openLookup && opts.openError) return { data: null, error: { message: opts.openError } }
      if (openLookup) return { data: opts.open ?? [] }
      return { data: opts.closed ?? [ATTEMPT] }
    }
    if (q.table === 'fix_attempts' && q.op === 'select' && q.columns?.startsWith('id, report_id')) return { data: opts.members ?? [] }
    if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: opts.siblingMerged ?? 0 } as never
    if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: ATTEMPT.id } }
    if (q.table === 'reports' && q.op === 'select') return { data: opts.report === undefined ? { id: 'rep-1', status: 'classified', reporter_token_hash: null, custom_metadata: { fix_rejected: { count: 1 }, keep: true } } : opts.report }
    if (q.table === 'reports' && q.op === 'update') return { data: { id: 'rep-1' } }
    return { data: null }
  })
}

describe('promoteShippedFix', () => {
  // The clock sits two hours after MATCH's release merged (2026-11-22T10:00Z): a ship seen in time.
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-22T12:00:00Z'))
  })
  afterEach(() => vi.useRealTimers())

  // R11 (lead, 2026-12-07): fixes_succeeded is a Stripe meter (usage-aggregator). A fix found to have
  // shipped more than 24 h after its PR merged (the post-deploy sweep, a late link) is recorded as
  // shipped but never metered, so no customer is charged for an old fix after the fact.
  // Lead, same day: and no "fix merged" notice to the team or the fix.applied plugin event weeks late.
  // The ship stays on the bug's timeline ("Shipped in #N"), so the console still shows it.
  it('a ship recorded more than 24 h after the merge is recorded but not metered, and sends no notice', async () => {
    vi.setSystemTime(new Date('2026-11-24T12:00:00Z'))
    const { db, queries } = scripted()
    expect((await promoteShippedFix(db as never, ATTEMPT, MATCH, REPO)).promoted).toBe(true)
    expect(findQueries(queries, 'fix_attempts', 'update')[0]!.payload).toMatchObject({ merged_via_pr_number: 1217 })
    expect(findQueries(queries, 'fix_events', 'insert')[0]!.payload).toMatchObject({ label: 'Shipped in #1217' })
    expect(findQueries(queries, 'usage_events', 'insert').filter((q) => (q.payload as { event_name?: string }).event_name === 'fixes_succeeded')).toHaveLength(0)
    expect(vi.mocked(dispatchPluginEventDetached).mock.calls.filter((c) => c[2] === 'fix.applied')).toHaveLength(0)
    expect(vi.mocked(notifyTeamFixEvent)).not.toHaveBeenCalled()
    vi.setSystemTime(new Date('2026-11-23T09:59:00Z'))
    const fresh = scripted()
    await promoteShippedFix(fresh.db as never, ATTEMPT, MATCH, REPO)
    expect(findQueries(fresh.queries, 'usage_events', 'insert').filter((q) => (q.payload as { event_name?: string }).event_name === 'fixes_succeeded').length).toBeGreaterThan(0)
    expect(vi.mocked(dispatchPluginEventDetached)).toHaveBeenCalledWith(expect.anything(), ATTEMPT.project_id, 'fix.applied', expect.anything())
    expect(vi.mocked(notifyTeamFixEvent)).toHaveBeenCalledWith(expect.anything(), ATTEMPT.project_id, ATTEMPT.report_id, 'fix_merged', expect.anything())
  })

  // R11: the close check now ships named folds, and one owner report it reaches is already Verified.
  // R11 backfill (lead, 2026-12-07): Resolved joins them; the post-deploy sweep would have moved 5 resolved bugs to Fixed.
  it('never moves a Verified, Resolved or Dismissed bug to Fixed', async () => {
    for (const status of ['verified', 'resolved', 'dismissed']) {
      const { db, queries } = scripted({ report: { id: 'rep-1', status, reporter_token_hash: null, custom_metadata: {} } })
      await promoteShippedFix(db as never, ATTEMPT, MATCH, REPO)
      expect(findQueries(queries, 'reports', 'update').some((u) => (u.payload as { status?: string }).status === 'fixed'), status).toBe(false)
    }
  })

  // R11 backfill (lead, 2026-12-07): a ship seen more than 24 h after its merge still closes the bug as Fixed
  // and stays on its timeline, but tells no one: no reporter notice, no report.status_changed event (up to
  // 36 reporters would have heard weeks late). Seen within 24 h, both go out as before.
  it('a late ship changes the status silently; one seen within 24 h still notifies', async () => {
    const withReporter = { id: 'rep-1', status: 'triaged', reporter_token_hash: 'hash-1', custom_metadata: {} }
    vi.setSystemTime(new Date('2026-11-24T12:00:00Z'))
    const late = scripted({ report: withReporter })
    expect((await promoteShippedFix(late.db as never, ATTEMPT, MATCH, REPO)).promoted).toBe(true)
    expect(findQueries(late.queries, 'reports', 'update')[0]!.payload).toMatchObject({ status: 'fixed' })
    expect(findQueries(late.queries, 'fix_events', 'insert')[0]!.payload).toMatchObject({ label: 'Shipped in #1217' })
    expect(vi.mocked(notifyReportStatusTransition)).not.toHaveBeenCalled()
    expect(vi.mocked(dispatchPluginEventDetached).mock.calls.filter((c) => c[2] === 'report.status_changed')).toHaveLength(0)

    vi.clearAllMocks()
    vi.setSystemTime(new Date('2026-11-22T12:00:00Z'))
    const fresh = scripted({ report: withReporter })
    await promoteShippedFix(fresh.db as never, ATTEMPT, MATCH, REPO)
    expect(vi.mocked(notifyReportStatusTransition)).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ reportId: ATTEMPT.report_id, newStatus: 'fixed', previousStatus: 'triaged' }))
    expect(vi.mocked(dispatchPluginEventDetached).mock.calls.filter((c) => c[2] === 'report.status_changed').length).toBeGreaterThan(0)
  })

  it('records the fix as SHIPPED in the release (its own closed PR stays closed, never merged), metered once', async () => {
    const { db, queries } = scripted()
    const res = await promoteShippedFix(db as never, ATTEMPT, MATCH, REPO)
    expect(res.promoted).toBe(true)
    const updates = findQueries(queries, 'fix_attempts', 'update')
    // 2026-12-05: model records, per-model trust and the quality gate's track record read merged_at;
    // a batch that carried the change is not the attempt's own merge.
    expect(updates[0].payload).toEqual({
      shipped_at: '2026-11-22T10:00:00.000Z',
      merged_via_pr_number: 1217,
      merged_via_pr_url: `https://github.com/${REPO}/pull/1217`,
      // The batch carried the fix's head commit: its diff landed unchanged.
      shipped_as_is: true,
    })
    for (const u of updates) {
      expect(u.payload).not.toHaveProperty('merged_at')
      expect(u.payload).not.toHaveProperty('pr_state')
    }
    const [event] = findQueries(queries, 'fix_events', 'insert')
    expect(event.payload).toMatchObject({ label: 'Shipped in #1217', status: 'ok', dedupe_key: 'release_ship:fa-1214' })
    // The bug is Fixed, and the ADR 0063 "fix rejected" mark is gone.
    const reportUpdates = findQueries(queries, 'reports', 'update')
    expect(reportUpdates[0].payload).toMatchObject({ status: 'fixed' })
    expect(reportUpdates.at(-1)!.payload).toEqual({ custom_metadata: { keep: true } })
    const [usage] = findQueries(queries, 'usage_events', 'insert')
    expect(usage.payload).toMatchObject({ event_name: 'fixes_succeeded', metadata: { source: 'release_train', merged_via_pr_number: 1217 } })
  })

  it('writes the regression watch row (fix_merge_gates) at the release merge commit, so the 72 h watch sees a folded fix', async () => {
    const { db, queries } = scripted()
    const merge = 'f'.repeat(40)
    await promoteShippedFix(db as never, ATTEMPT, { ...MATCH, release: { ...MATCH.release, mergeSha: merge } }, REPO)
    const [row] = findQueries(queries, 'fix_merge_gates', 'upsert')
    expect(row!.payload).toMatchObject({ fix_attempt_id: 'fa-1214', project_id: 'proj-1', report_id: 'rep-1', head_sha: FIX_SHA, merge_sha: merge, merged_at: '2026-11-22T10:00:00Z' })
  })

  // S-D (lead 2026-12-06): 56 members of combined fixes shipped on 12-05 had no watch row.
  it('a combined fix also writes the watch row for each member it carries, at the same merge', async () => {
    const members = [
      { id: 'fa-m1', report_id: 'rep-m1', project_id: 'proj-1', pr_url: ATTEMPT.pr_url, pr_number: 1214 },
      { id: 'fa-m2', report_id: 'rep-m2', project_id: 'proj-1', pr_url: ATTEMPT.pr_url, pr_number: 1214 },
    ]
    const { db, queries } = scripted({ members })
    const merge = 'f'.repeat(40)
    await promoteShippedFix(db as never, ATTEMPT, { ...MATCH, release: { ...MATCH.release, mergeSha: merge } }, REPO)
    const rows = findQueries(queries, 'fix_merge_gates', 'upsert').map((q) => q.payload as Record<string, unknown>)
    expect(rows.map((r) => r.fix_attempt_id)).toEqual(['fa-1214', 'fa-m1', 'fa-m2'])
    for (const r of rows.slice(1)) expect(r).toMatchObject({ head_sha: FIX_SHA, merge_sha: merge, merged_at: '2026-11-22T10:00:00Z', gates: [], passed: false })
    expect(rows[2]).toMatchObject({ report_id: 'rep-m2' })
  })

  it('writes no watch row when the release merge commit is unknown (never a made-up sha)', async () => {
    const { db, queries } = scripted()
    await promoteShippedFix(db as never, ATTEMPT, MATCH, REPO)
    expect(findQueries(queries, 'fix_merge_gates')).toEqual([])
  })

  it('content evidence ships the fix but not as-is: its diff may have changed in the batch', async () => {
    const { db, queries } = scripted()
    expect((await promoteShippedFix(db as never, ATTEMPT, { ...MATCH, evidence: 'listed_content', overlap: 0.9 }, REPO)).promoted).toBe(true)
    expect(findQueries(queries, 'fix_attempts', 'update')[0].payload).toMatchObject({ shipped_as_is: false, merged_via_pr_number: 1217 })
  })

  it('content-only evidence never adds a second merged fix to a report', async () => {
    const { db, queries } = scripted({ siblingMerged: 1 })
    const res = await promoteShippedFix(db as never, ATTEMPT, { ...MATCH, evidence: 'content', overlap: 0.95 }, REPO)
    expect(res).toEqual({ promoted: false, reason: 'sibling_merged' })
    expect(findQueries(queries, 'fix_attempts', 'update')).toHaveLength(0)
  })
})

describe('reconcileReleaseShips', () => {
  it('the backfill dry run lists the match with its evidence and writes nothing', async () => {
    const { db, queries } = scripted()
    const { fetchImpl } = github()
    const out = await reconcileReleaseShips(db as never, { now: NOW, token: async () => 'ghs_token', fetch: fetchImpl, dryRun: true, days: 60, revisitMs: 0 })
    expect(out).toMatchObject({ scanned: 1, dryRun: true, shipped: [{ fixAttemptId: 'fa-1214', prNumber: 1214, releaseNumber: 1217, evidence: 'commit', promoted: false }] })
    expect(queries.filter((q) => q.op !== 'select')).toHaveLength(0)
  })

  it('the sweep promotes, and stamps a visit that found nothing', async () => {
    const { db, queries } = scripted({ closed: [ATTEMPT, { ...ATTEMPT, id: 'fa-1215', pr_number: 1215, pr_url: `https://github.com/${REPO}/pull/1215`, commit_sha: null }] })
    const { fetchImpl } = github()
    const out = await reconcileReleaseShips(db as never, { now: NOW, token: async () => 'ghs_token', fetch: fetchImpl })
    expect(out.shipped.map((s) => [s.fixAttemptId, s.promoted])).toEqual([['fa-1214', true]])
    const stamps = findQueries(queries, 'fix_attempts', 'update').filter((u) => Object.keys(u.payload as object).join() === 'updated_at')
    expect(stamps).toHaveLength(1)
  })
})

describe('reconcileReleaseShips visit order', () => {
  // 2026-12-03: 22 fixes shipped in #1346 waited behind 434 older closed fixes (10 a tick).
  it('visits fixes opened in the last 48 h first, then the oldest visits, never one twice', async () => {
    const recentSince = new Date(NOW.getTime() - 48 * 3600_000).toISOString()
    const row = (id: string) => ({ ...ATTEMPT, id })
    const { db, queries } = createFakeDb((q: FakeQuery) => {
      if (q.table === 'fix_attempts' && q.op === 'select') {
        const since = q.filters.find((f) => f.method === 'gte' && f.args[0] === 'created_at')?.args[1]
        return { data: since === recentSince ? [row('recent')] : [row('old-1'), row('old-2'), row('old-3'), row('recent')] }
      }
      return { data: null }
    })
    // No GitHub token: every visit finds nothing and is stamped, in visit order.
    const out = await reconcileReleaseShips(db as never, { now: NOW, token: async () => null, limit: 3 })
    expect(out.scanned).toBe(3)
    const stamped = findQueries(queries, 'fix_attempts', 'update').map((u) => u.filters.find((f) => f.method === 'eq' && f.args[0] === 'id')?.args[1])
    expect(stamped).toEqual(['recent', 'old-1', 'old-2'])
  })
})

describe('shipScanMergedPr', () => {
  it('a merged release PR promotes the closed fixes it lists and carries', async () => {
    const { db, queries } = scripted()
    const { gh } = github()
    const n = await shipScanMergedPr(db as never, gh, { repo: REPO, release: toPullFacts(RELEASE)!, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })
    expect(n).toBe(1)
    expect(findQueries(queries, 'fix_events', 'insert')[0].payload).toMatchObject({ label: 'Shipped in #1217' })
  })

  // A row still marked closed can be open again on GitHub. It is not on the listed open/draft path, so the live closed check still applies.
  it('a stale closed row whose pull request was reopened is not shipped', async () => {
    const reportId = '11111111-1111-4111-8111-111111111111'
    const closed = { ...ATTEMPT, report_id: reportId }
    const { db, queries } = scripted({ closed: [closed] })
    const { fetchImpl } = github()
    const gh = new ShipGithub((async (url: string) => {
      const u = new URL(url)
      if (u.pathname === `/repos/${REPO}/pulls/1214`) {
        return new Response(JSON.stringify(rawPull(1214, { state: 'open', merged_at: null, closed_at: null })), { status: 200, headers: { 'x-ratelimit-remaining': '4000' } })
      }
      return fetchImpl(url)
    }) as never, 'ghs_token', 40)
    const release = toPullFacts({ ...RELEASE, body: `Mushi report: ${reportId}` })!
    const n = await shipScanMergedPr(db as never, gh, { repo: REPO, release, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })
    expect(n).toBe(0)
    expect(findQueries(queries, 'reports', 'update').some((u) => (u.payload as { status?: string }).status === 'fixed')).toBe(false)
    expect(findQueries(queries, 'fix_attempts', 'update')).toHaveLength(0)
  })

  it('a failed lookup of open fixes is logged, and the closed fixes are still scanned', async () => {
    logWarn.mockClear()
    const { db, queries } = scripted({ openError: 'statement timeout' })
    const { gh } = github()
    const release = toPullFacts({ ...RELEASE, body: 'Mushi report: 11111111-1111-4111-8111-111111111111' })!
    const n = await shipScanMergedPr(db as never, gh, { repo: REPO, release, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })
    expect(n).toBe(1)
    expect(logWarn).toHaveBeenCalledWith('open fix lookup for a merged batch failed', { repo: REPO, pr: 1217, err: 'statement timeout' })
    expect(findQueries(queries, 'reports', 'update').some((u) => (u.payload as { status?: string }).status === 'fixed')).toBe(true)
  })

  // SBC 2957ac2e / d3b01d56 (2026-12-05): fix #1403 closed, a person rewrote it in #1423 whose body lists
  // the report, or the report records it was folded into #1423. From 12-05 that shipped it with no content
  // check. R11 (lead, 2026-12-07): named on purpose ships it only with 90% of its lines; a rewrite waits.
  describe('a merged PR that names the report on purpose ships it with its content, never without', () => {
    const RID = '2957ac2e-0000-4000-8000-000000000001'
    const FIX3 = ['const session = openUpload(file)', 'await session.send(chunk)', 'return session.close()']
    const REWRITE = ['const s = uploads.start(file)', 'await s.push(chunk)', 'return s.finish()']
    const files = (ls: string[]) => [{ filename: 'src/upload.ts', patch: ['@@ -1 +1,4 @@', ...ls.map((l) => `+${l}`)].join('\n') }]
    const closedFix = { ...ATTEMPT, id: 'fa-1403', report_id: RID, commit_sha: 'c'.repeat(40), pr_url: `https://github.com/${REPO}/pull/1403`, pr_number: 1403, created_at: '2026-12-04T09:00:00Z' }
    const batch = (body: string | null) =>
      rawPull(1423, { merged_at: '2026-12-05T07:04:00Z', closed_at: '2026-12-05T07:04:00Z', created_at: '2026-12-05T05:00:00Z', title: 'fix(upload): one upload session per file (#1423)', body, head: { ref: 'fix/upload-session', sha: 'b'.repeat(40) } })
    let batchLines = FIX3
    const gh = () =>
      new ShipGithub((async (url: string) => {
        const u = new URL(url)
        const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        if (u.pathname === `/repos/${REPO}/pulls/1403`) return json(rawPull(1403, { created_at: '2026-12-04T09:00:00Z', closed_at: '2026-12-05T06:00:00Z' }))
        if (u.pathname === `/repos/${REPO}/pulls/1423/commits`) return json([{ sha: 'b'.repeat(40) }])
        if (u.pathname === `/repos/${REPO}/pulls/1403/files`) return json(files(FIX3))
        if (u.pathname === `/repos/${REPO}/pulls/1423/files`) return json(files(batchLines))
        return json({}, 404)
      }) as never, 'ghs_token', 40)
    beforeEach(() => {
      batchLines = FIX3
    })
    const fakeDb = (folded: unknown = null) =>
      createFakeDb((q: FakeQuery) => {
        if (q.table === 'fix_attempts' && q.op === 'select' && q.columns?.startsWith('id, project_id')) return { data: [closedFix] }
        if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: 0 } as never
        if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: closedFix.id } }
        if (q.table === 'reports' && q.op === 'select' && q.columns === 'id, custom_metadata') return { data: [{ id: RID, custom_metadata: folded ? { folded_into: folded } : {} }] }
        if (q.table === 'reports' && q.op === 'select') return { data: { id: RID, status: 'fixing', reporter_token_hash: null, custom_metadata: folded ? { folded_into: folded } : {} } }
        if (q.table === 'reports' && q.op === 'update') return { data: { id: RID } }
        return { data: null }
      })
    const scan = (db: unknown, body: string | null) =>
      shipScanMergedPr(db as never, gh(), { repo: REPO, release: toPullFacts(batch(body))!, projectIds: ['proj-1'], now: new Date('2026-12-05T07:05:00Z'), defaultBranch: 'master' })

    it('a "Mushi report: <id>" line (even beside "replaces #1403") ships it when its lines landed, not as-is', async () => {
      for (const [body, evidence] of [[`Real fix for the upload split.\n\nMushi report: ${RID}`, 'listed_content'], [`Replaces #1403.\n\nMushi report: ${RID}`, 'confirmed']] as const) {
        const { db, queries } = fakeDb()
        expect(await scan(db, body)).toBe(1)
        expect(findQueries(queries, 'fix_attempts', 'update')[0]!.payload).toMatchObject({ merged_via_pr_number: 1423, shipped_as_is: false })
        expect(findQueries(queries, 'fix_events', 'insert')[0]!.payload).toMatchObject({ label: 'Shipped in #1423', payload: { evidence } })
        expect(findQueries(queries, 'reports', 'update')[0]!.payload).toMatchObject({ status: 'fixed' })
      }
    })

    it('the report recorded as folded into the merged PR ships with it when its lines landed', async () => {
      const { db } = fakeDb({ pr_number: 1423, pr_url: `https://github.com/${REPO}/pull/1423`, from_pr_number: 1403, at: '2026-12-05T06:00:00Z' })
      expect(await scan(db, 'Upload fixes.')).toBe(1)
    })

    it('a rewritten fix waits for a person, however it is named', async () => {
      batchLines = REWRITE
      expect(await scan(fakeDb().db, `Replaces #1403.\n\nMushi report: ${RID}`)).toBe(0)
      expect(await scan(fakeDb().db, `Real fix.\n\nMushi report: ${RID}`)).toBe(0)
      const folded = { pr_number: 1423, pr_url: `https://github.com/${REPO}/pull/1423`, from_pr_number: 1403, at: '2026-12-05T06:00:00Z' }
      const { db, queries } = fakeDb(folded)
      expect(await scan(db, 'Upload fixes.')).toBe(0)
      // The batch merged without its lines: the report says so, and a person is asked (bug-state link_shipped).
      expect(findQueries(queries, 'reports', 'update').map((u) => u.payload)).toEqual([{ custom_metadata: { folded_into: { ...folded, merged_at: '2026-12-05T07:04:00Z' } } }])
      // Asked once: a second merge event (webhook redelivery, the close check) writes nothing more.
      const again = fakeDb({ ...folded, merged_at: '2026-12-05T07:04:00Z' })
      expect(await scan(again.db, 'Upload fixes.')).toBe(0)
      expect(findQueries(again.queries, 'reports', 'update')).toHaveLength(0)
    })

    it('a PR that names neither, or a fold into another PR, ships nothing', async () => {
      expect(await scan(fakeDb().db, 'Upload fixes.')).toBe(0)
      expect(await scan(fakeDb({ pr_number: 1499, pr_url: `https://github.com/${REPO}/pull/1499`, from_pr_number: 1403, at: '2026-12-05T06:00:00Z' }).db, 'Upload fixes.')).toBe(0)
    })
  })

  // R11 (2026-12-07): #1348 was folded into a batch whose body said "Closes #1348" and carried all
  // 11 of its lines, squashed. "Closes" read as "replaced", so neither path read the batch.
  describe('a merged PR that says it closes the fix ships it on 90% of its lines, not less', () => {
    const LINES = ['const a = shipped(1)', 'const b = shipped(2)', 'const c = shipped(3)', 'return a + b + c', 'log(a, b)', 'export const DONE = true']
    const filePatch = (ls: string[]) => [{ filename: 'src/thing.ts', patch: ['@@ -1 +1,9 @@', ...ls.map((l) => `+${l}`)].join('\n') }]
    const closing = rawPull(1350, { merged_at: '2026-11-23T10:00:00Z', closed_at: '2026-11-23T10:00:00Z', title: 'fix(console): tidy the list (#1350)', body: 'Closes #1214', head: { ref: 'fix/tidy', sha: 'd'.repeat(40) } })
    const gh = (batchLines: string[]) =>
      new ShipGithub((async (url: string) => {
        const u = new URL(url)
        const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        const base = `/repos/${REPO}`
        if (u.pathname === base) return json({ default_branch: 'master' })
        if (u.pathname === `${base}/pulls`) return json([closing])
        if (u.pathname === `${base}/pulls/1214`) return json(rawPull(1214))
        if (u.pathname === `${base}/pulls/1214/files`) return json(filePatch(LINES))
        if (u.pathname === `${base}/pulls/1350/files`) return json(filePatch(batchLines))
        if (u.pathname === `${base}/pulls/1350/commits`) return json([{ sha: 'd'.repeat(40) }])
        if (/\/issues\/\d+\/comments$/.test(u.pathname)) return json([])
        return json({}, 404)
      }) as never, 'ghs_token', 40)

    it('the sweep finds it by content', async () => {
      expect(await findReleaseForClosedFix(gh(LINES), REPO, toPullFacts(rawPull(1214))!, NOW)).toMatchObject({ evidence: 'content', release: { number: 1350 } })
      expect(await findReleaseForClosedFix(gh(LINES.slice(0, 3)), REPO, toPullFacts(rawPull(1214))!, NOW)).toBeNull()
    })

    it('the merged-PR webhook ships it by content', async () => {
      const { db } = scripted({ closed: [{ ...ATTEMPT, commit_sha: 'c'.repeat(40) }] })
      expect(await shipScanMergedPr(db as never, gh(LINES), { repo: REPO, release: toPullFacts(closing)!, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(1)
      const { db: db2 } = scripted({ closed: [{ ...ATTEMPT, commit_sha: 'c'.repeat(40) }] })
      expect(await shipScanMergedPr(db2 as never, gh(LINES.slice(0, 3)), { repo: REPO, release: toPullFacts(closing)!, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(0)
    })
  })

  // R11 (2026-12-07): glot #1354, hhtp #421 and yen-yen #683 merged first and their fix PRs closed
  // 2 s to 8 min later. The merged-PR webhook ran before the fold was recorded, so it skipped them,
  // and the close's own check never read the recorded fold. It now reads it as naming the batch;
  // the fix's content still decides (lead, R11).
  describe('the batch merged before the fix PR closed: the close check reads the recorded fold', () => {
    const RID = '21d9411e-0000-4000-8000-000000000001'
    const LINES = ['const a = folded(1)', 'const b = folded(2)', 'const c = folded(3)', 'return a + b + c', 'log(a, b)', 'export const FOLDED = true']
    const files = (ls: string[]) => [{ filename: 'src/fold.ts', patch: ['@@ -1 +1,7 @@', ...ls.map((l) => `+${l}`)].join('\n') }]
    let batchLines = LINES
    beforeEach(() => {
      batchLines = LINES
    })
    const fold = (n: number) => ({ folded_into: { pr_number: n, pr_url: `https://github.com/${REPO}/pull/${n}`, from_pr_number: 1348, at: '2026-12-04T07:04:10Z' } })
    const closedFix = { ...ATTEMPT, id: 'fa-1348', report_id: RID, commit_sha: 'c'.repeat(40), pr_url: `https://github.com/${REPO}/pull/1348`, pr_number: 1348, created_at: '2026-12-03T09:00:00Z' }
    const batch = (over: Record<string, unknown> = {}) =>
      rawPull(1354, { merged_at: '2026-12-04T07:04:00Z', closed_at: '2026-12-04T07:04:00Z', title: 'chore: tidy (#1354)', body: 'Reviewed fixes.', head: { ref: 'tidy', sha: 'b'.repeat(40) }, ...over })
    const gh = (b: unknown) =>
      new ShipGithub((async (url: string) => {
        const u = new URL(url)
        const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        const base = `/repos/${REPO}`
        if (u.pathname === base) return json({ default_branch: 'master' })
        if (u.pathname === `${base}/pulls`) return json([b])
        if (u.pathname === `${base}/pulls/1348`) return json(rawPull(1348, { created_at: '2026-12-03T09:00:00Z', closed_at: '2026-12-04T07:04:08Z' }))
        if (u.pathname === `${base}/pulls/1354`) return json(b)
        if (u.pathname === `${base}/pulls/1354/commits`) return json([{ sha: 'b'.repeat(40) }])
        if (u.pathname === `${base}/pulls/1348/files`) return json(files(LINES))
        if (u.pathname === `${base}/pulls/1354/files`) return json(files(batchLines))
        if (/\/issues\/\d+\/comments$/.test(u.pathname)) return json([])
        return json({}, 404)
      }) as never, 'ghs_token', 40)
    const fakeDb = (meta: Record<string, unknown>) =>
      createFakeDb((q: FakeQuery) => {
        if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: 0 } as never
        if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: closedFix.id } }
        if (q.table === 'reports' && q.op === 'select' && q.columns === 'custom_metadata') return { data: { custom_metadata: meta } }
        if (q.table === 'reports' && q.op === 'select') return { data: { id: RID, status: 'fixing', reporter_token_hash: null, custom_metadata: meta } }
        if (q.table === 'reports' && q.op === 'update') return { data: { id: RID } }
        return { data: null }
      })
    const check = (db: unknown, b: unknown) => shipCheckClosedFix(db as never, gh(b), closedFix as never, { now: new Date('2026-12-04T07:05:00Z') })

    /** Report ids on `.in('report_id', ids)`, or null when the query does not restrict them. */
    const reportIdsIn = (q: FakeQuery): string[] | null => {
      const f = q.filters.find((x) => x.method === 'in' && x.args[0] === 'report_id')
      return f && Array.isArray(f.args[1]) ? (f.args[1] as string[]) : null
    }
    /** SQL ILIKE. `%` and `_` are wildcards; `\` escapes. */
    const sqlIlike = (value: string, pattern: string): boolean => {
      let re = ''
      for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i]
        if (c === '\\' && i + 1 < pattern.length) re += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        else if (c === '%') re += '[\\s\\S]*'
        else if (c === '_') re += '[\\s\\S]'
        else re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      }
      return new RegExp(`^${re}$`, 'i').test(value)
    }
    /** One page of open attempts, filters then order then range, as Postgres does. */
    const openAttemptPage = <T extends { report_id: string; pr_url: string; created_at?: string | null }>(q: FakeQuery, rows: T[]): T[] => {
      const ids = reportIdsIn(q)
      let out = ids ? rows.filter((r) => ids.includes(r.report_id)) : rows.slice()
      const like = q.filters.find((f) => (f.method === 'ilike' || f.method === 'like') && f.args[0] === 'pr_url')
      if (like) out = out.filter((r) => sqlIlike(r.pr_url, String(like.args[1])))
      const cursor = /^created_at\.lt\.([^,]+),and\(created_at\.eq\.([^,]+),id\.lt\.([^)]+)\)$/.exec(String(q.filters.find((f) => f.method === 'or')?.args[0] ?? ''))
      if (cursor) {
        out = out.filter((r) => String(r.created_at ?? '') < cursor[1]! || (r.created_at === cursor[2] && String((r as T & { id?: string }).id ?? '') < cursor[3]!))
      }
      out.sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')) || String((b as T & { id?: string }).id ?? '').localeCompare(String((a as T & { id?: string }).id ?? '')))
      const range = q.filters.find((f) => f.method === 'range')
      if (range) return out.slice(Number(range.args[0]), Number(range.args[1]) + 1)
      const limit = q.filters.find((f) => f.method === 'limit')
      if (limit) return out.slice(0, Number(limit.args[0]))
      return out
    }

    it('the report records the merged batch as its fold, and the fix landed', async () => {
      const { db, queries } = fakeDb(fold(1354))
      expect(await check(db, batch())).toMatchObject({ promoted: true, match: { evidence: 'content', release: { number: 1354 } } })
      expect(findQueries(queries, 'fix_attempts', 'update')[0]!.payload).toMatchObject({ merged_via_pr_number: 1354, shipped_as_is: false })
    })

    // mushi-report: 17d139cb-8262-4eae-8036-d9e8100c3248
    it('a recorded fold missing from the closed-PR list still marks the report fixed when the batch carries the lines', async () => {
      const missed = new ShipGithub((async (url: string) => {
        const u = new URL(url)
        const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        const base = `/repos/${REPO}`
        if (u.pathname === base) return json({ default_branch: 'master' })
        if (u.pathname === `${base}/pulls`) return json([])
        if (u.pathname === `${base}/pulls/1348`) return json(rawPull(1348, { created_at: '2026-12-03T09:00:00Z', closed_at: '2026-12-04T07:04:08Z' }))
        if (u.pathname === `${base}/pulls/1354`) return json(batch())
        if (u.pathname === `${base}/pulls/1354/commits`) return json([{ sha: 'b'.repeat(40) }])
        if (u.pathname === `${base}/pulls/1348/files`) return json(files(LINES))
        if (u.pathname === `${base}/pulls/1354/files`) return json(files(LINES))
        if (/\/issues\/\d+\/comments$/.test(u.pathname)) return json([])
        return json({}, 404)
      }) as never, 'ghs_token', 40)
      const { db, queries } = fakeDb(fold(1354))
      expect(await shipCheckClosedFix(db as never, missed, closedFix as never, { now: new Date('2026-12-04T07:05:00Z') })).toMatchObject({
        promoted: true,
        match: { release: { number: 1354 } },
      })
      expect(findQueries(queries, 'reports', 'update').some((u) => (u.payload as { status?: string }).status === 'fixed')).toBe(true)
    })

    it('the batch body lists the report on a "Mushi report:" line, and the fix landed', async () => {
      const { db } = fakeDb({})
      expect(await check(db, batch({ body: `Batch.\n\nMushi report: ${RID}` }))).toMatchObject({ promoted: true, match: { release: { number: 1354 } } })
    })

    // Six calls cover the close path's direct check: the fix PR, the default branch, the recorded
    // batch, its commits and both diffs. The merged-PR list is three further pages, so this budget
    // can verify that batch and cannot scan the list first.
    it('checks the recorded batch before the merged-PR list when the list would spend the budget', async () => {
      const calls: string[] = []
      const noise = Array.from({ length: 100 }, (_, i) =>
        rawPull(4000 + i, {
          merged_at: '2026-12-04T06:00:00Z',
          updated_at: '2026-12-04T08:00:00Z',
          title: `chore: noise ${i}`,
          body: 'unrelated',
        }),
      )
      const budget = 6
      const tight = new ShipGithub((async (url: string) => {
        const u = new URL(url)
        calls.push(`${u.pathname}${u.search}`)
        const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        const base = `/repos/${REPO}`
        if (u.pathname === base) return json({ default_branch: 'master' })
        if (u.pathname === `${base}/pulls`) return json(noise)
        if (u.pathname === `${base}/pulls/1348`) return json(rawPull(1348, { created_at: '2026-12-03T09:00:00Z', closed_at: '2026-12-04T07:04:08Z' }))
        if (u.pathname === `${base}/pulls/1354`) return json(batch())
        if (u.pathname === `${base}/pulls/1354/commits`) return json([{ sha: 'b'.repeat(40) }])
        if (u.pathname === `${base}/pulls/1348/files`) return json(files(LINES))
        if (u.pathname === `${base}/pulls/1354/files`) return json(files(LINES))
        if (/\/issues\/\d+\/comments$/.test(u.pathname)) return json([])
        return json({}, 404)
      }) as never, 'ghs_token', budget)
      const { db, queries } = fakeDb(fold(1354))
      expect(await shipCheckClosedFix(db as never, tight, closedFix as never, { now: new Date('2026-12-04T07:05:00Z') })).toMatchObject({
        promoted: true,
        match: { release: { number: 1354 } },
      })
      expect(calls.some((c) => c.includes('/pulls?'))).toBe(false)
      expect(tight.calls).toBeLessThanOrEqual(budget)
      expect(findQueries(queries, 'reports', 'update').some((u) => (u.payload as { status?: string }).status === 'fixed')).toBe(true)
    })

    it('a reworked fix waits for a person, even in its recorded fold', async () => {
      batchLines = ['something else entirely', 'and more', 'export const FOLDED = true']
      const { db, queries } = fakeDb(fold(1354))
      expect((await check(db, batch())).match).toBeNull()
      // Its recorded batch merged without its lines: noted, so the bug asks a person (bug-state link_shipped).
      expect(findQueries(queries, 'reports', 'update').map((u) => u.payload)).toEqual([{ custom_metadata: { folded_into: { ...fold(1354).folded_into, merged_at: '2026-12-04T07:04:00Z' } } }])
      expect((await check(fakeDb({}).db, batch({ body: `Batch.\n\nMushi report: ${RID}` }))).match).toBeNull()
    })

    // With every line in the batch: only the naming and the guards decide here.
    // mushi-report: 17d139cb-8262-4eae-8036-d9e8100c3248
    it('a batch that merges while the fix PR is still open marks the report fixed when it carries the lines', async () => {
      const openFix = { ...closedFix, pr_state: 'open' }
      const { db, queries } = createFakeDb((q: FakeQuery) => {
        if (q.table === 'fix_attempts' && q.op === 'select' && q.columns?.startsWith('id, project_id')) {
          const closedOnly = q.filters.some((f) => f.method === 'eq' && f.args[0] === 'pr_state' && f.args[1] === 'closed')
          const includesOpen = q.filters.some((f) => f.method === 'in' && f.args[0] === 'pr_state' && Array.isArray(f.args[1]) && (f.args[1] as string[]).includes('open'))
          if (closedOnly) return { data: [] }
          // Honors `.in('report_id')`: a query that names other reports does not get this row.
          if (includesOpen) return { data: openAttemptPage(q, [openFix]) }
          return { data: [] }
        }
        if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: 0 } as never
        if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: openFix.id } }
        if (q.table === 'reports' && q.op === 'select' && q.columns === 'id, custom_metadata') return { data: [{ id: RID, custom_metadata: {} }] }
        if (q.table === 'reports' && q.op === 'select') return { data: { id: RID, status: 'fixing', reporter_token_hash: null, custom_metadata: {} } }
        if (q.table === 'reports' && q.op === 'update') return { data: { id: RID } }
        return { data: null }
      })
      const openGh = new ShipGithub((async (url: string) => {
        const u = new URL(url)
        const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        const base = `/repos/${REPO}`
        if (u.pathname === `${base}/pulls/1348`) return json(rawPull(1348, { state: 'open', merged_at: null, closed_at: null, created_at: '2026-12-03T09:00:00Z' }))
        if (u.pathname === `${base}/pulls/1348/files`) return json(files(LINES))
        if (u.pathname === `${base}/pulls/1354/files`) return json(files(LINES))
        if (u.pathname === `${base}/pulls/1354/commits`) return json([{ sha: 'b'.repeat(40) }])
        if (/\/issues\/\d+\/comments$/.test(u.pathname)) return json([])
        return json({}, 404)
      }) as never, 'ghs_token', 40)
      const release = toPullFacts(batch({ body: `Reviewed fixes.\n\nMushi report: ${RID}` }))!
      expect(await shipScanMergedPr(db as never, openGh, { repo: REPO, release, projectIds: ['proj-1'], now: new Date('2026-12-04T07:05:00Z'), defaultBranch: 'master' })).toBe(1)
      expect(findQueries(queries, 'reports', 'update').some((u) => (u.payload as { status?: string }).status === 'fixed')).toBe(true)
    })

    it('an open fix whose report records the fold is shipped when the batch body omits the report id', async () => {
      const openFix = { ...closedFix, pr_state: 'open' }
      const otherId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
      const recorded = fold(1354)
      const { db, queries } = createFakeDb((q: FakeQuery) => {
        if (q.table === 'reports' && q.op === 'select' && q.columns === 'id, custom_metadata') {
          return {
            data: [
              { id: RID, custom_metadata: recorded },
              {
                id: otherId,
                custom_metadata: {
                  folded_into: { pr_number: 1354, pr_url: 'https://github.com/other/repo/pull/1354', from_pr_number: 9, at: '2026-12-04T07:04:10Z' },
                },
              },
            ],
          }
        }
        if (q.table === 'fix_attempts' && q.op === 'select' && q.columns?.startsWith('id, project_id')) {
          const closedOnly = q.filters.some((f) => f.method === 'eq' && f.args[0] === 'pr_state' && f.args[1] === 'closed')
          const includesOpen = q.filters.some((f) => f.method === 'in' && f.args[0] === 'pr_state' && Array.isArray(f.args[1]) && (f.args[1] as string[]).includes('open'))
          if (closedOnly) return { data: [] }
          if (includesOpen) return { data: openAttemptPage(q, [openFix]) }
          return { data: [] }
        }
        if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: 0 } as never
        if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: openFix.id } }
        if (q.table === 'reports' && q.op === 'select') return { data: { id: RID, status: 'fixing', reporter_token_hash: null, custom_metadata: recorded } }
        if (q.table === 'reports' && q.op === 'update') return { data: { id: RID } }
        return { data: null }
      })
      const openGh = new ShipGithub((async (url: string) => {
        const u = new URL(url)
        const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        const base = `/repos/${REPO}`
        if (u.pathname === `${base}/pulls/1348`) return json(rawPull(1348, { state: 'open', merged_at: null, closed_at: null, created_at: '2026-12-03T09:00:00Z' }))
        if (u.pathname === `${base}/pulls/1348/files`) return json(files(LINES))
        if (u.pathname === `${base}/pulls/1354/files`) return json(files(LINES))
        if (u.pathname === `${base}/pulls/1354/commits`) return json([{ sha: 'b'.repeat(40) }])
        if (/\/issues\/\d+\/comments$/.test(u.pathname)) return json([])
        return json({}, 404)
      }) as never, 'ghs_token', 40)
      const release = toPullFacts(batch({ body: 'Reviewed fixes.' }))!
      expect(release.body).not.toContain(RID)
      expect(await shipScanMergedPr(db as never, openGh, { repo: REPO, release, projectIds: ['proj-1'], now: new Date('2026-12-04T07:05:00Z'), defaultBranch: 'master' })).toBe(1)
      const foldLookup = queries.find((q) => q.table === 'reports' && q.op === 'select' && q.filters.some((f) => f.method === 'eq' && f.args[0] === 'custom_metadata->folded_into->>pr_number'))
      expect(foldLookup?.filters.find((f) => f.method === 'eq' && f.args[0] === 'custom_metadata->folded_into->>pr_number')?.args[1]).toBe('1354')
      const openQuery = queries.find((q) => q.table === 'fix_attempts' && q.op === 'select' && q.filters.some((f) => f.method === 'in' && f.args[0] === 'pr_state' && Array.isArray(f.args[1]) && (f.args[1] as string[]).includes('open')))
      expect(reportIdsIn(openQuery!)).toEqual([RID])
      expect(findQueries(queries, 'reports', 'update').some((u) => (u.payload as { status?: string }).status === 'fixed')).toBe(true)
    })

    // The fold lookup used to take 200 unordered rows for the pull request number, then drop other
    // repositories in memory. Those rows filled the page and the fold in this repository never arrived.
    it('a recorded fold in this repo is not crowded out by the same pull request number elsewhere', async () => {
      const target = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
      const recorded = fold(1354)
      const other = (id: string, repoName: string) => ({
        id,
        custom_metadata: {
          folded_into: { pr_number: 1354, pr_url: `https://github.com/${repoName}/pull/1354`, from_pr_number: 9, at: '2026-12-04T07:04:10Z' },
        },
      })
      const page = Array.from({ length: 200 }, (_, i) => other(`00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, 'other/repo'))
      const { db, queries } = createFakeDb((q: FakeQuery) => {
        if (q.table === 'reports' && q.op === 'select' && q.filters.some((f) => f.method === 'eq' && f.args[0] === 'custom_metadata->folded_into->>pr_number')) {
          const like = q.filters.find((f) => f.method === 'ilike' && f.args[0] === 'custom_metadata->folded_into->>pr_url')
          const rows = like && sqlIlike(`https://github.com/${REPO}/pull/1354`, String(like.args[1]))
            ? [{ id: target, custom_metadata: recorded }]
            : page
          return { data: rows }
        }
        if (q.table === 'fix_attempts' && q.op === 'select' && q.columns?.startsWith('id, project_id')) return { data: [] }
        if (q.table === 'reports' && q.op === 'select' && q.columns === 'id, custom_metadata') return { data: [] }
        return { data: null }
      })
      const release = toPullFacts(batch({ body: 'Reviewed fixes.' }))!
      const quiet = new ShipGithub((async () => new Response(JSON.stringify([]), { status: 200, headers: { 'x-ratelimit-remaining': '4000' } })) as never, 'ghs_token', 1)
      await shipScanMergedPr(db as never, quiet, { repo: REPO, release, projectIds: ['proj-1'], now: new Date('2026-12-04T07:05:00Z'), defaultBranch: 'master' })
      const foldLookup = queries.find((q) => q.table === 'reports' && q.op === 'select' && q.filters.some((f) => f.method === 'eq' && f.args[0] === 'custom_metadata->folded_into->>pr_number'))
      expect(foldLookup?.filters.find((f) => f.method === 'ilike' && f.args[0] === 'custom_metadata->folded_into->>pr_url')?.args[1]).toBe(`%github.com/${REPO}/pull/%`)
      expect(foldLookup?.filters.filter((f) => f.method === 'order').map((f) => f.args[0])).toEqual(['id'])
      const openQuery = queries.find((q) => q.table === 'fix_attempts' && q.op === 'select' && q.filters.some((f) => f.method === 'in' && f.args[0] === 'pr_state' && Array.isArray(f.args[1]) && (f.args[1] as string[]).includes('open')))
      expect(reportIdsIn(openQuery!)).toEqual([target])
    })

    it('pages recorded folds in id order when one page of this repository is full', async () => {
      const target = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
      const foldRow = (id: string) => ({
        id,
        custom_metadata: {
          folded_into: { pr_number: 1354, pr_url: `https://github.com/${REPO}/pull/1354`, from_pr_number: 9, at: '2026-12-04T07:04:10Z' },
        },
      })
      const first = Array.from({ length: 200 }, (_, i) => foldRow(`00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`))
      const lastId = first[first.length - 1]!.id
      const { db, queries } = createFakeDb((q: FakeQuery) => {
        if (q.table === 'reports' && q.op === 'select' && q.filters.some((f) => f.method === 'eq' && f.args[0] === 'custom_metadata->folded_into->>pr_number')) {
          const after = q.filters.find((f) => f.method === 'gt' && f.args[0] === 'id')?.args[1]
          return { data: after ? [foldRow(target)] : first }
        }
        if (q.table === 'fix_attempts' && q.op === 'select' && q.columns?.startsWith('id, project_id')) return { data: [] }
        if (q.table === 'reports' && q.op === 'select' && q.columns === 'id, custom_metadata') return { data: [] }
        return { data: null }
      })
      const release = toPullFacts(batch({ body: 'Reviewed fixes.' }))!
      const quiet = new ShipGithub((async () => new Response(JSON.stringify([]), { status: 200, headers: { 'x-ratelimit-remaining': '4000' } })) as never, 'ghs_token', 1)
      await shipScanMergedPr(db as never, quiet, { repo: REPO, release, projectIds: ['proj-1'], now: new Date('2026-12-04T07:05:00Z'), defaultBranch: 'master' })
      const foldQueries = queries.filter((q) => q.table === 'reports' && q.op === 'select' && q.filters.some((f) => f.method === 'eq' && f.args[0] === 'custom_metadata->folded_into->>pr_number'))
      expect(foldQueries).toHaveLength(2)
      expect(foldQueries[1]!.filters.find((f) => f.method === 'gt' && f.args[0] === 'id')?.args[1]).toBe(lastId)
      const openQueries = queries.filter((q) => q.table === 'fix_attempts' && q.op === 'select' && q.filters.some((f) => f.method === 'in' && f.args[0] === 'pr_state' && Array.isArray(f.args[1]) && (f.args[1] as string[]).includes('open')))
      expect(openQueries.some((q) => reportIdsIn(q)?.includes(target))).toBe(true)
      expect(openQueries.every((q) => (reportIdsIn(q)?.length ?? 0) <= REPORT_ID_PAGE)).toBe(true)
    })

    it('ships an open fix whose report id is the first one past a full page of the lookup', async () => {
      const target = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
      const sha = 'c'.repeat(40)
      const decoys = Array.from({ length: REPORT_ID_PAGE }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`)
      const foldRow = (id: string) => ({
        id,
        custom_metadata: {
          folded_into: { pr_number: 1354, pr_url: `https://github.com/${REPO}/pull/1354`, from_pr_number: 9, at: '2026-12-04T07:04:10Z' },
        },
      })
      const openFix = { ...closedFix, id: 'fa-past-page', report_id: target, pr_state: 'open', commit_sha: sha }
      const { db, queries } = createFakeDb((q: FakeQuery) => {
        if (q.table === 'reports' && q.op === 'select' && q.filters.some((f) => f.method === 'eq' && f.args[0] === 'custom_metadata->folded_into->>pr_number')) {
          return { data: [...decoys, target].map(foldRow) }
        }
        if (q.table === 'fix_attempts' && q.op === 'select' && q.columns?.startsWith('id, project_id')) {
          const closedOnly = q.filters.some((f) => f.method === 'eq' && f.args[0] === 'pr_state' && f.args[1] === 'closed')
          const includesOpen = q.filters.some((f) => f.method === 'in' && f.args[0] === 'pr_state' && Array.isArray(f.args[1]) && (f.args[1] as string[]).includes('open'))
          if (closedOnly) return { data: [] }
          if (includesOpen) return { data: openAttemptPage(q, [openFix]) }
          return { data: [] }
        }
        if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: 0 } as never
        if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: openFix.id } }
        if (q.table === 'reports' && q.op === 'select' && q.columns === 'id, custom_metadata') return { data: [foldRow(target)] }
        if (q.table === 'reports' && q.op === 'select') return { data: { id: target, status: 'fixing', reporter_token_hash: null, custom_metadata: foldRow(target).custom_metadata } }
        if (q.table === 'reports' && q.op === 'update') return { data: { id: target } }
        return { data: null }
      })
      const gh = new ShipGithub((async (url: string) => {
        const u = new URL(url)
        const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        const base = `/repos/${REPO}`
        if (u.pathname === `${base}/pulls/1354/commits`) return json([{ sha }])
        if (u.pathname === `${base}/pulls/1348`) return json(rawPull(1348, { state: 'open', merged_at: null, closed_at: null, created_at: '2026-12-03T09:00:00Z', head: { ref: 'mushi/fix-1348', sha } }))
        return json({}, 404)
      }) as never, 'ghs_token', 40)
      const release = toPullFacts(batch({ body: 'Reviewed fixes.' }))!
      expect(await shipScanMergedPr(db as never, gh, { repo: REPO, release, projectIds: ['proj-1'], now: new Date('2026-12-04T07:05:00Z'), defaultBranch: 'master' })).toBe(1)
      const openQueries = queries.filter((q) => q.table === 'fix_attempts' && q.op === 'select' && q.filters.some((f) => f.method === 'in' && f.args[0] === 'pr_state' && Array.isArray(f.args[1]) && (f.args[1] as string[]).includes('open')))
      expect(openQueries.length).toBeGreaterThan(1)
      expect(reportIdsIn(openQueries[0]!)).toEqual(decoys)
      expect(reportIdsIn(openQueries[0]!)!.length).toBe(REPORT_ID_PAGE)
      expect(reportIdsIn(openQueries[1]!)).toEqual([target])
      expect(findQueries(queries, 'reports', 'update').some((u) => (u.payload as { status?: string }).status === 'fixed' && u.filters.some((f) => f.method === 'eq' && f.args[0] === 'id' && f.args[1] === target))).toBe(true)
    })

    // The open lookup used to keep the 20 newest open attempts, then drop the ones
    // in another repo. One report's retries filled that page, and the scan then
    // spent its read budget on closed attempts, so a listed fix already in this
    // repo was never checked.
    it('an open fix in this repo is still shipped when newer attempts would fill the page or the read budget', async () => {
      const eligible = { ...closedFix, pr_state: 'open', created_at: '2026-12-03T09:00:00Z' }
      const stamp = (at: string, i: number) => new Date(Date.parse(at) - i * 1000).toISOString()
      const other = Array.from({ length: 20 }, (_, i) => ({
        ...closedFix,
        id: `fa-other-${i}`,
        pr_state: 'open',
        pr_number: 3000 + i,
        pr_url: `https://github.com/other/repo/pull/${3000 + i}`,
        created_at: stamp('2026-12-04T06:59:00Z', i),
        commit_sha: null,
      }))
      const decoys = Array.from({ length: 20 }, (_, i) => ({
        ...closedFix,
        id: `fa-decoy-${i}`,
        pr_state: 'open',
        pr_number: 3100 + i,
        pr_url: `https://github.com/${REPO}/pull/${3100 + i}`,
        created_at: stamp('2026-12-04T06:30:00Z', i),
        commit_sha: null,
      }))
      const closed = Array.from({ length: 21 }, (_, i) => ({
        ...closedFix,
        id: `fa-closed-${i}`,
        pr_state: 'closed',
        pr_number: 3200 + i,
        pr_url: `https://github.com/${REPO}/pull/${3200 + i}`,
        created_at: stamp('2026-12-04T05:00:00Z', i),
        commit_sha: null,
      }))
      const { db, queries } = createFakeDb((q: FakeQuery) => {
        if (q.table === 'fix_attempts' && q.op === 'select' && q.columns?.startsWith('id, project_id')) {
          const closedOnly = q.filters.some((f) => f.method === 'eq' && f.args[0] === 'pr_state' && f.args[1] === 'closed')
          const includesOpen = q.filters.some((f) => f.method === 'in' && f.args[0] === 'pr_state' && Array.isArray(f.args[1]) && (f.args[1] as string[]).includes('open'))
          if (closedOnly) return { data: openAttemptPage(q, closed) }
          if (includesOpen) return { data: openAttemptPage(q, [...other, ...decoys, eligible]) }
          return { data: [] }
        }
        if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: 0 } as never
        if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: eligible.id } }
        if (q.table === 'reports' && q.op === 'select' && q.columns === 'id, custom_metadata') return { data: [{ id: RID, custom_metadata: {} }] }
        if (q.table === 'reports' && q.op === 'select') return { data: { id: RID, status: 'fixing', reporter_token_hash: null, custom_metadata: {} } }
        if (q.table === 'reports' && q.op === 'update') return { data: { id: RID } }
        return { data: null }
      })
      const calls: string[] = []
      const openGh = new ShipGithub((async (url: string) => {
        const u = new URL(url)
        calls.push(u.pathname)
        const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        const base = `/repos/${REPO}`
        const n = Number(/\/pulls\/(\d+)/.exec(u.pathname)?.[1])
        if (u.pathname === `${base}/pulls/1348`) return json(rawPull(1348, { state: 'open', merged_at: null, closed_at: null, created_at: '2026-12-03T09:00:00Z' }))
        if (u.pathname === `${base}/pulls/1348/files`) return json(files(LINES))
        if (u.pathname === `${base}/pulls/1354/files`) return json(files(LINES))
        if (u.pathname === `${base}/pulls/1354/commits`) return json([{ sha: 'b'.repeat(40) }])
        if (/\/pulls\/\d+\/files$/.test(u.pathname)) return json([])
        if (/\/pulls\/\d+$/.test(u.pathname) && n >= 3100) {
          const state = n >= 3200 ? 'closed' : 'open'
          return json(rawPull(n, { state, merged_at: null, closed_at: state === 'closed' ? '2026-12-04T07:00:00Z' : null, created_at: '2026-12-04T05:00:00Z' }))
        }
        if (/\/issues\/\d+\/comments$/.test(u.pathname)) return json([])
        return json({}, 404)
      }) as never, 'ghs_token', 200)
      const release = toPullFacts(batch({ body: `Reviewed fixes.\n\nMushi report: ${RID}` }))!
      expect(await shipScanMergedPr(db as never, openGh, { repo: REPO, release, projectIds: ['proj-1'], now: new Date('2026-12-04T07:05:00Z'), defaultBranch: 'master' })).toBe(1)
      expect(findQueries(queries, 'reports', 'update').some((u) => (u.payload as { status?: string }).status === 'fixed')).toBe(true)
      const openQueries = queries.filter((q) => q.table === 'fix_attempts' && q.op === 'select' && q.filters.some((f) => f.method === 'in' && f.args[0] === 'pr_state' && Array.isArray(f.args[1]) && (f.args[1] as string[]).includes('open')))
      expect(openQueries.length).toBeGreaterThan(1)
      expect(openQueries.every((q) => q.filters.some((f) => (f.method === 'ilike' || f.method === 'like') && f.args[0] === 'pr_url' && String(f.args[1]).toLowerCase().includes(`${REPO}/pull/`)))).toBe(true)
      expect(calls.some((c) => c.endsWith('/pulls/1348'))).toBe(true)
    })

    it('reserves the shared GitHub budget for a closed fix when listed open and closed attempts compete', async () => {
      const openReport = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      const closedReport = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
      const openAttempt = { ...closedFix, id: 'fa-open', report_id: openReport, pr_state: 'open', pr_number: 1400, pr_url: `https://github.com/${REPO}/pull/1400`, commit_sha: null }
      const closedAttempt = { ...closedFix, id: 'fa-closed', report_id: closedReport, pr_state: 'closed', pr_number: 1401, pr_url: `https://github.com/${REPO}/pull/1401`, commit_sha: 'd'.repeat(40) }
      const { db } = scripted({ open: [openAttempt], closed: [closedAttempt] })
      const release = toPullFacts(batch({ body: `Mushi report: ${openReport}\nMushi report: ${closedReport}` }))!
      const calls: string[] = []
      const tight = new ShipGithub((async (url: string) => {
        const u = new URL(url)
        calls.push(u.pathname)
        const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        const base = `/repos/${REPO}`
        if (u.pathname === `${base}/pulls/${release.number}/commits`) return json([{ sha: closedAttempt.commit_sha }])
        if (u.pathname === `${base}/pulls/1400`) return json(rawPull(1400, { state: 'open', merged_at: null, closed_at: null }))
        if (u.pathname === `${base}/pulls/1401`) return json(rawPull(1401, { head: { ref: 'mushi/fix-1401', sha: closedAttempt.commit_sha } }))
        if (/\/pulls\/\d+\/files$/.test(u.pathname)) return json([])
        return json({}, 404)
      }) as never, 'ghs_token', 4)

      expect(await shipScanMergedPr(db as never, tight, { repo: REPO, release, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(1)
      expect(calls).toContain(`/repos/${REPO}/pulls/1401`)
    })

    // Two calls are left: the commit list, then the closed fix's pull. Reading the batch diff
    // first, because an open candidate needs content, used to spend the second call.
    it('a tight budget verifies a closed fix by its commit before a diff another candidate needs', async () => {
      const openReport = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      const closedReport = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
      const closedSha = 'd'.repeat(40)
      const openAttempt = { ...closedFix, id: 'fa-open-diff', report_id: openReport, pr_state: 'open', pr_number: 1400, pr_url: `https://github.com/${REPO}/pull/1400`, commit_sha: null }
      const closedAttempt = { ...closedFix, id: 'fa-closed-commit', report_id: closedReport, pr_state: 'closed', pr_number: 1401, pr_url: `https://github.com/${REPO}/pull/1401`, commit_sha: closedSha }
      const { db, queries } = scripted({ open: [openAttempt], closed: [closedAttempt] })
      const release = toPullFacts(batch({ body: `Mushi report: ${openReport}\nMushi report: ${closedReport}` }))!
      const calls: string[] = []
      const budget = 2
      const gh = new ShipGithub((async (url: string) => {
        const u = new URL(url)
        calls.push(u.pathname)
        const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        const base = `/repos/${REPO}`
        if (u.pathname === `${base}/pulls/${release.number}/commits`) return json([{ sha: closedSha }])
        if (u.pathname === `${base}/pulls/1401`) return json(rawPull(1401, { head: { ref: 'mushi/fix-1401', sha: closedSha }, created_at: closedAttempt.created_at }))
        if (/\/pulls\/\d+\/files$/.test(u.pathname)) return json(files(LINES))
        return json({}, 404)
      }) as never, 'ghs_token', budget)

      expect(await shipScanMergedPr(db as never, gh, { repo: REPO, release, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(1)
      expect(calls).toContain(`/repos/${REPO}/pulls/1401`)
      expect(calls.some((c) => c.endsWith('/files'))).toBe(false)
      expect(gh.calls).toBeLessThanOrEqual(budget)
      expect(findQueries(queries, 'reports', 'update').some((u) => (u.payload as { status?: string }).status === 'fixed' && u.filters.some((f) => f.method === 'eq' && f.args[0] === 'id' && f.args[1] === closedReport))).toBe(true)
    })

    it('a listed open fix is still checked when closed fixes would exhaust the GitHub budget', async () => {
      const openReport = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      const openSha = 'a'.repeat(40)
      const openAttempt = { ...closedFix, id: 'fa-open-budget', report_id: openReport, pr_state: 'open', pr_number: 1400, pr_url: `https://github.com/${REPO}/pull/1400`, commit_sha: openSha }
      const closedAttempts = [1, 2, 3, 4].map((i) => ({
        ...closedFix,
        id: `fa-closed-budget-${i}`,
        report_id: `bbbbbbbb-bbbb-4bbb-8bbb-00000000000${i}`,
        pr_state: 'closed',
        pr_number: 1500 + i,
        pr_url: `https://github.com/${REPO}/pull/${1500 + i}`,
        commit_sha: null,
      }))
      const { db } = scripted({ open: [openAttempt], closed: closedAttempts })
      const release = toPullFacts(batch({ body: [`Mushi report: ${openReport}`, ...closedAttempts.map((a) => `Mushi report: ${a.report_id}`)].join('\n') }))!
      const calls: string[] = []
      const budget = 5
      const gh = new ShipGithub((async (url: string) => {
        const u = new URL(url)
        calls.push(u.pathname)
        const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        const base = `/repos/${REPO}`
        if (u.pathname === `${base}/pulls/${release.number}/commits`) return json([{ sha: openSha }])
        if (u.pathname === `${base}/pulls/1400`) return json(rawPull(1400, { state: 'open', merged_at: null, closed_at: null, head: { ref: 'mushi/fix-1400', sha: openSha } }))
        if (/\/pulls\/15\d\d$/.test(u.pathname)) {
          const n = Number(u.pathname.split('/').pop())
          return json(rawPull(n, { head: { ref: `mushi/fix-${n}`, sha: String(n).padStart(40, 'c') } }))
        }
        if (/\/pulls\/\d+\/files$/.test(u.pathname)) return json([])
        return json({}, 404)
      }) as never, 'ghs_token', budget)

      expect(await shipScanMergedPr(db as never, gh, { repo: REPO, release, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(1)
      const openAt = calls.indexOf(`/repos/${REPO}/pulls/1400`)
      const closedAt = calls.findIndex((c) => /\/pulls\/15\d\d$/.test(c))
      expect(openAt).toBeGreaterThanOrEqual(0)
      expect(closedAt === -1 || openAt < closedAt).toBe(true)
    })

    // A squash is not in the commit list. One reserved call can pull the closed fix and still
    // leave its diff unread, so the content match never runs. The open fix needs that diff too.
    it('a tight budget still verifies a squash by its diff when an open fix also needs one', async () => {
      const openReport = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      const closedReport = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
      const lines = ['const a = shipped(1)', 'const b = shipped(2)', 'const c = shipped(3)', 'return a + b + c', 'log(a, b)', 'export const DONE = true']
      const patch = files(lines)
      const openAttempt = { ...closedFix, id: 'fa-open-content', report_id: openReport, pr_state: 'open', pr_number: 1400, pr_url: `https://github.com/${REPO}/pull/1400`, commit_sha: null }
      const closedAttempt = { ...closedFix, id: 'fa-closed-content', report_id: closedReport, pr_state: 'closed', pr_number: 1401, pr_url: `https://github.com/${REPO}/pull/1401`, commit_sha: 'd'.repeat(40) }
      const { db, queries } = scripted({ open: [openAttempt], closed: [closedAttempt] })
      const release = toPullFacts(batch({ body: `Mushi report: ${openReport}\nMushi report: ${closedReport}` }))!
      const calls: string[] = []
      const budget = 5
      const gh = new ShipGithub((async (url: string) => {
        const u = new URL(url)
        calls.push(u.pathname)
        const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        const base = `/repos/${REPO}`
        if (u.pathname === `${base}/pulls/${release.number}/commits`) return json([{ sha: 'b'.repeat(40) }])
        if (u.pathname === `${base}/pulls/1400`) return json(rawPull(1400, { state: 'open', merged_at: null, closed_at: null, created_at: openAttempt.created_at }))
        if (u.pathname === `${base}/pulls/1401`) return json(rawPull(1401, { created_at: closedAttempt.created_at, head: { ref: 'mushi/fix-1401', sha: closedAttempt.commit_sha } }))
        if (u.pathname === `${base}/pulls/1400/files` || u.pathname === `${base}/pulls/1401/files` || u.pathname === `${base}/pulls/${release.number}/files`) return json(patch)
        return json({}, 404)
      }) as never, 'ghs_token', budget)

      expect(await shipScanMergedPr(db as never, gh, { repo: REPO, release, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(1)
      expect(calls).toContain(`/repos/${REPO}/pulls/1401/files`)
      expect(gh.calls).toBeLessThanOrEqual(budget)
      expect(findQueries(queries, 'reports', 'update').some((u) => (u.payload as { status?: string }).status === 'fixed' && u.filters.some((f) => f.method === 'eq' && f.args[0] === 'id' && f.args[1] === closedReport))).toBe(true)
    })

    // A closed row the batch does not name, and whose commit it does not carry, is not read.
    // Reserving a call for it used to stop the listed open fix one call short of its own diff.
    it('an ineligible closed row does not reserve a call a listed open content fix needs', async () => {
      const openReport = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      const lines = ['const a = shipped(1)', 'const b = shipped(2)', 'const c = shipped(3)', 'return a + b + c', 'log(a, b)', 'export const DONE = true']
      const openAttempt = { ...closedFix, id: 'fa-open-only', report_id: openReport, pr_state: 'open', pr_number: 1400, pr_url: `https://github.com/${REPO}/pull/1400`, commit_sha: null }
      const ineligible = { ...closedFix, id: 'fa-ineligible', report_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', pr_state: 'closed', pr_number: 1402, pr_url: `https://github.com/${REPO}/pull/1402`, commit_sha: null }
      const { db, queries } = scripted({ open: [openAttempt], closed: [ineligible] })
      const release = toPullFacts(batch({ body: `Mushi report: ${openReport}` }))!
      const calls: string[] = []
      const budget = 4
      const gh = new ShipGithub((async (url: string) => {
        const u = new URL(url)
        calls.push(u.pathname)
        const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        const base = `/repos/${REPO}`
        if (u.pathname === `${base}/pulls/${release.number}/commits`) return json([{ sha: 'b'.repeat(40) }])
        if (u.pathname === `${base}/pulls/1400`) return json(rawPull(1400, { state: 'open', merged_at: null, closed_at: null, created_at: openAttempt.created_at }))
        if (u.pathname === `${base}/pulls/1400/files` || u.pathname === `${base}/pulls/${release.number}/files`) return json(files(lines))
        return json({}, 404)
      }) as never, 'ghs_token', budget)

      expect(await shipScanMergedPr(db as never, gh, { repo: REPO, release, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(1)
      expect(calls.some((c) => c.endsWith('/pulls/1402'))).toBe(false)
      expect(gh.calls).toBeLessThanOrEqual(budget)
      expect(findQueries(queries, 'reports', 'update').some((u) => (u.payload as { status?: string }).status === 'fixed' && u.filters.some((f) => f.method === 'eq' && f.args[0] === 'id' && f.args[1] === openReport))).toBe(true)
    })

    it('pages listed open attempts by a stable created-at and id cursor', async () => {
      const reportId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
      const createdAt = '2026-12-04T06:00:00Z'
      const page = Array.from({ length: 20 }, (_, i) => ({
        ...closedFix,
        id: `fa-${String(99 - i).padStart(2, '0')}`,
        report_id: reportId,
        pr_state: 'open',
        pr_number: 1500 + i,
        pr_url: `https://github.com/${REPO}/pull/${1500 + i}`,
        created_at: createdAt,
      }))
      const { db, queries } = createFakeDb((q: FakeQuery) => {
        if (q.table === 'fix_attempts' && q.op === 'select' && q.columns?.startsWith('id, project_id')) {
          const openLookup = q.filters.some((f) => f.method === 'in' && f.args[0] === 'pr_state')
          if (!openLookup) return { data: [] }
          return { data: q.filters.some((f) => f.method === 'or') ? [] : page }
        }
        return { data: null }
      })
      const release = toPullFacts(batch({ body: `Mushi report: ${reportId}` }))!
      const exhausted = new ShipGithub((async () => new Response(JSON.stringify([]), { status: 200, headers: { 'x-ratelimit-remaining': '4000' } })) as never, 'ghs_token', 1)

      await shipScanMergedPr(db as never, exhausted, { repo: REPO, release, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })

      const openQueries = queries.filter((q) => q.table === 'fix_attempts' && q.op === 'select' && q.filters.some((f) => f.method === 'in' && f.args[0] === 'pr_state'))
      expect(openQueries).toHaveLength(2)
      expect(openQueries.every((q) => !q.filters.some((f) => f.method === 'range'))).toBe(true)
      expect(openQueries[0]!.filters.filter((f) => f.method === 'order').map((f) => f.args[0])).toEqual(['created_at', 'id'])
      expect(openQueries[1]!.filters.find((f) => f.method === 'or')?.args[0]).toBe(`created_at.lt.${createdAt},and(created_at.eq.${createdAt},id.lt.fa-80)`)
    })

    it('an open attempt whose report the batch does not name is not shipped', async () => {
      const OTHER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      const openFix = { ...closedFix, pr_state: 'open' }
      const unlistedSha = '9'.repeat(40)
      const unlisted = {
        ...closedFix,
        id: 'fa-unlisted',
        report_id: OTHER,
        pr_state: 'open',
        pr_number: 1399,
        pr_url: `https://github.com/${REPO}/pull/1399`,
        commit_sha: unlistedSha,
        created_at: '2026-12-04T06:00:00Z',
      }
      const { db, queries } = createFakeDb((q: FakeQuery) => {
        if (q.table === 'fix_attempts' && q.op === 'select' && q.columns?.startsWith('id, project_id')) {
          const closedOnly = q.filters.some((f) => f.method === 'eq' && f.args[0] === 'pr_state' && f.args[1] === 'closed')
          const includesOpen = q.filters.some((f) => f.method === 'in' && f.args[0] === 'pr_state' && Array.isArray(f.args[1]) && (f.args[1] as string[]).includes('open'))
          if (closedOnly) return { data: [] }
          if (includesOpen) return { data: openAttemptPage(q, [unlisted, openFix]) }
          return { data: [] }
        }
        if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: 0 } as never
        if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: openFix.id } }
        if (q.table === 'reports' && q.op === 'select' && q.columns === 'id, custom_metadata') return { data: [{ id: RID, custom_metadata: {} }] }
        if (q.table === 'reports' && q.op === 'select') {
          const id = q.filters.find((f) => f.method === 'eq' && f.args[0] === 'id')?.args[1]
          return { data: { id: id ?? RID, status: 'fixing', reporter_token_hash: null, custom_metadata: {} } }
        }
        if (q.table === 'reports' && q.op === 'update') return { data: { id: q.filters.find((f) => f.method === 'eq' && f.args[0] === 'id')?.args[1] ?? RID } }
        return { data: null }
      })
      const calls: string[] = []
      const openGh = new ShipGithub((async (url: string) => {
        const u = new URL(url)
        calls.push(u.pathname)
        const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        const base = `/repos/${REPO}`
        if (u.pathname === `${base}/pulls/1348`) return json(rawPull(1348, { state: 'open', merged_at: null, closed_at: null, created_at: '2026-12-03T09:00:00Z' }))
        if (u.pathname === `${base}/pulls/1348/files`) return json(files(LINES))
        if (u.pathname === `${base}/pulls/1399`) return json(rawPull(1399, { state: 'open', merged_at: null, closed_at: null, created_at: '2026-12-04T06:00:00Z', head: { ref: 'mushi/fix-1399', sha: unlistedSha } }))
        if (u.pathname === `${base}/pulls/1354/files`) return json(files(LINES))
        if (u.pathname === `${base}/pulls/1354/commits`) return json([{ sha: 'b'.repeat(40) }, { sha: unlistedSha }])
        if (/\/issues\/\d+\/comments$/.test(u.pathname)) return json([])
        return json({}, 404)
      }) as never, 'ghs_token', 40)
      const release = toPullFacts(batch({ body: `Reviewed fixes.\n\nMushi report: ${RID}` }))!
      expect(await shipScanMergedPr(db as never, openGh, { repo: REPO, release, projectIds: ['proj-1'], now: new Date('2026-12-04T07:05:00Z'), defaultBranch: 'master' })).toBe(1)
      expect(calls.some((c) => c.endsWith('/pulls/1399'))).toBe(false)
      expect(findQueries(queries, 'reports', 'update').some((u) => (u.payload as { status?: string }).status === 'fixed' && u.filters.some((f) => f.method === 'eq' && f.args[0] === 'id' && f.args[1] === OTHER))).toBe(false)
    })

    it('a fold into another PR, a batch that names nothing, or one merged before the fix opened ships nothing', async () => {
      expect((await check(fakeDb(fold(1499)).db, batch())).match).toBeNull()
      expect((await check(fakeDb({}).db, batch())).match).toBeNull()
      expect((await check(fakeDb(fold(1354)).db, batch({ merged_at: '2026-12-03T08:00:00Z' }))).match).toBeNull()
      expect((await check(fakeDb(fold(1354)).db, batch({ title: 'Revert "release: batch (#1354)"' }))).match).toBeNull()
    })
  })

  // R11 (lead, 2026-12-07): only a PR whose head is the same repo can ship a fix or hold its bug in
  // Fixing. A fork PR that carries someone's "Mushi report:" line, or even the fix's own commit, never does.
  describe('a fork PR never ships a fix', () => {
    const RID = '44444444-4444-4444-8444-444444444444'
    const FORK_HEAD = { ref: 'patch-1', sha: 'e'.repeat(40), repo: { full_name: 'someone/mushi-mushi' } }
    const SAME_BASE = { ref: 'master', repo: { full_name: REPO } }
    const forkRelease = rawPull(1217, { ...RELEASE, body: `Mushi report: ${RID}`, head: FORK_HEAD, base: SAME_BASE })
    const sameRelease = rawPull(1217, { ...RELEASE, body: `Mushi report: ${RID}`, head: { ...FORK_HEAD, repo: { full_name: REPO } }, base: SAME_BASE })
    const gh = (pulls: unknown[]) =>
      new ShipGithub((async (url: string) => {
        const u = new URL(url)
        const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'x-ratelimit-remaining': '4000' } })
        const base = `/repos/${REPO}`
        if (u.pathname === base) return json({ default_branch: 'master' })
        if (u.pathname === `${base}/pulls` && u.searchParams.get('state') === 'open') return json(pulls.map((p) => ({ ...(p as object), state: 'open', merged_at: null })))
        if (u.pathname === `${base}/pulls`) return json(pulls)
        if (u.pathname === `${base}/pulls/1214`) return json(rawPull(1214))
        if (u.pathname === `${base}/pulls/1217/commits`) return json([{ sha: FIX_SHA }])
        if (/\/pulls\/\d+\/files$/.test(u.pathname)) return json([])
        if (/\/issues\/\d+\/comments$/.test(u.pathname)) return json([])
        return json({}, 404)
      }) as never, 'ghs_token', 40)

    it('the close check: carrying the fix commit and its report line from a fork ships nothing', async () => {
      expect(await findReleaseForClosedFix(gh([forkRelease]), REPO, { ...toPullFacts(rawPull(1214))!, reportId: RID }, NOW)).toBeNull()
      expect(await findReleaseForClosedFix(gh([sameRelease]), REPO, { ...toPullFacts(rawPull(1214))!, reportId: RID }, NOW)).toMatchObject({ evidence: 'commit' })
    })

    it('the merged-PR webhook: a merged fork PR promotes nothing', async () => {
      expect(await shipScanMergedPr(scripted().db as never, gh([]), { repo: REPO, release: toPullFacts(forkRelease)!, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(0)
      expect(await shipScanMergedPr(scripted().db as never, gh([]), { repo: REPO, release: toPullFacts(sameRelease)!, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(1)
    })

    it('the fold finder: an open fork PR listing the report holds nothing in Fixing', async () => {
      const attempt = { report_id: RID, pr_url: `https://github.com/${REPO}/pull/1214`, pr_number: 1214, created_at: '2026-11-20T09:00:00Z' }
      expect(await findFoldingPr(gh([{ ...forkRelease, number: 1300 }]), attempt, NOW)).toBeNull()
      expect(await findFoldingPr(gh([{ ...sameRelease, number: 1300 }]), attempt, NOW)).toMatchObject({ number: 1300 })
    })

    it('a pull with no head repo (a deleted fork) counts as a fork; one with no repo facts at all does not', () => {
      expect(toPullFacts({ ...forkRelease, head: { ...FORK_HEAD, repo: null } })!.fromFork).toBe(true)
      expect(toPullFacts(forkRelease)!.fromFork).toBe(true)
      expect(toPullFacts(sameRelease)!.fromFork).toBe(false)
      expect(toPullFacts(RELEASE)!.fromFork).toBeFalsy()
    })
  })

  it('a revert or a PR into another branch promotes nothing', async () => {
    const { db } = scripted()
    const { gh } = github()
    expect(await shipScanMergedPr(db as never, gh, { repo: REPO, release: toPullFacts({ ...RELEASE, title: 'Revert "release (#1214)"' })!, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(0)
    expect(await shipScanMergedPr(db as never, gh, { repo: REPO, release: toPullFacts({ ...RELEASE, base: { ref: 'develop' } })!, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(0)
  })
})
