/**
 * FILE: fix-verifier.test.ts
 * PURPOSE: The fix-verifier worker (ADR 0035, Plan 024) against an in-memory
 *          DB, with GitHub, the second judge and the merge injected:
 *            - which fixes are due (a review of the head, no row yet or a
 *              stale open one; final rows and moved heads are skipped);
 *            - the gates are stored per head under a run_id claim, and a
 *              row another live run holds is left alone;
 *            - the second review runs only after the other five gates pass,
 *              only on the project's own key (never the platform key), and
 *              not late in a run;
 *            - automatic merge: only when on, under the daily cap, through
 *              gated-merge as a service caller pinned to the verified head;
 *            - the regression watch: signals, regressed_at, and a revert PR
 *              only when no later commit touched the fix's files;
 *            - CI on the merge counts against the fix only when the check
 *              passed before the merge and still fails later; a security fix
 *              is never reverted on its own (both: needs_person).
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'
import { deployRunsFromJobs } from '../../supabase/functions/_shared/fix-live.ts'

const mocks = vi.hoisted(() => ({
  resolveLlmKey: vi.fn(),
  withPlatformRoute: vi.fn(),
  runStatusTransitionSideEffects: vi.fn(),
}))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ withSentry: (_n: string, h: unknown) => h, reportError: () => undefined }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/byok.ts', () => ({ resolveLlmKey: (...a: unknown[]) => mocks.resolveLlmKey(...a) }))
// The platform keys reach the second review only through its KENSAURUS AI route.
vi.mock('../../supabase/functions/_shared/llm-failover.ts', () => ({
  withPlatformRoute: (...a: unknown[]) => mocks.withPlatformRoute(...a),
}))
vi.mock('../../supabase/functions/_shared/llm-usage.ts', () => ({
  recordLlmUsage: async () => ({ error: null }),
  extractLlmUsage: (r: { usage?: { promptTokens?: number; completionTokens?: number } }) => ({
    inputTokens: r?.usage?.promptTokens ?? null,
    outputTokens: r?.usage?.completionTokens ?? null,
  }),
  servedModel: (r: { response?: { modelId?: string } }, fallback: string) => r?.response?.modelId ?? fallback,
}))
vi.mock('../../supabase/functions/_shared/telemetry.ts', () => ({
  startCronRun: async () => ({ finish: async () => undefined, fail: async () => undefined }),
}))
vi.mock('../../supabase/functions/_shared/github.ts', () => ({
  fetchPullRequestDetails: async () => {
    throw new Error('inject fetchPr')
  },
  fetchPullRequestFiles: async () => {
    throw new Error('inject fetchFiles')
  },
  installationIdForAttempt: async () => null,
  resolveProjectGithubToken: async () => null,
  markPullRequestReady: async () => ({ ok: true, alreadyReady: true }),
}))
vi.mock('../../supabase/functions/_shared/github-pr-checks.ts', () => ({
  requiredChecks: async () => {
    throw new Error('inject requiredChecks')
  },
}))
vi.mock('../../supabase/functions/_shared/agent-adapters.ts', () => ({
  DISPATCHABLE_CLOUD_AGENTS: new Set(['cursor_cloud', 'github_cloud_agent']),
  FIX_WORKER_AGENTS: new Set(['claude_code', 'rest_fix_worker', 'llm']),
}))
vi.mock('../../supabase/functions/_shared/fix-merge.ts', () => ({
  finalizeFixMerge: async () => {
    throw new Error('inject finalize')
  },
}))
vi.mock('../../supabase/functions/_shared/report-transition.ts', () => ({
  runStatusTransitionSideEffects: (...a: unknown[]) => mocks.runStatusTransitionSideEffects(...a),
}))
vi.mock('../../supabase/functions/_shared/gated-merge.ts', () => ({
  gatedMergePullRequest: async () => {
    throw new Error('inject merge')
  },
}))

type Worker = typeof import('../../supabase/functions/fix-verifier/index.ts')
let worker: Worker
beforeAll(async () => {
  // The worker serves only under Deno; a stub serve keeps the import inert.
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined }, serve: () => undefined }
  worker = await import('../../supabase/functions/fix-verifier/index.ts')
})

const P = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const FIX = '11111111-2222-4333-8444-555555555555'
const REPORT = '0f7f2b1a-1111-4222-8333-444455556666'
const HEAD = 'a'.repeat(40)
const NOW = new Date('2026-10-21T12:00:00Z')
const PR_URL = 'https://github.com/acme/app/pull/194'

function attempt(over: Row = {}): Row {
  return {
    id: FIX,
    project_id: P,
    report_id: REPORT,
    agent: 'cursor_cloud',
    status: 'completed',
    pr_url: PR_URL,
    pr_number: 194,
    pr_state: 'open',
    merged_at: null,
    commit_sha: HEAD,
    branch: 'cursor/fix-cart',
    repo_id: null,
    ci_infra: null,
    summary: 'Cart total is NaN',
    created_at: '2026-10-21T10:00:00Z',
    regressed_at: null,
    ...over,
  }
}

function review(over: Row = {}): Row {
  return { id: 'rev-1', fix_attempt_id: FIX, status: 'completed', verdict: 'merge', head_sha: HEAD, reviewed_at: '2026-10-21T11:00:00Z', skip_reason: null, error: null, ...over }
}

const verifyCheck = {
  id: 7,
  name: 'Mushi verify',
  status: 'completed',
  conclusion: 'success',
  started_at: '2026-10-21T11:30:00Z',
  output: {
    text: JSON.stringify({ schema: 1, head_sha: HEAD, base_sha: 'b'.repeat(40), tests: ['src/cart.test.ts'], head: 'pass', base: 'fail', verdict: 'fail_to_pass', command: 'pnpm vitest run {files}', runner: 'alienware-glot-1', duration_s: 30, log_tail: '' }),
  },
}
const greenCi = { name: 'build', status: 'completed', conclusion: 'success', started_at: '2026-10-21T11:20:00Z', completed_at: '2026-10-21T11:25:00Z' }
const FILES = [
  { filename: 'src/cart.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@\n-return a\n+return a ?? 0', previousFilename: null },
  { filename: 'src/cart.test.ts', status: 'added', additions: 1, deletions: 0, patch: '@@\n+  expect(total(null)).toBe(0)', previousFilename: null },
]

const JUDGE_MERGE = {
  object: { findings: [], removes_behavior: [], scope_creep: false, needs_human_decision: null, fixes_report: true, risk: 'low', summary: 'Looks right.', verdict: 'merge' },
  usage: { promptTokens: 1000, completionTokens: 200 },
  response: { modelId: 'gpt-5.4' },
}

let db: FakeDb
function seed(tables: Record<string, Row[]> = {}) {
  db = makeFakeDb(
    {
      fix_attempts: [attempt()],
      fix_reviews: [review()],
      fix_merge_gates: [],
      fix_regressions: [],
      fix_events: [],
      project_settings: [{ project_id: P, verified_auto_merge: true }],
      reports: [{ id: REPORT, project_id: P, status: 'fixing', summary: 'Cart total is NaN', description: 'x' }],
      ...tables,
    },
    {
      autoId: true,
      uniques: { fix_merge_gates: ['fix_attempt_id', 'head_sha'], fix_regressions: ['fix_attempt_id', 'signal'], fix_events: ['dedupe_key'] },
    },
  )
}

function deps(over: Record<string, unknown> = {}) {
  const calls = {
    judge: vi.fn(async () => JUDGE_MERGE),
    merge: vi.fn(async () => ({ ok: true, result: { merged: true, alreadyMerged: false, sha: 'mergesha' }, gate: {}, audit: {} })),
    finalize: vi.fn(async () => ({ justMerged: true, reportStatus: 'fixed' })),
    openRevert: vi.fn(async () => ({ url: 'https://github.com/acme/app/pull/200', number: 200, branch: 'mushi/revert-mergesh' })),
    compare: vi.fn(async () => ({ status: 'ahead', totalCommits: 1, commitsListed: 1, files: [{ filename: 'README.md' }], commitShas: ['latersha'] })),
  }
  const d = {
    now: () => NOW,
    elapsedMs: () => 0,
    newRunId: () => 'run-1',
    resolveGithubToken: async () => 'gh-token',
    fetchPr: async () => ({ number: 194, draft: false, state: 'open', merged: false, headSha: HEAD, htmlUrl: PR_URL, headRef: 'cursor/fix-cart', baseRef: 'main', title: 'Fix cart', body: 'b', mergeable: true, mergeableState: 'clean', baseRepoId: 1, baseRepoFullName: 'acme/app' }),
    fetchFiles: async () => ({ files: FILES, complete: true }),
    listChecks: async () => [greenCi, verifyCheck],
    workflowInstalled: async () => true,
    resolveJudgeKey: async () => ({ key: { key: 'sk-test', source: 'byok', hint: 'test' }, provider: 'openai', model: 'gpt-5.4' }),
    callJudge: calls.judge,
    merge: calls.merge,
    finalize: calls.finalize,
    compare: calls.compare,
    defaultBranch: async () => 'main',
    commitsBefore: async () => ['parentsha'],
    requiredChecks: async () => [],
    openRevert: calls.openRevert,
    ...over,
  }
  return { d: d as never, calls }
}

beforeEach(() => {
  mocks.resolveLlmKey.mockReset()
  seed()
})

const gatesOf = (row: Row) => (row.gates as Array<{ id: string; status: string }>).map((g) => `${g.id}:${g.status}`)

describe('a fix whose every gate passes', () => {
  it('is verified and merged on proof through gated-merge as a service caller, pinned to the head', async () => {
    const { d, calls } = deps()
    const summary = await worker.runFixVerifier(db as never, {}, d)
    expect(summary).toMatchObject({ checked: 1, passed: 1, merged: 1, judged: 1 })
    const row = db.table('fix_merge_gates')[0]
    expect(gatesOf(row)).toEqual(['review:pass', 'ci:pass', 'fail_to_pass:pass', 'protected:pass', 'budget:pass', 'second_review:pass'])
    expect(row).toMatchObject({ head_sha: HEAD, passed: true, auto_merge_state: 'merged', merge_sha: 'mergesha', run_id: null, repo: 'acme/app', pr_number: 194 })
    expect(row.merged_at).toBe(NOW.toISOString())
    expect(row.second_judge).toMatchObject({ provider: 'openai', model: 'gpt-5.4', verdict: 'merge', input_tokens: 1000 })

    expect(calls.merge).toHaveBeenCalledTimes(1)
    expect(calls.merge.mock.calls[0][1]).toMatchObject({
      caller: 'service',
      reason: 'verified_auto_merge',
      expectedHeadSha: HEAD,
      override: false,
      fixAttemptId: FIX,
      merge: { mergeMethod: 'squash' },
    })
    expect(calls.finalize.mock.calls[0][2]).toMatchObject({ source: 'verified_auto_merge', prNumber: 194 })
    expect(db.table('fix_events').map((e) => e.kind)).toEqual(['verified', 'auto_merged'])
    // ADR 0090: the merge's audit row is written before the merge.
    expect(db.table('audit_logs')).toEqual([
      expect.objectContaining({ action: 'fix.merge', project_id: P, actor_type: 'system', resource_id: FIX, metadata: expect.objectContaining({ stage: 'requested', source: 'verified_auto_merge', pr_number: 194, head_sha: HEAD }) }),
    ])
  })

  it('does not merge when its audit row cannot be written (ADR 0090)', async () => {
    db = makeFakeDb(
      { fix_attempts: [attempt()], fix_reviews: [review()], fix_merge_gates: [], fix_regressions: [], fix_events: [], project_settings: [{ project_id: P, verified_auto_merge: true }], reports: [{ id: REPORT, project_id: P, status: 'fixing', summary: 'Cart total is NaN', description: 'x' }] },
      {
        autoId: true,
        uniques: { fix_merge_gates: ['fix_attempt_id', 'head_sha'], fix_regressions: ['fix_attempt_id', 'signal'], fix_events: ['dedupe_key'] },
        failWrite: (table, op) => (table === 'audit_logs' && op === 'insert' ? 'connection reset' : null),
      },
    )
    const { d, calls } = deps()
    await worker.runFixVerifier(db as never, {}, d)
    expect(calls.merge).not.toHaveBeenCalled()
    expect(db.table('fix_merge_gates')[0]).toMatchObject({ auto_merge_state: 'failed', auto_merge_detail: 'Not merged: the audit log could not record this merge.' })
  })

  it('is left for a person when automatic merge is off (the default)', async () => {
    seed({ project_settings: [] })
    const { d, calls } = deps()
    await worker.runFixVerifier(db as never, {}, d)
    expect(calls.merge).not.toHaveBeenCalled()
    expect(db.table('fix_merge_gates')[0]).toMatchObject({ passed: true, auto_merge_state: 'skipped' })
  })

  it('stops at the daily cap', async () => {
    seed({
      project_settings: [{ project_id: P, verified_auto_merge: true, verified_auto_merge_daily_limit: 1 }],
      fix_merge_gates: [{ id: 'old', fix_attempt_id: 'other', project_id: P, head_sha: 'c'.repeat(40), gates: [], passed: true, auto_merge_state: 'merged', merged_at: '2026-10-21T01:00:00.000Z', merge_sha: 'x' }],
    })
    const { d, calls } = deps()
    await worker.runFixVerifier(db as never, {}, d)
    expect(calls.merge).not.toHaveBeenCalled()
    const row = db.table('fix_merge_gates').find((r) => r.fix_attempt_id === FIX)!
    expect(row).toMatchObject({ auto_merge_state: 'skipped' })
    expect(String(row.auto_merge_detail)).toMatch(/limit of 1 automatic merge/)
  })

  it('records a refused merge as failed', async () => {
    const { d } = deps({ merge: async () => ({ ok: false, status: 409, code: 'REVIEW_HOLD', message: 'The AI review of this pull request says hold.', review: null }) })
    await worker.runFixVerifier(db as never, {}, d)
    expect(db.table('fix_merge_gates')[0]).toMatchObject({ auto_merge_state: 'failed', auto_merge_detail: 'The AI review of this pull request says hold.' })
  })
})

describe('the second review', () => {
  it('does not run while another gate is open', async () => {
    const { d, calls } = deps({ listChecks: async () => [greenCi], workflowInstalled: async () => false })
    await worker.runFixVerifier(db as never, {}, d)
    expect(calls.judge).not.toHaveBeenCalled()
    expect(gatesOf(db.table('fix_merge_gates')[0])).toEqual(['review:pass', 'ci:pass', 'fail_to_pass:not_set_up', 'protected:pass', 'budget:pass', 'second_review:pending'])
  })

  it("without a key of the project's own, runs on the fix-verifier-judge route (OpenAI family only), never a raw platform key", async () => {
    mocks.resolveLlmKey.mockResolvedValue({ key: 'platform', source: 'env', hint: 'tfrm' })
    mocks.withPlatformRoute.mockImplementation(async (_db: unknown, _p: unknown, route: unknown, fns: { anthropic?: unknown; openai: (k: unknown) => Promise<unknown> }) => {
      expect(route).toEqual({ feature: 'fix-verifier-judge', tier: 'standard' })
      expect(fns.anthropic).toBeUndefined()
      return { result: await fns.openai({ key: 'route-key', source: 'env', hint: 'rkey', provider: 'openrouter', model: 'openai/gpt-6.1-terra' }) }
    })
    const { d, calls } = deps({ resolveJudgeKey: undefined })
    await worker.runFixVerifier(db as never, {}, d)
    expect(calls.judge).toHaveBeenCalledWith(expect.objectContaining({ model: 'openai/gpt-6.1-terra', key: expect.objectContaining({ key: 'route-key' }) }))
    expect(db.table('fix_merge_gates')[0].second_judge).toMatchObject({ provider: 'openrouter' })
    // auto: the OpenAI pool, OpenRouter keys included, through the resolver first.
    expect(mocks.resolveLlmKey).toHaveBeenCalledWith(expect.anything(), P, 'openai', expect.objectContaining({ openAiOnly: false }))
  })

  it('is unavailable when neither the project nor the route has a key', async () => {
    mocks.resolveLlmKey.mockResolvedValue(null)
    mocks.withPlatformRoute.mockRejectedValue(Object.assign(new Error('no keys'), { name: 'LlmFailoverError', code: 'NO_KEYS_CONFIGURED' }))
    const { d, calls } = deps({ resolveJudgeKey: undefined })
    await worker.runFixVerifier(db as never, {}, d)
    expect(calls.judge).not.toHaveBeenCalled()
    expect(calls.merge).not.toHaveBeenCalled()
    const row = db.table('fix_merge_gates')[0]
    expect(gatesOf(row).at(-1)).toBe('second_review:unavailable')
    expect(row.passed).toBe(false)
  })

  it('uses the project\'s OpenRouter key with the vendor-prefixed default model', async () => {
    mocks.resolveLlmKey.mockResolvedValue({ key: 'sk-or', source: 'byok', hint: 'x-or', provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' })
    const { d, calls } = deps({ resolveJudgeKey: undefined })
    await worker.runFixVerifier(db as never, {}, d)
    expect(calls.judge).toHaveBeenCalledWith(expect.objectContaining({ model: 'openai/gpt-6.2-sol' }))
    expect(db.table('fix_merge_gates')[0].second_judge).toMatchObject({ provider: 'openrouter' })
  })

  it('is unavailable when turned off, without resolving a key', async () => {
    seed({ project_settings: [{ project_id: P, verified_auto_merge: true, verify_second_judge: 'off' }] })
    const resolveJudgeKey = vi.fn()
    const { d, calls } = deps({ resolveJudgeKey })
    await worker.runFixVerifier(db as never, {}, d)
    expect(resolveJudgeKey).not.toHaveBeenCalled()
    expect(calls.judge).not.toHaveBeenCalled()
    expect(gatesOf(db.table('fix_merge_gates')[0]).at(-1)).toBe('second_review:unavailable')
  })

  it('a "hold" from the second family vetoes the merge', async () => {
    const { d, calls } = deps({ callJudge: async () => ({ ...JUDGE_MERGE, object: { ...JUDGE_MERGE.object, verdict: 'hold', fixes_report: false } }) })
    await worker.runFixVerifier(db as never, {}, d)
    expect(calls.merge).not.toHaveBeenCalled()
    expect(gatesOf(db.table('fix_merge_gates')[0]).at(-1)).toBe('second_review:fail')
  })

  it('does not start late in a run', async () => {
    const { d, calls } = deps({ elapsedMs: () => 45_000 })
    await worker.runFixVerifier(db as never, {}, d)
    expect(calls.judge).not.toHaveBeenCalled()
    expect(gatesOf(db.table('fix_merge_gates')[0]).at(-1)).toBe('second_review:pending')
  })

  it('keeps a failed call as a retry with a try count', async () => {
    const { d } = deps({ callJudge: async () => { throw new Error('timeout') } })
    await worker.runFixVerifier(db as never, {}, d)
    const row = db.table('fix_merge_gates')[0]
    expect(row.second_judge).toMatchObject({ verdict: null, error: 'timeout', tries: 1 })
    expect(gatesOf(row).at(-1)).toBe('second_review:pending')
  })
})

describe('which fixes are due', () => {
  it('skips a review about another commit than the PR head', async () => {
    seed({ fix_reviews: [review({ head_sha: 'f'.repeat(40) })] })
    const { d } = deps()
    expect((await worker.runFixVerifier(db as never, {}, d)).candidates).toBe(0)
  })

  it('skips a settled head, re-checks an open one after 10 minutes', async () => {
    const failed = [{ id: 'review', status: 'pass' }, { id: 'budget', status: 'fail' }]
    seed({ fix_merge_gates: [{ id: 'g', fix_attempt_id: FIX, project_id: P, head_sha: HEAD, gates: failed, passed: false, auto_merge_state: 'none', evaluated_at: '2026-10-21T10:00:00.000Z' }] })
    const { d } = deps()
    expect((await worker.runFixVerifier(db as never, {}, d)).candidates).toBe(0)

    const pending = [{ id: 'ci', status: 'pending' }]
    seed({ fix_merge_gates: [{ id: 'g', fix_attempt_id: FIX, project_id: P, head_sha: HEAD, gates: pending, passed: false, auto_merge_state: 'none', evaluated_at: '2026-10-21T11:55:00.000Z' }] })
    expect((await worker.runFixVerifier(db as never, {}, d)).candidates).toBe(0)
    seed({ fix_merge_gates: [{ id: 'g', fix_attempt_id: FIX, project_id: P, head_sha: HEAD, gates: pending, passed: false, auto_merge_state: 'none', evaluated_at: '2026-10-21T11:40:00.000Z', run_id: null }] })
    expect((await worker.runFixVerifier(db as never, {}, d)).checked).toBe(1)
  })

  it('a forced re-check runs a settled head again', async () => {
    seed({ fix_merge_gates: [{ id: 'g', fix_attempt_id: FIX, project_id: P, head_sha: HEAD, gates: [{ id: 'budget', status: 'fail' }], passed: false, auto_merge_state: 'none', evaluated_at: '2026-10-21T11:59:00.000Z' }] })
    const { d } = deps()
    expect((await worker.runFixVerifier(db as never, { fixAttemptId: FIX, force: true }, d)).checked).toBe(1)
  })

  it('leaves a row another live run holds', async () => {
    seed({ fix_merge_gates: [{ id: 'g', fix_attempt_id: FIX, project_id: P, head_sha: HEAD, gates: [], passed: false, auto_merge_state: 'none', evaluated_at: '2026-10-21T11:00:00.000Z', run_id: 'other-run', claimed_at: '2026-10-21T11:58:00.000Z' }] })
    const { d, calls } = deps()
    const summary = await worker.runFixVerifier(db as never, { fixAttemptId: FIX, force: true }, d)
    expect(summary.results[0]).toMatchObject({ outcome: 'not_claimed', reason: 'busy' })
    expect(calls.judge).not.toHaveBeenCalled()
    expect(db.table('fix_merge_gates')[0].run_id).toBe('other-run')
  })

  // ADR 0083: every agent kind's PR gets the proof gates, not only cloud agents'.
  // Before, a claude_code (LLM path) or mcp (mushi work) PR was skipped here.
  it('checks PRs from the LLM fix path and mushi work too, and ignores an unknown agent', async () => {
    for (const agent of ['claude_code', 'llm', 'mcp']) {
      seed({ fix_attempts: [attempt({ agent })] })
      const { d } = deps()
      expect((await worker.runFixVerifier(db as never, {}, d)).candidates, agent).toBe(1)
    }
    seed({ fix_attempts: [attempt({ agent: 'someone_else' })] })
    const { d } = deps()
    expect((await worker.runFixVerifier(db as never, {}, d)).candidates).toBe(0)
  })
})

describe('the regression watch', () => {
  const MERGED_AT = '2026-10-21T10:00:00.000Z'
  function merged(tables: Record<string, Row[]> = {}) {
    seed({
      fix_attempts: [attempt({ pr_state: 'merged', merged_at: MERGED_AT })],
      fix_merge_gates: [{ id: 'g', fix_attempt_id: FIX, project_id: P, head_sha: HEAD, gates: [], passed: true, auto_merge_state: 'merged', merged_at: MERGED_AT, merge_sha: 'mergesha' }],
      project_settings: [{ project_id: P, verified_auto_merge: true }],
      ...tables,
    })
  }
  const run = (name: string, conclusion: string) => ({ name, status: 'completed', conclusion, started_at: '2026-10-21T10:05:00Z' })
  /** "test" passed before the merge (parentsha), fails on it and still fails on the later commit: the fix's doing. */
  const redOnMerge = async (_t: string, _r: unknown, sha: string) =>
    sha === 'parentsha' ? [run('test', 'success')] : sha === 'mergesha' || sha === 'latersha' ? [run('test', 'failure')] : []

  it('CI failing on the merge commit marks the fix regressed and opens a revert PR when safe', async () => {
    merged()
    const { d, calls } = deps({ listChecks: redOnMerge })
    const summary = await worker.runFixVerifier(db as never, {}, d)
    expect(summary).toMatchObject({ watched: 1, regressions: 1, revertsOpened: 1 })
    expect(db.table('fix_regressions')).toEqual([
      expect.objectContaining({ signal: 'ci_failed_on_merge', merge_sha: 'mergesha', revert_state: 'pr_opened', revert_pr_url: 'https://github.com/acme/app/pull/200' }),
    ])
    expect(db.table('fix_attempts')[0].regressed_at).toBe(NOW.toISOString())
    expect(calls.compare).toHaveBeenCalledWith('gh-token', { owner: 'acme', repo: 'app' }, 'mergesha', 'main')
    expect(calls.openRevert.mock.calls[0][0]).toMatchObject({ mergeSha: 'mergesha', defaultBranch: 'main', paths: ['src/cart.ts', 'src/cart.test.ts'], signal: 'ci_failed_on_merge' })
    expect(db.table('fix_events').map((e) => e.kind)).toEqual(['regressed', 'revert_opened'])
  })

  it('a later commit touching the same file gives not_safe, and no revert PR', async () => {
    merged()
    const { d, calls } = deps({ listChecks: redOnMerge, compare: async () => ({ status: 'ahead', totalCommits: 1, commitsListed: 1, files: [{ filename: 'src/cart.ts' }], commitShas: ['latersha'] }) })
    await worker.runFixVerifier(db as never, {}, d)
    expect(calls.openRevert).not.toHaveBeenCalled()
    expect(db.table('fix_regressions')[0]).toMatchObject({ signal: 'ci_failed_on_merge', revert_state: 'not_safe' })
    // The reason sits beside the signal's own evidence, which stays.
    expect(db.table('fix_regressions')[0].evidence).toMatchObject({ revert: expect.stringMatching(/Later commits changed src\/cart\.ts/), worst: { name: 'test', kind: 'code_failure' } })
    expect(db.table('fix_attempts')[0].regressed_at).toBe(NOW.toISOString())
  })

  it('with auto_revert off only flags the fix', async () => {
    merged({ project_settings: [{ project_id: P, auto_revert: 'off' }] })
    const { d, calls } = deps({ listChecks: redOnMerge })
    await worker.runFixVerifier(db as never, {}, d)
    expect(calls.openRevert).not.toHaveBeenCalled()
    expect(db.table('fix_regressions')[0]).toMatchObject({ revert_state: 'off' })
  })

  it('a reopened report regresses the fix; a new report in a changed file only flags it', async () => {
    merged({
      reports: [
        { id: REPORT, project_id: P, status: 'reopened', reopened_at: '2026-10-21T11:00:00.000Z', created_at: '2026-10-20T00:00:00.000Z' },
        { id: 'r-new', project_id: P, status: 'new', created_at: '2026-10-21T11:30:00.000Z', custom_metadata: { sentryFrames: ['src/cart.ts'] }, console_logs: null },
      ],
    })
    const { d } = deps()
    await worker.runFixVerifier(db as never, {}, d)
    const bySignal = Object.fromEntries(db.table('fix_regressions').map((r) => [r.signal, r]))
    expect(bySignal.report_reopened).toMatchObject({ revert_state: 'pr_opened' })
    expect(bySignal.new_report_in_changed_file).toMatchObject({ revert_state: 'none' })
    expect(bySignal.new_report_in_changed_file.evidence).toMatchObject({ reports: [{ reportId: 'r-new', files: ['src/cart.ts'] }] })
  })

  it('a revert a person closed (or merged) is not opened again by a later signal', async () => {
    merged({
      fix_regressions: [{ id: 'old', fix_attempt_id: FIX, project_id: P, merge_sha: 'mergesha', signal: 'report_reopened', revert_state: 'pr_closed', revert_pr_url: 'https://github.com/acme/app/pull/150', created_at: '2026-10-21T10:30:00.000Z' }],
    })
    const { d, calls } = deps({ listChecks: redOnMerge })
    await worker.runFixVerifier(db as never, {}, d)
    expect(calls.openRevert).not.toHaveBeenCalled()
    const ci = db.table('fix_regressions').find((r) => r.signal === 'ci_failed_on_merge')
    expect(ci).toMatchObject({ revert_state: 'pr_closed', revert_pr_url: 'https://github.com/acme/app/pull/150' })
  })

  it('records each signal once, and stops watching after 72 hours', async () => {
    merged()
    const { d, calls } = deps({ listChecks: redOnMerge })
    await worker.runFixVerifier(db as never, {}, d)
    await worker.runFixVerifier(db as never, {}, d)
    expect(db.table('fix_regressions')).toHaveLength(1)
    expect(calls.openRevert).toHaveBeenCalledTimes(1)

    merged({ fix_merge_gates: [{ id: 'g', fix_attempt_id: FIX, project_id: P, head_sha: HEAD, gates: [], passed: true, auto_merge_state: 'merged', merged_at: '2026-10-18T10:00:00.000Z', merge_sha: 'mergesha' }] })
    expect((await worker.runFixVerifier(db as never, {}, deps({ listChecks: redOnMerge }).d)).watched).toBe(0)
  })

  // S-D (lead 2026-12-06): members of a combined fix now get the lead's merge row. One merge must give
  // one CI signal, and no part of a combined fix is reverted on its own.
  describe('a combined fix (ADR 0111) merged through its own pull request', () => {
    it("a member watches only its own report: CI on the shared merge is the lead's row; a reopened report waits for a person", async () => {
      merged({
        fix_attempts: [attempt({ pr_state: 'merged', merged_at: MERGED_AT, combined_into: 'lead-1' })],
        reports: [{ id: REPORT, project_id: P, status: 'reopened', reopened_at: '2026-10-21T11:00:00.000Z', created_at: '2026-10-20T00:00:00.000Z' }],
      })
      const { d, calls } = deps({ listChecks: redOnMerge })
      await worker.runFixVerifier(db as never, {}, d)
      expect(calls.openRevert).not.toHaveBeenCalled()
      expect(db.table('fix_regressions').map((r) => r.signal)).toEqual(['report_reopened'])
      expect(db.table('fix_regressions')[0]).toMatchObject({ revert_state: 'needs_person', revert_pr_url: null })
      expect(db.table('fix_regressions')[0].detail).toMatch(/Not reverted: This fix was made together with other findings/)
      expect(db.table('fix_events').map((e) => e.label)).toContain('Revert held: fixed together with others, needs a person')
    })

    it('the lead that carries members is regressed by red CI but never reverted on its own', async () => {
      merged({
        fix_attempts: [attempt({ pr_state: 'merged', merged_at: MERGED_AT }), { id: 'member-1', project_id: P, report_id: 'rep-m', combined_into: FIX, status: 'completed' }],
      })
      const { d, calls } = deps({ listChecks: redOnMerge })
      const summary = await worker.runFixVerifier(db as never, {}, d)
      expect(calls.openRevert).not.toHaveBeenCalled()
      expect(summary).toMatchObject({ regressions: 1, revertsOpened: 0 })
      expect(db.table('fix_regressions')[0]).toMatchObject({ signal: 'ci_failed_on_merge', revert_state: 'needs_person' })
    })
  })

  describe('a fix that shipped inside a batch PR (its own PR closed)', () => {
    const BATCH_URL = 'https://github.com/acme/app/pull/512'
    function shippedInBatch(tables: Record<string, Row[]> = {}) {
      merged({
        fix_attempts: [attempt({ pr_state: 'closed', merged_at: null, shipped_at: MERGED_AT, merged_via_pr_number: 512, merged_via_pr_url: BATCH_URL })],
        ...tables,
      })
    }

    it('CI broken by it: regressed, but no revert PR of the batch; a person decides', async () => {
      shippedInBatch()
      const { d, calls } = deps({ listChecks: redOnMerge })
      const summary = await worker.runFixVerifier(db as never, {}, d)
      expect(calls.openRevert).not.toHaveBeenCalled()
      expect(summary).toMatchObject({ regressions: 1, revertsOpened: 0 })
      const row = db.table('fix_regressions')[0]
      expect(row).toMatchObject({ signal: 'ci_failed_on_merge', revert_state: 'needs_person', revert_pr_url: null })
      expect(row.detail).toMatch(/Not reverted: This fix shipped inside PR #512 with other changes, so Mushi Mushi does not revert it on its own\./)
      expect(row.evidence).toMatchObject({ shippedIn: { number: 512, url: BATCH_URL }, worst: { name: 'test' } })
      expect(db.table('fix_attempts')[0].regressed_at).toBe(NOW.toISOString())
      expect(db.table('fix_events').map((e) => e.label)).toContain('Revert held: shipped in a batch, needs a person')
    })

    it('a reopened report: the same, no revert PR', async () => {
      shippedInBatch({ reports: [{ id: REPORT, project_id: P, status: 'reopened', reopened_at: '2026-10-21T11:00:00.000Z', created_at: '2026-10-20T00:00:00.000Z' }] })
      const { d, calls } = deps()
      await worker.runFixVerifier(db as never, {}, d)
      expect(calls.openRevert).not.toHaveBeenCalled()
      const row = db.table('fix_regressions').find((r) => r.signal === 'report_reopened')
      expect(row).toMatchObject({ revert_state: 'needs_person' })
      expect(row!.detail).toMatch(/^The report was reopened after the merge\. Not reverted: This fix shipped inside PR #512/)
    })

    it('with revert PRs off for the app it stays off', async () => {
      shippedInBatch({ project_settings: [{ project_id: P, auto_revert: 'off' }] })
      const { d, calls } = deps({ listChecks: redOnMerge })
      await worker.runFixVerifier(db as never, {}, d)
      expect(calls.openRevert).not.toHaveBeenCalled()
      expect(db.table('fix_regressions')[0]).toMatchObject({ revert_state: 'off' })
    })

    // F22 (owner walk 2026-12-09): #1421's held revert said "CI failed (Gitleaks)". Gitleaks failed on
    // #1423's merge commit (the batch that shipped it), not on #1421, and the line did not say which commit.
    it('the reason names the check that failed on the batch merge commit, and the batch PR', async () => {
      shippedInBatch()
      const { d } = deps({ listChecks: redOnMerge })
      await worker.runFixVerifier(db as never, {}, d)
      expect(db.table('fix_regressions')[0].detail).toMatch(/^CI failed on the merge commit of PR #512, which shipped this fix: test\. Not reverted/)
    })

    it('a check that failed and then passed when it ran again on that commit is no failure: nothing is held', async () => {
      shippedInBatch()
      const flaky = async (_t: string, _r: unknown, sha: string) =>
        sha === 'mergesha' ? [run('Gitleaks', 'failure'), { ...run('Gitleaks', 'success'), started_at: '2026-10-21T10:20:00Z' }, run('test', 'success')] : [run('test', 'success'), run('Gitleaks', 'success')]
      const { d } = deps({ listChecks: flaky })
      const summary = await worker.runFixVerifier(db as never, {}, d)
      expect(summary).toMatchObject({ regressions: 0 })
      expect(db.table('fix_regressions')).toEqual([])
    })
  })

  describe('was the CI failure the fix\'s? (read before any revert)', () => {
    it('a check that already failed before the merge is not the fix\'s: no revert, not regressed, a person decides', async () => {
      merged()
      const checks = async (_t: string, _r: unknown, sha: string) => (sha === 'parentsha' || sha === 'mergesha' ? [run('test', 'failure')] : [])
      const { d, calls } = deps({ listChecks: checks })
      await worker.runFixVerifier(db as never, {}, d)
      expect(calls.openRevert).not.toHaveBeenCalled()
      const row = db.table('fix_regressions')[0]
      expect(row).toMatchObject({ signal: 'ci_failed_on_merge', revert_state: 'needs_person' })
      expect(row.detail).toMatch(/Not reverted: Test was already failing before the merge \(parents\)/)
      expect(row.evidence).toMatchObject({ attribution: { verdict: 'not_caused', checks: [{ name: 'test', blame: 'already_failing' }] } })
      expect(db.table('fix_attempts')[0].regressed_at).toBeNull()
      expect(db.table('fix_events')).toEqual([expect.objectContaining({ kind: 'regressed', status: 'pending', label: 'CI failed after the merge: needs a person' })])
    })

    it('a check that passed on a later commit still holding the fix is not the fix\'s', async () => {
      merged()
      const checks = async (_t: string, _r: unknown, sha: string) =>
        sha === 'parentsha' ? [run('test', 'success')] : sha === 'mergesha' ? [run('test', 'failure')] : sha === 'latersha' ? [run('test', 'success')] : []
      const { d, calls } = deps({ listChecks: checks })
      await worker.runFixVerifier(db as never, {}, d)
      expect(calls.openRevert).not.toHaveBeenCalled()
      expect(db.table('fix_regressions')[0]).toMatchObject({ revert_state: 'needs_person' })
      expect(db.table('fix_regressions')[0].detail).toMatch(/passed on a later commit that still has the fix \(latersh\)/)
      expect(db.table('fix_attempts')[0].regressed_at).toBeNull()
    })

    it('the shape of the 2026-12-05 case: three scans, none of them the fix\'s', async () => {
      merged()
      // deps-alerts failed on the parent; remote-advisors did not run on the parent but failed on the commit
      // before it; fs-scan passed before, failed on the merge and on the first later commit, then passed.
      const at: Record<string, ReturnType<typeof run>[]> = {
        parentsha: [run('deps-alerts', 'failure')],
        grandsha: [run('remote-advisors', 'failure'), run('fs-scan', 'success')],
        mergesha: [run('deps-alerts', 'failure'), run('remote-advisors', 'failure'), run('fs-scan', 'failure'), run('build', 'success')],
        later1: [run('fs-scan', 'failure'), run('remote-advisors', 'failure')],
        later2: [run('fs-scan', 'success'), run('remote-advisors', 'failure')],
      }
      const { d, calls } = deps({
        listChecks: async (_t: string, _r: unknown, sha: string) => at[sha] ?? [],
        commitsBefore: async () => ['parentsha', 'grandsha'],
        compare: async () => ({ status: 'ahead', totalCommits: 2, commitsListed: 2, files: [{ filename: 'README.md' }], commitShas: ['later1', 'later2'] }),
      })
      await worker.runFixVerifier(db as never, {}, d)
      expect(calls.openRevert).not.toHaveBeenCalled()
      const blame = Object.fromEntries((db.table('fix_regressions')[0].evidence as { attribution: { checks: Array<{ name: string; blame: string }> } }).attribution.checks.map((c) => [c.name, c.blame]))
      expect(blame).toEqual({ 'deps-alerts': 'already_failing', 'remote-advisors': 'already_failing', 'fs-scan': 'passed_later' })
      expect(db.table('fix_regressions')[0]).toMatchObject({ revert_state: 'needs_person' })
    })

    it('with no later result yet it records nothing and looks again; after a day a person decides', async () => {
      merged()
      const noLater = { compare: async () => ({ status: 'identical', totalCommits: 0, commitsListed: 0, files: [], commitShas: [] }) }
      const { d, calls } = deps({ listChecks: redOnMerge, ...noLater })
      const summary = await worker.runFixVerifier(db as never, {}, d)
      expect(summary.regressions).toBe(0)
      expect(db.table('fix_regressions')).toEqual([])
      expect(db.table('fix_events')).toEqual([])
      expect(calls.openRevert).not.toHaveBeenCalled()

      const later = deps({ listChecks: redOnMerge, ...noLater, now: () => new Date(Date.parse(MERGED_AT) + 25 * 3600_000) })
      await worker.runFixVerifier(db as never, {}, later.d)
      expect(later.calls.openRevert).not.toHaveBeenCalled()
      expect(db.table('fix_regressions')[0]).toMatchObject({ revert_state: 'needs_person' })
      expect(db.table('fix_regressions')[0].detail).toMatch(/Test has no result on a later commit yet/)
    })

    it('a security fix is never reverted on its own, even when CI really broke', async () => {
      merged()
      const floorBump = [
        ...FILES,
        { filename: 'package.json', status: 'modified', additions: 1, deletions: 1, previousFilename: null, patch: '@@ -20,3 +20,3 @@\n   "overrides": {\n-    "next": ">=16.4.1 <17",\n+    "next": ">=16.4.5 <17",\n   }' },
      ]
      const { d, calls } = deps({ listChecks: redOnMerge, fetchFiles: async () => ({ files: floorBump, complete: true }) })
      await worker.runFixVerifier(db as never, {}, d)
      expect(calls.openRevert).not.toHaveBeenCalled()
      const row = db.table('fix_regressions')[0]
      expect(row).toMatchObject({ signal: 'ci_failed_on_merge', revert_state: 'needs_person' })
      expect(row.detail).toMatch(/Not reverted: this is a security fix\. It raises a dependency's version floor \(next 16\.4\.1 → 16\.4\.5\)/)
      // CI did break after it, so the fix still reads regressed; only the revert waits for a person.
      expect(db.table('fix_attempts')[0].regressed_at).toBe(NOW.toISOString())
      expect(db.table('fix_events').map((e) => e.label)).toContain('Revert held: security fix, needs a person')
    })

    it('a PR labelled security, or one that names an advisory, is held the same way', async () => {
      merged()
      const labelled = deps({ listChecks: redOnMerge, fetchPr: async () => ({ number: 194, state: 'closed', merged: true, title: 'Fix cart', body: 'b', labels: ['Security'], headSha: HEAD }) })
      await worker.runFixVerifier(db as never, {}, labelled.d)
      expect(labelled.calls.openRevert).not.toHaveBeenCalled()
      expect(db.table('fix_regressions')[0].detail).toMatch(/labelled "Security"/)

      merged({ fix_attempts: [attempt({ pr_state: 'merged', merged_at: MERGED_AT, summary: 'Bump the parser past GHSA-abcd-efgh-ijkm' })] })
      const advisory = deps({ listChecks: redOnMerge })
      await worker.runFixVerifier(db as never, {}, advisory.d)
      expect(advisory.calls.openRevert).not.toHaveBeenCalled()
      expect(db.table('fix_regressions')[0].detail).toMatch(/published advisory \(GHSA-abcd-efgh-ijkm\)/)
    })
    it('only a check the default branch requires can blame the fix: a red non-required check is not the fix’s', async () => {
      merged()
      // "deps-audit" passed before the merge, failed on it and stays red (an advisory published after the merge).
      const checks = async (_t: string, _r: unknown, sha: string) =>
        sha === 'parentsha' ? [run('deps-audit', 'success'), run('gate', 'success')] : [run('deps-audit', 'failure'), run('gate', 'success')]
      const { d, calls } = deps({ listChecks: checks, requiredChecks: async () => ['gate'] })
      await worker.runFixVerifier(db as never, {}, d)
      expect(calls.openRevert).not.toHaveBeenCalled()
      expect(db.table('fix_regressions')[0]).toMatchObject({ revert_state: 'needs_person' })
      expect(db.table('fix_regressions')[0].detail).toMatch(/Deps-audit is not a check the default branch requires/)
      expect(db.table('fix_attempts')[0].regressed_at).toBeNull()
    })

    it('with no required checks, a time-dependent check (an audit) red after the merge goes to a person at once, never a revert', async () => {
      merged()
      const checks = async (_t: string, _r: unknown, sha: string) => (sha === 'parentsha' ? [run('npm audit', 'success')] : [run('npm audit', 'failure')])
      const { d, calls } = deps({ listChecks: checks })
      await worker.runFixVerifier(db as never, {}, d)
      expect(calls.openRevert).not.toHaveBeenCalled()
      expect(db.table('fix_regressions')[0]).toMatchObject({ revert_state: 'needs_person' })
      expect(db.table('fix_regressions')[0].detail).toMatch(/Npm audit depends on when it runs/)
      expect(db.table('fix_attempts')[0].regressed_at).toBeNull()
    })

    it('as the merge queue reads it: an aggregator that did not run on the base, beside a check already red there, is not the fix’s', async () => {
      merged()
      const checks = async (_t: string, _r: unknown, sha: string) =>
        sha === 'parentsha' ? [run('test', 'failure')] : [run('test', 'failure'), run('gate', 'failure')]
      const { d, calls } = deps({ listChecks: checks })
      await worker.runFixVerifier(db as never, {}, d)
      expect(calls.openRevert).not.toHaveBeenCalled()
      const blame = Object.fromEntries((db.table('fix_regressions')[0].evidence as { attribution: { checks: Array<{ name: string; blame: string }> } }).attribution.checks.map((c) => [c.name, c.blame]))
      expect(blame).toEqual({ test: 'already_failing', gate: 'with_base' })
    })

    it("a fix for a security finding (the report's source) is never reverted on its own, with no advisory text at all", async () => {
      merged({ reports: [{ id: REPORT, project_id: P, status: 'fixed', source: 'security_check', summary: 'Table readable by anyone', description: 'x' }] })
      const { d, calls } = deps({ listChecks: redOnMerge })
      await worker.runFixVerifier(db as never, {}, d)
      expect(calls.openRevert).not.toHaveBeenCalled()
      expect(db.table('fix_regressions')[0]).toMatchObject({ revert_state: 'needs_person' })
      expect(db.table('fix_regressions')[0].detail).toMatch(/It fixes a finding from Mushi Mushi's security check\./)
    })
  })
})

// ADR 0139: an acceptance check that passed in production moves the report to verified, as a system
// actor whose side effects never reach the reporter (no "Thanks for confirming", no points).
describe('runLiveConfirmations', () => {
  it('writes verified and runs the status-change side effects with no reporter notice', async () => {
    const at = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()
    const db = makeFakeDb({
      reports: [{ id: REPORT, project_id: P, status: 'fixed', verified_at: null, reopened_at: null, regression_count: 0, reporter_token_hash: 'rk1_owner', custom_metadata: {} }],
      fix_attempts: [{ id: FIX, report_id: REPORT, project_id: P, live_at: at(48) }],
      qa_stories: [{ id: 'story-1', project_id: P, origin_report_id: REPORT, browser_provider: 'firecrawl_actions', target_url: 'https://app.example.com' }],
      qa_story_runs: [{ story_id: 'story-1', status: 'passed', finished_at: at(30) }],
      report_external_issues: [],
    })
    mocks.runStatusTransitionSideEffects.mockClear()
    const summary = await worker.runLiveConfirmations(db as never)
    expect(summary).toMatchObject({ acceptance: 1, signal: 0 })
    expect(db.table('reports')[0]).toMatchObject({ status: 'verified', verified_at: null })
    expect(mocks.runStatusTransitionSideEffects).toHaveBeenCalledTimes(1)
    expect(mocks.runStatusTransitionSideEffects.mock.calls[0][1]).toEqual({
      reportId: REPORT,
      projectId: P,
      reporterTokenHash: null,
      previousStatus: 'fixed',
      newStatus: 'verified',
      actor: { kind: 'system', id: 'fix-verifier:live-confirm' },
      notifyReporter: false,
    })
    // A second tick: nothing left to confirm, nothing run again.
    await worker.runLiveConfirmations(db as never)
    expect(mocks.runStatusTransitionSideEffects).toHaveBeenCalledTimes(1)
  })
})

describe('what proves a server fix live', () => {
  const since = '2026-10-20T00:00:00Z'
  const fnJob = { project_id: P, repo: 'acme/app', run_id: 78, run_attempt: 1, workflow_name: 'Supabase migrations', job_name: 'Deploy edge functions', event: 'push', head_branch: 'main', head_sha: HEAD, status: 'completed', conclusion: 'success', completed_at: NOW.toISOString(), steps: [{ name: 'Deploy edge functions', conclusion: 'success' }] }

  it('reads the function deploys of that app only', async () => {
    const db = makeFakeDb({ project_repos: [], ci_jobs: [fnJob, { ...fnJob, project_id: 'other' }, { ...fnJob, job_name: 'Deploy', workflow_name: 'Deploy to AWS' }] })
    expect(await worker.liveDeps(db as never, NOW).readFunctionDeploys(P, since)).toEqual([{ at: NOW.toISOString(), commit: HEAD, source: 'workflow_run' }])
  })

  it("finds a migration in the database's list by version or by name, and needs every one", async () => {
    // Past the first ten minutes of the hour only the stored list is read.
    const at = new Date('2026-12-29T05:30:00Z')
    const snapshot = { project_id: P, kind: 'supabase', is_current: true, ok: true, observed_at: '2026-12-28T03:36:00Z', applied: ['20261220100000_add_notes', '20261221000000_other_stamp'] }
    const seen = (...files: string[]) => worker.liveDeps(makeFakeDb({ connector_snapshots: [snapshot] }) as never, at).migrationsAppliedAt(P, files)
    expect(await seen('supabase/migrations/20261220100000_add_notes.sql', 'supabase/migrations/20261219999999_other_stamp.sql')).toBe(snapshot.observed_at)
    expect(await seen('supabase/migrations/20261220100000_add_notes.sql', 'supabase/migrations/20261225000000_new.sql')).toBeNull()
  })
})

describe("deploys and phone updates from the repo's own default branch", () => {
  const seedRuns = (head_branch: string, default_branch: string | null) =>
    makeFakeDb({
      project_repos: [
        { project_id: P, repo_url: 'https://github.com/Acme/app.git', default_branch },
        { project_id: P, repo_url: 'https://github.com/acme/other', default_branch: 'elsewhere' },
      ],
      ci_jobs: [{ project_id: P, repo: 'acme/App', run_id: 77, run_attempt: 1, workflow_name: 'Deploy', job_name: 'Deploy', event: 'push', head_branch, head_sha: HEAD, status: 'completed', conclusion: 'success', completed_at: NOW.toISOString(), run_updated_at: NOW.toISOString() }],
      ops_events: [{ project_id: P, kind: 'deploy.succeeded', source: 'app', url: 'https://github.com/acme/app/actions/runs/77', occurred_at: NOW.toISOString(), facts: [{ label: 'Platform', value: 'iOS' }] }],
    })
  const since = '2026-10-20T00:00:00Z'
  const deploys = async (db: FakeDb) => deployRunsFromJobs(await worker.liveDeps(db as never, NOW).readDeployJobs(since)).length
  const commit = async (db: FakeDb) => (await worker.fixNoticeDeps(db as never, NOW).readPhoneUpdates(since)).map((u) => u.commit)

  it('counts trunk where trunk is the default branch, and only in that repo', async () => {
    expect(await deploys(seedRuns('trunk', 'trunk'))).toBe(1)
    expect(await commit(seedRuns('trunk', 'trunk'))).toEqual([HEAD])
    expect(await deploys(seedRuns('elsewhere', 'trunk'))).toBe(0)
    expect(await commit(seedRuns('elsewhere', 'trunk'))).toEqual([null])
  })

  it('main and master count as before, also with no repo row and when the row cannot be read', async () => {
    for (const branch of ['main', 'master']) {
      const db = seedRuns(branch, 'trunk')
      db.options.failRead = (t) => (t === 'project_repos' ? 'connection reset' : null)
      expect(await deploys(db)).toBe(1)
      expect(await commit(db)).toEqual([HEAD])
    }
    const lost = seedRuns('trunk', 'trunk')
    lost.options.failRead = (t) => (t === 'project_repos' ? 'connection reset' : null)
    expect(await deploys(lost)).toBe(0)
    expect(await commit(lost)).toEqual([null])
  })

  it('an update sent without a GitHub run brings its own commit', async () => {
    const db = seedRuns('trunk', 'trunk')
    db.table('ops_events').push({ project_id: P, kind: 'deploy.succeeded', source: 'app', url: null, occurred_at: '2026-10-21T00:00:00Z', facts: [{ label: 'Platform', value: 'iOS' }, { label: 'Commit', value: 'c'.repeat(40) }] })
    expect(await commit(db)).toEqual(['c'.repeat(40), HEAD])
    db.table('ops_events').shift()
    expect(await commit(db)).toEqual(['c'.repeat(40)])
  })

  it('a feature branch and develop never count', async () => {
    expect(await commit(seedRuns('feat/x', 'trunk'))).toEqual([null])
    expect(await deploys(seedRuns('develop', 'develop'))).toBe(0)
    expect(await commit(seedRuns('develop', 'develop'))).toEqual([null])
  })
})
