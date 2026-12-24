/**
 * FILE: packages/server/src/__tests__/fix-pr-folded.test.ts
 * PURPOSE: A fix PR folded into a batch PR is not a rejected fix (F8,
 *          2026-12-02). A person folds reviewed fix PRs into one batch PR,
 *          lists each report in its body as `Mushi report: <uuid>`, and closes
 *          the fix PRs. Before, each close put its report back in the triage
 *          queue (classified / triaged), where auto-fix could send it to an
 *          agent again. Now:
 *            - the close keeps the report in Fixing, notes the batch PR in
 *              custom_metadata.folded_into and adds one timeline event;
 *            - the fixing sweep holds a folded report for FOLD_HOLD_MS;
 *            - the release sweep counts the `Mushi report:` line as listing
 *              the fix, so the batch's merge marks it fixed;
 *            - the webhook and ci-sync ask GitHub for the folding PR.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeDb, eqValue, findQueries } from './__stubs__/fake-query-recorder.ts'

const mocks = vi.hoisted(() => ({ dispatchPluginEventDetached: vi.fn(async () => undefined) }))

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
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({
  dispatchPluginEventDetached: (...args: unknown[]) => mocks.dispatchPluginEventDetached(...(args as [])),
}))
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

import { finalizeFixClosedUnmerged, holdReportsFoldedLate, reconcileStuckFixingReports } from '../../supabase/functions/_shared/fix-merge.ts'
import { closeFixPullRequest } from '../../supabase/functions/_shared/fix-close.ts'
import { deciderFromConsole, deciderFromConsoleSignals } from '../../supabase/functions/_shared/fix-decisions.ts'
import { decideFixingReport, FOLD_HOLD_MS } from '../../supabase/functions/_shared/fix-loop-status.ts'
import { findFoldingPr } from '../../supabase/functions/_shared/fix-release-ship.ts'
import { ShipGithub } from '../../supabase/functions/_shared/release-ship-github.ts'
import { findShippingRelease, listsMushiReport, mushiReportIds, prReference } from '../../supabase/functions/_shared/release-ship.ts'

const REPO = 'acme/shop'
const REPORT = '4a1fc6d8-0000-4000-8000-000000000001'
const OTHER = '17fad45c-0000-4000-8000-000000000002'
const NOW = new Date('2026-12-02T12:00:00Z')
const ATTEMPT = {
  id: 'fa-1290',
  project_id: 'proj-1',
  report_id: REPORT,
  agent: 'claude_code',
  branch: 'mushi/fix-4a1fc6d8',
  commit_sha: 'c'.repeat(40),
  pr_url: `https://github.com/${REPO}/pull/1290`,
  pr_number: 1290,
  merged_at: null,
  created_at: '2026-12-01T09:00:00Z',
}
const BATCH_BODY = `Folds the reviewed fixes.\n\n- Mushi report: ${REPORT}\n- Mushi report: ${OTHER}\n`

const pull = (n: number, over: Record<string, unknown> = {}) => ({
  number: n,
  state: 'open',
  merged_at: null,
  created_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-02T10:00:00Z',
  title: `PR ${n}`,
  body: null,
  html_url: `https://github.com/${REPO}/pull/${n}`,
  head: { ref: `b-${n}`, sha: String(n).padStart(40, '0') },
  base: { ref: 'master' },
  ...over,
})

function github(open: unknown[], merged: unknown[] = []) {
  const calls: string[] = []
  const fetchImpl = async (url: string) => {
    const u = new URL(url)
    calls.push(`${u.pathname}${u.search}`)
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'x-ratelimit-remaining': '4000' } })
    if (u.pathname === `/repos/${REPO}`) return json({ default_branch: 'master' })
    if (u.pathname === `/repos/${REPO}/pulls`) return json(u.searchParams.get('state') === 'open' ? open : merged)
    return json({}, 404)
  }
  return { gh: new ShipGithub(fetchImpl as never, 'ghs_token', 20), calls }
}

describe('a `Mushi report: <uuid>` line lists the report', () => {
  it('matches the line as a bullet, in a code span or as a report URL, and nothing looser', () => {
    expect(listsMushiReport(BATCH_BODY, REPORT)).toBe(true)
    expect(listsMushiReport(`\`Mushi report: ${REPORT}\``, REPORT)).toBe(true)
    expect(listsMushiReport(`Mushi report: https://mushi.example/reports/${REPORT}`, REPORT)).toBe(true)
    expect(listsMushiReport(`See Mushi report: ${REPORT} for context`, REPORT)).toBe(false)
    expect(listsMushiReport(`Mushi report: ${OTHER}`, REPORT)).toBe(false)
    expect(listsMushiReport(BATCH_BODY, 'not-a-uuid')).toBe(false)
  })

  it('a merged batch body that lists the report lists the fix PR, unless it says it replaced it', () => {
    expect(prReference('release: batch', BATCH_BODY, 1290, REPORT)).toBe('listed')
    expect(prReference('release: batch', BATCH_BODY, 1290)).toBeNull()
    expect(prReference('release: batch', `${BATCH_BODY}\nSupersedes #1290.`, 1290, REPORT)).toBe('replaced')
  })

  it('so the batch ships a cherry-picked fix on listed content (60%), not only on 90% content', () => {
    const fixLines = { 'src/a.ts': ['const a = 1', 'const b = 2', 'const c = 3', 'const d = 4', 'const e = 5'] }
    const release = {
      number: 1300,
      title: 'release: batch',
      body: BATCH_BODY,
      url: `https://github.com/${REPO}/pull/1300`,
      mergedAt: '2026-12-02T11:00:00Z',
      baseRef: 'master',
      addedLines: { 'src/a.ts': ['const a = 1', 'const b = 2', 'const c = 3', 'const x = 9'] },
    }
    const fix = { number: 1290, headSha: null, createdAt: '2026-12-01T09:00:00Z', addedLines: fixLines }
    expect(findShippingRelease(fix, [release])).toBeNull()
    expect(findShippingRelease({ ...fix, reportId: REPORT }, [release])).toMatchObject({ evidence: 'listed_content', release: { number: 1300 } })
  })
})

describe('findFoldingPr', () => {
  it('finds the open batch PR whose body lists the report', async () => {
    const { gh } = github([pull(1290, { body: `Mushi report: ${REPORT}` }), pull(1299, { body: 'unrelated' }), pull(1300, { body: BATCH_BODY })])
    expect(await findFoldingPr(gh, ATTEMPT, NOW)).toEqual({ number: 1300, url: `https://github.com/${REPO}/pull/1300` })
  })

  it('never counts the fix PR itself, and answers null when nothing lists the report', async () => {
    const { gh } = github([pull(1290, { body: `Mushi report: ${REPORT}` }), pull(1299, { body: `Mushi report: ${OTHER}` })], [])
    expect(await findFoldingPr(gh, ATTEMPT, NOW)).toBeNull()
  })

  it('finds a batch that already merged after the fix PR opened, not one from before', async () => {
    const merged = [
      pull(1250, { state: 'closed', merged_at: '2026-11-30T10:00:00Z', body: BATCH_BODY }),
      pull(1301, { state: 'closed', merged_at: '2026-12-02T11:00:00Z', body: BATCH_BODY }),
    ]
    const { gh } = github([], merged)
    expect(await findFoldingPr(gh, ATTEMPT, NOW)).toEqual({ number: 1301, url: `https://github.com/${REPO}/pull/1301` })
  })
})

describe('closing a folded fix PR', () => {
  beforeEach(() => mocks.dispatchPluginEventDetached.mockClear())

  function scripted(opts: { otherOpen?: number; noteFails?: boolean } = {}) {
    return createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: ATTEMPT.id } }
      if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: opts.otherOpen ?? 0 } as never
      if (q.table === 'reports' && q.op === 'select') {
        return { data: { id: REPORT, status: 'fixing', category: 'functional', severity: 'medium', fix_pr_url: ATTEMPT.pr_url, custom_metadata: { keep: 1 } } }
      }
      if (q.table === 'reports' && q.op === 'update') return opts.noteFails ? { data: null, error: { message: 'write refused' } } : { data: { id: REPORT } }
      return { data: null }
    })
  }

  it('keeps the report in Fixing behind the batch PR, notes it, and says so on the timeline', async () => {
    const { db, queries } = scripted()
    const fold = { number: 1300, url: `https://github.com/${REPO}/pull/1300` }
    const res = await finalizeFixClosedUnmerged(db, ATTEMPT, { prNumber: 1290, closedAt: '2026-12-02T11:30:00Z', source: 'webhook', findFold: async () => fold })
    expect(res).toMatchObject({ justClosed: true, reportStatus: 'fixing', foldedInto: fold })

    const updates = findQueries(queries, 'reports', 'update')
    expect(updates).toHaveLength(1)
    expect(updates[0].payload).not.toHaveProperty('status')
    expect(updates[0].payload).toMatchObject({ custom_metadata: { keep: 1, folded_into: { pr_number: 1300, pr_url: fold.url, from_pr_number: 1290 } } })
    expect(eqValue(updates[0], 'status')).toBe('fixing')

    const labels = findQueries(queries, 'fix_events', 'insert').map((q) => (q.payload as { label: string }).label)
    expect(labels).toEqual(['PR closed without merge', 'Folded into #1300'])
    expect(mocks.dispatchPluginEventDetached).not.toHaveBeenCalled()
  })

  it('a note that cannot be saved is reported, and the report does not leave Fixing for it', async () => {
    const { db, queries } = scripted({ noteFails: true })
    const fold = { number: 1300, url: `https://github.com/${REPO}/pull/1300` }
    const res = await finalizeFixClosedUnmerged(db, ATTEMPT, { prNumber: 1290, source: 'webhook', findFold: async () => fold })
    expect(res).toMatchObject({ reportStatus: 'fixing', foldedInto: fold, unsaved: { message: 'write refused' } })
    expect(findQueries(queries, 'reports', 'update').filter((q) => 'status' in (q.payload as object))).toEqual([])
  })

  it('with no folding PR the report goes back to triage as before', async () => {
    const { db, queries } = scripted()
    const res = await finalizeFixClosedUnmerged(db, ATTEMPT, { prNumber: 1290, source: 'webhook', findFold: async () => null })
    expect(res.reportStatus).toBe('classified')
    expect(findQueries(queries, 'reports', 'update')[0].payload).toMatchObject({ status: 'classified' })
  })

  // The console's Close PR (fix-close.ts) never asked about a fold, so a PR closed as
  // "Folded into #N" was recorded as rejected until the late-fold webhook repaired it.
  it('a console close with a fold records the decision as folded, not rejected (ADR 0124)', async () => {
    const decisions = async (findFold?: () => Promise<{ number: number; url: string } | null>) => {
      const { db, queries } = scripted()
      const res = await closeFixPullRequest(
        db as never,
        { fix: { ...ATTEMPT, report_id: REPORT }, prNumber: 1290, reason: 'Folded into the batch', author: 'A team member', now: NOW, source: 'console', ...(findFold ? { findFold } : {}) },
        async () => true,
      )
      const rpc = findQueries(queries, 'record_fix_decision', 'rpc').map((q) => (q.payload as { p_decision: string }).p_decision)
      return { res, rpc }
    }
    const folded = await decisions(async () => ({ number: 1300, url: `https://github.com/${REPO}/pull/1300` }))
    expect(folded.rpc).toEqual(['folded'])
    expect(folded.res.message).toContain('Folded into #1300')
    const plain = await decisions()
    expect(plain.rpc).toEqual(['rejected'])
  })

  // The person who chose "Folded into #N" decided it; fold_agent is only for a fold nobody chose.
  it('a console fold is the console user\'s decision; the webhook\'s late fold stays fold_agent', async () => {
    const fold = { number: 1300, url: `https://github.com/${REPO}/pull/1300` }
    const kindOf = (queries: Parameters<typeof findQueries>[0]) =>
      findQueries(queries, 'record_fix_decision', 'rpc').map((q) => {
        const p = q.payload as { p_decision: string; p_kind: string; p_evidence: string; p_user: string | null; p_source: string }
        return { decision: p.p_decision, kind: p.p_kind, evidence: p.p_evidence, user: p.p_user, source: p.p_source }
      })
    const consoleClose = scripted()
    await closeFixPullRequest(
      consoleClose.db as never,
      { fix: { ...ATTEMPT, report_id: REPORT }, prNumber: 1290, reason: 'Folded into the batch', author: 'A team member', now: NOW, source: 'console', decider: deciderFromConsoleSignals('user-7', { declared: false, reported: null, userAgent: null }, 'proof-1'), findFold: async () => fold },
      async () => true,
    )
    expect(kindOf(consoleClose.queries)).toEqual([{ decision: 'folded', kind: 'person', evidence: 'person_verified', user: 'user-7', source: 'console' }])

    // R4-2: the same close without the person's proof is recorded, unverified, never a person's.
    const unproved = scripted()
    await closeFixPullRequest(
      unproved.db as never,
      { fix: { ...ATTEMPT, report_id: REPORT }, prNumber: 1290, reason: 'Folded into the batch', author: 'A team member', now: NOW, source: 'console', decider: deciderFromConsole('user-7', false), findFold: async () => fold },
      async () => true,
    )
    expect(kindOf(unproved.queries)).toEqual([{ decision: 'folded', kind: 'external', evidence: 'console_unverified', user: 'user-7', source: 'console' }])

    const webhook = scripted()
    await finalizeFixClosedUnmerged(webhook.db, ATTEMPT, { prNumber: 1290, source: 'webhook', findFold: async () => fold })
    expect(kindOf(webhook.queries)).toEqual([{ decision: 'folded', kind: 'fold_agent', evidence: 'fold_listing', user: null, source: 'webhook' }])
  })

  it('asks GitHub only when the report would leave Fixing', async () => {
    const { db } = scripted({ otherOpen: 1 })
    const findFold = vi.fn(async () => null)
    await finalizeFixClosedUnmerged(db, ATTEMPT, { prNumber: 1290, source: 'ci_sync', findFold })
    expect(findFold).not.toHaveBeenCalled()
  })
})

describe('the fixing sweep holds a folded report', () => {
  const closedAttempt = { id: ATTEMPT.id, report_id: REPORT, status: 'completed', pr_url: ATTEMPT.pr_url, pr_state: 'closed', merged_at: null, created_at: ATTEMPT.created_at, completed_at: '2026-12-01T10:00:00Z' }
  const report = (at: string) => ({
    status: 'fixing',
    updated_at: '2026-12-02T11:00:00Z',
    processing_error: null,
    custom_metadata: { folded_into: { pr_number: 1300, pr_url: `https://github.com/${REPO}/pull/1300`, from_pr_number: 1290, at } },
  })

  it('keeps it while the fold is younger than FOLD_HOLD_MS, then reverts it', () => {
    expect(decideFixingReport({ report: report('2026-12-01T12:00:00Z'), attempts: [closedAttempt], now: NOW })).toEqual({ action: 'keep', reason: 'folded' })
    const stale = new Date(Date.parse('2026-12-01T12:00:00Z') - FOLD_HOLD_MS).toISOString()
    expect(decideFixingReport({ report: report(stale), attempts: [closedAttempt], now: NOW }).action).toBe('revert')
  })

  it('reads custom_metadata, and leaves the folded report alone', async () => {
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'reports' && q.op === 'select') return { data: [{ id: REPORT, project_id: 'proj-1', category: 'functional', severity: 'medium', stage1_classification: null, fix_pr_url: null, ...report('2026-12-02T11:30:00Z') }] }
      if (q.table === 'fix_attempts' && q.op === 'select') return { data: [{ ...closedAttempt, project_id: 'proj-1', agent: 'claude_code', branch: null, commit_sha: null, pr_number: 1290 }] }
      return { data: null }
    })
    const summary = await reconcileStuckFixingReports(db, NOW)
    expect(findQueries(queries, 'reports', 'select')[0].columns).toContain('custom_metadata')
    expect(summary).toEqual({ scanned: 1, finalized: 0, reverted: 0, flagged: 0 })
    expect(findQueries(queries, 'reports', 'update')).toHaveLength(0)
  })
})

describe('a batch PR opened after its fix PRs closed', () => {
  beforeEach(() => mocks.dispatchPluginEventDetached.mockClear())
  const BATCH = { number: 1300, url: `https://github.com/${REPO}/pull/1300` }
  const closed = { ...ATTEMPT, status: 'completed', pr_state: 'closed', updated_at: '2026-12-02T10:00:00Z' }

  function scripted(attempts: unknown[], report: Record<string, unknown> | null = {}) {
    return createFakeDb((q) => {
      if (q.table === 'reports' && q.op === 'select') {
        return { data: report ? [{ id: REPORT, project_id: 'proj-1', status: 'triaged', fix_pr_url: null, custom_metadata: { keep: 1, fix_rejected: { count: 1, pr_url: ATTEMPT.pr_url, at: 'x' } }, ...report }] : [] }
      }
      if (q.table === 'fix_attempts' && q.op === 'select') return { data: attempts }
      if (q.table === 'reports' && q.op === 'update') return { data: { id: REPORT } }
      return { data: null }
    })
  }
  const hold = (db: unknown, over: Record<string, unknown> = {}) =>
    holdReportsFoldedLate(db as never, { repo: REPO, batch: BATCH, reportIds: [REPORT], projectIds: ['proj-1'], now: NOW, ...over })

  it('reads every listed report once', () => {
    expect(mushiReportIds(`${BATCH_BODY}- Mushi report: ${REPORT.toUpperCase()}\nMushi report: nope`)).toEqual([REPORT, OTHER])
    expect(mushiReportIds(null)).toEqual([])
  })

  it('puts the report back in Fixing behind the batch, and no longer counts the closed PR as a rejected fix', async () => {
    const { db, queries } = scripted([closed])
    expect(await hold(db)).toEqual([REPORT])
    const [update] = findQueries(queries, 'reports', 'update')
    expect(update.payload).toMatchObject({
      status: 'fixing',
      fix_pr_url: ATTEMPT.pr_url,
      custom_metadata: { keep: 1, folded_into: { pr_number: 1300, pr_url: BATCH.url, from_pr_number: 1290 } },
    })
    expect((update.payload as { custom_metadata: object }).custom_metadata).not.toHaveProperty('fix_rejected')
    // A person who moved it meanwhile wins.
    expect(eqValue(update, 'status')).toBe('triaged')
    expect(findQueries(queries, 'fix_events', 'insert').map((q) => (q.payload as { label: string }).label)).toEqual(['Folded into #1300'])
    expect(mocks.dispatchPluginEventDetached).toHaveBeenCalledTimes(1)
    // Only in this repository's projects, and only a report a close put back.
    const [read] = findQueries(queries, 'reports', 'select')
    expect(JSON.stringify(read)).toContain('proj-1')
    expect(JSON.stringify(read)).toContain('classified')
  })

  it('leaves a report alone when its fix is live, merged, in another repository, or closed long ago', async () => {
    const cases: Array<[string, unknown[]]> = [
      ['a newer run is going', [{ ...closed, id: 'fa-2', status: 'running', pr_url: null, pr_state: null }, closed]],
      ['another PR is open', [{ ...closed, id: 'fa-2', pr_state: 'open', pr_url: `https://github.com/${REPO}/pull/1299` }, closed]],
      ['it merged', [{ ...closed, merged_at: '2026-12-02T10:00:00Z', pr_state: 'merged' }]],
      ['another repository', [{ ...closed, pr_url: 'https://github.com/acme/other/pull/1290' }]],
      ['closed before the hold window', [{ ...closed, updated_at: new Date(NOW.getTime() - FOLD_HOLD_MS - 1000).toISOString() }]],
      ['no fix PR at all', []],
    ]
    for (const [why, attempts] of cases) {
      const { db, queries } = scripted(attempts)
      expect(await hold(db), why).toEqual([])
      expect(findQueries(queries, 'reports', 'update'), why).toHaveLength(0)
    }
  })

  it('the webhook asks for opened and edited PRs, from a branch of the same repository only', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/webhooks-github-indexer/index.ts'), 'utf8')
    expect(src).toMatch(/isOpening \|\| payload\.action === 'edited'\) runInBackground\(holdFoldedFromOpenPr/)
    expect(src).toMatch(/pr\.head\?\.repo\?\.full_name\?\.toLowerCase\(\) !== repo\) return/)
    expect(src).toMatch(/supportedActions = new Set\(\[[\s\S]{0,300}'edited'/)
  })
})

describe('the PR-close paths ask for the folding PR', () => {
  const FUNCTIONS = resolve(__dirname, '../../supabase/functions')
  const read = (rel: string) => readFileSync(resolve(FUNCTIONS, rel), 'utf8')

  it('the pull_request.closed webhook and the ci-sync poll pass findFold', () => {
    for (const rel of ['webhooks-github-indexer/index.ts', '_shared/ci-attempt-sync.ts']) {
      const src = read(rel)
      expect(src, rel).toMatch(/finalizeFixClosedUnmerged\(db, attempt, \{[\s\S]{0,400}findFold: [\s\S]{0,300}findFoldingPr\(/)
    }
  })
})
