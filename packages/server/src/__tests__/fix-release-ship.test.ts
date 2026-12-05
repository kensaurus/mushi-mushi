/**
 * FILE: packages/server/src/__tests__/fix-release-ship.test.ts
 * PURPOSE: A closed fix whose change shipped in a release PR is merged
 *          (console batch 4, W1; live walk 2026-12-01: #1214 shipped in #1217).
 *          The GitHub reads (cached, budgeted), the promotion through
 *          finalizeFixMerge (source 'release_train', merged_via_pr_* in their
 *          own update), the double-count guard, the dry-run backfill and the
 *          merged-PR scan.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeDb, findQueries, type FakeQuery } from './__stubs__/fake-query-recorder.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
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

import { findReleaseForClosedFix, promoteShippedFix, reconcileReleaseShips, shipScanMergedPr } from '../../supabase/functions/_shared/fix-release-ship.ts'
import { ShipGithub, toPullFacts } from '../../supabase/functions/_shared/release-ship-github.ts'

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

function scripted(opts: { siblingMerged?: number; report?: Record<string, unknown> | null; closed?: unknown[] } = {}) {
  return createFakeDb((q: FakeQuery) => {
    if (q.table === 'fix_attempts' && q.op === 'select' && q.columns?.startsWith('id, project_id')) return { data: opts.closed ?? [ATTEMPT] }
    if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: opts.siblingMerged ?? 0 } as never
    if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: ATTEMPT.id } }
    if (q.table === 'reports' && q.op === 'select') return { data: opts.report === undefined ? { id: 'rep-1', status: 'classified', reporter_token_hash: null, custom_metadata: { fix_rejected: { count: 1 }, keep: true } } : opts.report }
    if (q.table === 'reports' && q.op === 'update') return { data: { id: 'rep-1' } }
    return { data: null }
  })
}

describe('promoteShippedFix', () => {
  beforeEach(() => vi.clearAllMocks())

  it('records the fix as merged at the release time, then which PR shipped it, in a separate update', async () => {
    const { db, queries } = scripted()
    const res = await promoteShippedFix(db as never, ATTEMPT, MATCH, REPO)
    expect(res.promoted).toBe(true)
    const updates = findQueries(queries, 'fix_attempts', 'update')
    expect(updates[0].payload).toMatchObject({ merged_at: '2026-11-22T10:00:00.000Z', pr_state: 'merged' })
    expect(updates[0].payload).not.toHaveProperty('merged_via_pr_number')
    expect(updates.find((u) => (u.payload as Record<string, unknown>).merged_via_pr_number === 1217)?.payload).toEqual({
      merged_via_pr_number: 1217,
      merged_via_pr_url: `https://github.com/${REPO}/pull/1217`,
    })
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

  it('writes no watch row when the release merge commit is unknown (never a made-up sha)', async () => {
    const { db, queries } = scripted()
    await promoteShippedFix(db as never, ATTEMPT, MATCH, REPO)
    expect(findQueries(queries, 'fix_merge_gates')).toEqual([])
  })

  it('a missing merged_via column never undoes the merge', async () => {
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'update' && (q.payload as Record<string, unknown>).merged_via_pr_number) return { error: { code: 'PGRST204', message: "Could not find the 'merged_via_pr_number' column" } }
      if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: ATTEMPT.id } }
      if (q.table === 'reports' && q.op === 'select') return { data: { id: 'rep-1', status: 'classified', custom_metadata: null } }
      return { data: null }
    })
    expect((await promoteShippedFix(db as never, ATTEMPT, MATCH, REPO)).promoted).toBe(true)
    expect(findQueries(queries, 'usage_events', 'insert')).toHaveLength(1)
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

  it('a revert or a PR into another branch promotes nothing', async () => {
    const { db } = scripted()
    const { gh } = github()
    expect(await shipScanMergedPr(db as never, gh, { repo: REPO, release: toPullFacts({ ...RELEASE, title: 'Revert "release (#1214)"' })!, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(0)
    expect(await shipScanMergedPr(db as never, gh, { repo: REPO, release: toPullFacts({ ...RELEASE, base: { ref: 'develop' } })!, projectIds: ['proj-1'], now: NOW, defaultBranch: 'master' })).toBe(0)
  })
})
