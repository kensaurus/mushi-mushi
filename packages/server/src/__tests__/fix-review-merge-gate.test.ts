/**
 * FILE: fix-review-merge-gate.test.ts
 * PURPOSE: The agent PR review gate on the real fix routes (ADR 0030):
 *            POST /v1/admin/fixes/:id/merge refuses a "hold" (409
 *            REVIEW_HOLD) and never reaches GitHub; a hold stays a hold
 *            through a re-run and on newer commits; only a console session
 *            of a non-viewer with a reason can override (audited); an
 *            unreviewed, fix-first or stale-merge PR merges as before, and
 *            GitHub is asked to merge only the head commit the gate saw; a
 *            failed review read is a 503 unless the table does not exist yet;
 *            GET /v1/admin/fixes/:id/timeline carries the review (stale when
 *            the attempt's head moved);
 *            POST /v1/admin/fixes/:id/review re-queues without clearing the
 *            verdict, and refuses a running review, viewers and a burst;
 *          and the ways around a hold the second review found: a rewritten
 *          fix_attempts.pr_url (PATCH is locked, and the gate also matches
 *          fix_reviews.pr_url), an API key re-running a hold until it flips,
 *          an API key merging while the first review runs, and a merge path
 *          that calls GitHub without the gate.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const P = '1000000f-0000-4000-8000-0000000000aa'
const USER = '2000000f-0000-4000-8000-0000000000aa'
const FIX = '3000000f-0000-4000-8000-0000000000aa'

const mocks = vi.hoisted(() => ({
  merge: vi.fn(),
  /** commitWasTested: did any CI run on the head (ADR 0083). */
  tested: vi.fn(),
  /** fetchPullRequestFiles: the PR's files for the test-weakening check (ADR 0083). */
  files: vi.fn(),
  /** readCommitChecks: the head's check runs and statuses, the CI gate every merge gets (ADR 0088). */
  checks: vi.fn(),
  finalize: vi.fn(),
  audit: vi.fn(),
  background: vi.fn(),
  rate: vi.fn(),
  head: { sha: 'sha1' as string | null },
  /** `base.repo` of the PR as GitHub answers it (null: GitHub left it out). */
  base: { id: null as number | null, fullName: null as string | null },
  auth: { method: 'jwt' as string },
  role: { value: 'member' as string | null },
  /** R4-2: the console sent a fresh passkey proof with every request unless a test says otherwise. */
  proof: { want: true, outcome: { ok: true, proofId: 'proof-1', method: 'mfa/webauthn' } as Record<string, unknown>, batchUses: [] as Array<{ proofId: unknown; item: string; purpose: string }> },
}))

let db: FakeDb

/** The project's connected repo, which every gated merge now requires. */
const REPOS = [{ project_id: '1000000f-0000-4000-8000-0000000000aa', repo_url: 'https://github.com/acme/app', is_primary: true }]
function makeDb(tables: Record<string, Row[]>, opts?: Parameters<typeof makeFakeDb>[1]): FakeDb {
  // autoId: an approval row gets its id like Postgres' default (ADR 0088).
  // A stored "ship" for the head stands in for the quality gate check every path where Mushi
  // merges on its own runs first (ADR 0102); a test that is about the gate passes its own rows.
  return makeFakeDb({ project_repos: REPOS, reports: [{ id: 'rep-1', title: 'The lesson page crashes' }], fix_quality_checks: [{ fix_attempt_id: FIX, head_sha: 'sha1', verdict: 'ship', reasons: [], approved_at: null }], ...tables }, { autoId: true, ...opts })
}

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', mocks.auth.method)
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
// R4-2: a person's proof (person-proof-db.ts has its own tests); here every console request carries one unless a test turns it off.
vi.mock('../../supabase/functions/_shared/person-proof.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, wantsProof: () => mocks.proof.want }
})
vi.mock('../../supabase/functions/_shared/person-proof-db.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  claimPersonProof: async () => mocks.proof.outcome,
  // One item of a batch proved once ("Merge now" on several fixes).
  useProofItem: async (_c: unknown, _db: unknown, proofId: unknown, item: string, purpose: string) => (mocks.proof.batchUses.push({ proofId, item, purpose }), mocks.proof.outcome),
}))
vi.mock('../../supabase/functions/_shared/entitlements.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, requireFeature: () => async (_c: unknown, next: () => Promise<void>) => next() }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: (...a: unknown[]) => mocks.audit(...a) }))
vi.mock('../../supabase/functions/_shared/background.ts', () => ({
  runInBackground: (...a: unknown[]) => mocks.background(...a),
  keepAlive: <T,>(p: T) => p,
}))
vi.mock('../../supabase/functions/_shared/tenant-observability.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, claimTenantRateLimit: (...a: unknown[]) => mocks.rate(...a) }
})
vi.mock('../../supabase/functions/_shared/github.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    installationIdForAttempt: async () => null,
    resolveProjectGithubToken: async () => 'gh-token',
    commitWasTested: (...a: unknown[]) => mocks.tested(...a),
    readCommitChecks: (...a: unknown[]) => mocks.checks(...a),
    fetchPullRequestFiles: (...a: unknown[]) => mocks.files(...a),
    fetchPullRequest: async () => ({
      number: 195,
      draft: false,
      state: 'open',
      merged: false,
      headSha: mocks.head.sha,
      baseRepoId: mocks.base.id,
      baseRepoFullName: mocks.base.fullName,
    }),
  }
})
vi.mock('../../supabase/functions/_shared/fix-merge.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    mergeGithubPullRequest: (...a: unknown[]) => mocks.merge(...a),
    finalizeFixMerge: (...a: unknown[]) => mocks.finalize(...a),
  }
})
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    callerCanAccessProject: async () => ({ allowed: true, role: mocks.role.value }),
    callerProjectIds: async () => [P],
    callerReachableProjectIds: async () => [P],
  }
})

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerQueryFixesRepoRoutes } = await import('../../supabase/functions/api/routes/query-fixes-repo.ts')
  app = new Hono()
  registerQueryFixesRepoRoutes(app as never)
})

function attempt(over: Row = {}): Row {
  return {
    id: FIX,
    project_id: P,
    report_id: 'rep-1',
    agent: 'cursor_cloud',
    branch: 'bugfix/x',
    commit_sha: null,
    pr_url: 'https://github.com/acme/app/pull/195',
    pr_number: 195,
    merged_at: null,
    pr_state: 'open',
    repo_id: null,
    summary: 'fix lesson crash',
    status: 'completed',
    created_at: '2026-10-20T00:00:00Z',
    ...over,
  }
}

function review(over: Row = {}): Row {
  return {
    id: 'rev-1',
    fix_attempt_id: FIX,
    project_id: P,
    status: 'completed',
    verdict: 'hold',
    fixes_report: false,
    risk: 'high',
    findings: [{ severity: 'blocker', file: 'src/a.ts', line: 3, issue: 'Uses React private hooks.', suggested_fix: 'Use public API.' }],
    scope_creep: false,
    removes_behavior: [],
    needs_human_decision: null,
    summary: 'Relies on React internals that break on upgrade.',
    rules_applied: [],
    skip_reason: null,
    error: null,
    pr_url: 'https://github.com/acme/app/pull/195',
    repo: 'acme/app',
    pr_number: 195,
    head_sha: 'sha1',
    diff_truncated: false,
    model: 'claude-opus-5-5',
    cost_usd: 0.21,
    comment_url: null,
    reviewed_at: '2026-10-21T08:00:00Z',
    completed_at: '2026-10-21T08:00:00Z',
    queued_at: '2026-10-21T07:55:00Z',
    started_at: '2026-10-21T07:56:00Z',
    attempts: 1,
    run_id: null,
    ...over,
  }
}

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json()) as Record<string, any> }
}

const MERGE = `/v1/admin/fixes/${FIX}/merge`
/** CI passed on the head. */
const GREEN_CI = { runs: [{ name: 'test', status: 'completed', conclusion: 'success' }], statuses: [] }
/** Nothing reported on the head. */
const NO_CI = { runs: [], statuses: [] }
const RERUN = `/v1/admin/fixes/${FIX}/review`

beforeEach(() => {
  mocks.proof.want = true
  mocks.proof.outcome = { ok: true, proofId: 'proof-1', method: 'mfa/webauthn' }
  mocks.proof.batchUses = []
  mocks.merge.mockReset().mockResolvedValue({ merged: true, alreadyMerged: false, sha: 'mergesha' })
  mocks.tested.mockReset().mockResolvedValue(true)
  mocks.checks.mockReset().mockResolvedValue(GREEN_CI)
  mocks.files.mockReset().mockResolvedValue({ files: [{ filename: 'src/cart.ts', status: 'modified', additions: 2, deletions: 1, patch: '@@ -1 +1,2 @@\n-a\n+b\n+c' }], complete: true })
  mocks.finalize.mockReset().mockResolvedValue({ justMerged: true, reportStatus: 'fixed' })
  mocks.audit.mockReset().mockResolvedValue(undefined)
  mocks.background.mockReset()
  mocks.rate.mockReset().mockResolvedValue({ allowed: true })
  mocks.head.sha = 'sha1'
  mocks.base.id = null
  mocks.base.fullName = null
  mocks.auth.method = 'jwt'
  mocks.role.value = 'member'
})

describe('POST /v1/admin/fixes/:id/merge — the review gate', () => {
  it('refuses a hold, never calls GitHub, and does not quote the review in the message', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review()] })
    const res = await call('POST', MERGE, { mergeMethod: 'squash' })
    expect(res.status).toBe(409)
    expect(res.json.error.code).toBe('REVIEW_HOLD')
    expect(res.json.error.message).not.toContain('React internals')
    expect(res.json.error.message).not.toContain('override: true')
    expect(res.json.data.review.untrustedFields).toContain('summary')
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('writes its audit row before merging, and merges nothing when the row cannot be written (ADR 0090)', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })] })
    const ok = await call('POST', MERGE, {})
    expect(ok.status).toBe(200)
    expect(db.table('audit_logs')).toEqual([
      expect.objectContaining({ action: 'fix.merge', resource_id: FIX, actor_type: 'user', metadata: expect.objectContaining({ stage: 'requested' }) }),
    ])
    const from = db.from.bind(db)
    ;(db as unknown as { from: (n: string) => unknown }).from = (n: string) =>
      n === 'audit_logs' ? { insert: async () => ({ data: null, error: { code: 'XX000', message: 'down' } }) } : from(n)
    mocks.merge.mockClear()
    const refused = await call('POST', MERGE, {})
    expect(refused.status).toBe(503)
    expect(refused.json.error.code).toBe('AUDIT_UNAVAILABLE')
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('a console owner or admin overrides a hold with a reason: merged at the reviewed commit, audited', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review()] })
    mocks.role.value = 'owner'
    const res = await call('POST', MERGE, { override: true, overrideReason: 'Checked by hand' })
    expect(res.status).toBe(200)
    expect(res.json.data.review).toEqual({ state: 'hold', label: 'AI review: hold', overridden: true })
    expect(mocks.merge.mock.calls[0][3]).toMatchObject({ sha: 'sha1' })
    const meta = mocks.audit.mock.calls.find((c) => c[3] === 'fix.merge' && (c[6] as { stage?: string })?.stage === 'merged')?.[6]
    expect(meta).toMatchObject({ review_state: 'hold', review_override: true, override_reason: 'Checked by hand', merged_head_sha: 'sha1' })
  })

  // D22 (lead 2026-12-10, report eac8064d): "Merge anyway" is a person's decision, recorded with its reason.
  it('"Merge anyway" marks the person\'s merge decision with merge_over_review and the reason', async () => {
    db = makeDb({
      fix_attempts: [attempt()],
      fix_reviews: [review()],
      // finalizeFixMerge is stubbed here; this is the row it writes for a console person's merge.
      fix_decisions: [{ id: 'd-1', project_id: P, fix_attempt_id: FIX, decision: 'merged', decided_by_kind: 'person', actor_evidence: 'person_verified' }],
    })
    mocks.role.value = 'owner'
    const res = await call('POST', MERGE, { override: true, overrideReason: '  Read the diff; the hold was about a comment.  ' })
    expect(res.status).toBe(200)
    expect(db.table('fix_decisions')[0]).toMatchObject({ override: 'merge_over_review', override_reason: 'Read the diff; the hold was about a comment.' })
  })

  // R4-2: an agent driving the owner's signed-in browser has no fresh passkey or authenticator proof.
  it('"Merge anyway" without the person\'s proof is refused before anything merges, with the plain message', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review()] })
    mocks.role.value = 'owner'
    mocks.merge.mockClear()
    mocks.proof.want = false
    const res = await call('POST', MERGE, { override: true, overrideReason: 'agent says fine' })
    expect(res.status).toBe(403)
    expect(res.json.error).toMatchObject({ code: 'PERSON_PROOF_REQUIRED', reason: 'not_fresh' })
    expect(res.json.error.message).toBe("Verify it's you with the 6-digit code from your authenticator app to merge past the review.")
    mocks.proof.want = true
    mocks.proof.outcome = { ok: false, code: 'proof_used' }
    const used = await call('POST', MERGE, { override: true, overrideReason: 'agent says fine' })
    expect(used.status).toBe(403)
    expect(used.json.error.reason).toBe('proof_used')
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('a batch proof ("Merge now" on several fixes) is spent for this fix and lets Merge anyway through', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review()] })
    mocks.role.value = 'owner'
    mocks.proof.want = false
    const res = await call('POST', MERGE, { override: true, overrideReason: 'Read it; fine.', personProofId: '7000000f-0000-4000-8000-0000000000aa' })
    expect(res.status).toBe(200)
    expect(mocks.proof.batchUses).toEqual([{ proofId: '7000000f-0000-4000-8000-0000000000aa', item: FIX, purpose: 'merge_batch' }])
    mocks.proof.outcome = { ok: false, code: 'proof_used' }
    const spent = await call('POST', MERGE, { override: true, overrideReason: 'Read it; fine.', personProofId: '7000000f-0000-4000-8000-0000000000aa' })
    expect(spent.status).toBe(403)
    expect(spent.json.error.reason).toBe('proof_used')
  })

  it('"Merge anyway" from a console driven by automation is refused before anything merges', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review()] })
    mocks.role.value = 'owner'
    mocks.merge.mockClear()
    const res = await call('POST', MERGE, { override: true, overrideReason: 'agent says fine', automated: true, automationSignals: { webdriver: true, headless: false } })
    expect(res.status).toBe(403)
    expect(res.json.error.code).toBe('PERSON_ONLY')
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('refuses an override without a reason, from an API key (CLI / MCP), from a viewer or a member (ADR 0088)', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review()] })
    mocks.role.value = 'owner'
    const noReason = await call('POST', MERGE, { override: true })
    expect(noReason.status).toBe(400)
    expect(noReason.json.error.code).toBe('OVERRIDE_REASON_REQUIRED')

    // A key's override is dropped: the hold answers at once, nothing waits for a person.
    mocks.auth.method = 'apiKey'
    const key = await call('POST', MERGE, { override: true, overrideReason: 'agent says fine' })
    expect(key.status).toBe(409)
    expect(key.json.error.code).toBe('REVIEW_HOLD')
    expect(key.json.data.overridable).toBe(false)
    expect(db.table('approvals')).toEqual([])

    mocks.auth.method = 'jwt'
    mocks.role.value = 'viewer'
    expect((await call('POST', MERGE, { override: true, overrideReason: 'x' })).status).toBe(403)

    mocks.role.value = 'member'
    const member = await call('POST', MERGE, { override: true, overrideReason: 'x' })
    expect(member.status).toBe(403)
    expect(member.json.error.code).toBe('FORBIDDEN')

    mocks.role.value = 'owner'
    expect((await call('POST', MERGE, { override: 'true', overrideReason: 'x' })).status).toBe(409)
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('a hold on an older commit keeps blocking until a review of the new head completes', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ head_sha: 'old' })] })
    mocks.head.sha = 'new'
    const res = await call('POST', MERGE, {})
    expect(res.status).toBe(409)
    expect(res.json.data.review.state).toBe('stale')
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('a stale merge verdict does not count as reviewed: refused, an owner merges anyway with a reason at the head the gate saw (ADR 0088)', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge', head_sha: 'old' })] })
    mocks.head.sha = 'new'
    const member = await call('POST', MERGE, {})
    expect(member.status).toBe(409)
    expect(member.json.error.code).toBe('REVIEW_STALE')
    expect(member.json.data.gates).toEqual([expect.objectContaining({ code: 'REVIEW_STALE', overridable: true })])
    expect(member.json.data.overridable).toBe(false)
    expect(mocks.merge).not.toHaveBeenCalled()

    mocks.role.value = 'owner'
    expect((await call('POST', MERGE, {})).json.data.overridable).toBe(true)
    const res = await call('POST', MERGE, { override: true, overrideReason: 'Read the new commit myself' })
    expect(res.status).toBe(200)
    expect(res.json.data.review.state).toBe('stale')
    expect(mocks.merge.mock.calls[0][3]).toMatchObject({ sha: 'new' })
    const meta = mocks.audit.mock.calls.find((c) => c[3] === 'fix.merge' && (c[6] as { stage?: string })?.stage === 'merged')?.[6]
    expect(meta).toMatchObject({ gate_overrides: ['REVIEW_STALE'], override_reason: 'Read the new commit myself', merged_head_sha: 'new' })
  })

  it('a moved head between the check and the merge is a 409 HEAD_MOVED', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })] })
    mocks.merge.mockResolvedValue({ merged: false, alreadyMerged: false, headMoved: true, message: 'new commits' })
    const res = await call('POST', MERGE, {})
    expect(res.status).toBe(409)
    expect(res.json.error.code).toBe('HEAD_MOVED')
    expect(mocks.finalize).not.toHaveBeenCalled()
  })

  it('refuses an unreviewed fix PR (REVIEW_MISSING); an owner merges anyway with a reason and it says "Not reviewed" (ADR 0088)', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [] })
    const refused = await call('POST', MERGE, {})
    expect(refused.status).toBe(409)
    expect(refused.json.error.code).toBe('REVIEW_MISSING')
    expect(mocks.merge).not.toHaveBeenCalled()

    mocks.role.value = 'admin'
    const res = await call('POST', MERGE, { override: true, overrideReason: 'Reviewed by hand' })
    expect(res.status).toBe(200)
    expect(res.json.data.review).toEqual({ state: 'not_reviewed', label: 'Not reviewed', overridden: false })
    const meta = mocks.audit.mock.calls.find((c) => c[3] === 'fix.merge' && (c[6] as { stage?: string })?.stage === 'merged')?.[6]
    expect(meta).toMatchObject({ gate_overrides: ['REVIEW_MISSING'], override_reason: 'Reviewed by hand' })
  })

  it('merges a fix-first PR without an override, at the reviewed commit', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'fix_first' })] })
    const res = await call('POST', MERGE, {})
    expect(res.status).toBe(200)
    expect(res.json.data.review.state).toBe('fix_first')
    expect(mocks.merge.mock.calls[0][3]).toMatchObject({ sha: 'sha1' })
  })

  it('fails closed when the review cannot be read', async () => {
    db = makeDb({ fix_attempts: [attempt()] }, { failRead: (t) => (t === 'fix_reviews' ? 'connection reset' : null) })
    const res = await call('POST', MERGE, {})
    expect(res.status).toBe(503)
    expect(res.json.error.code).toBe('REVIEW_UNAVAILABLE')
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('before the review table exists, an unreviewed fix needs an owner\'s reason like any other (ADR 0088)', async () => {
    db = makeDb(
      { fix_attempts: [attempt()] },
      { failRead: (t) => (t === 'fix_reviews' ? { code: '42P01', message: 'relation "fix_reviews" does not exist' } : null) },
    )
    const refused = await call('POST', MERGE, {})
    expect(refused.status).toBe(409)
    expect(refused.json.error.code).toBe('REVIEW_MISSING')
    mocks.role.value = 'owner'
    const res = await call('POST', MERGE, { override: true, overrideReason: 'No reviews yet' })
    expect(res.status).toBe(200)
    expect(res.json.data.review.state).toBe('not_reviewed')
  })
})

describe('GET /v1/admin/fixes/:id/timeline — carries the review', () => {
  it('returns the review next to the events', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review()], fix_events: [], fix_dispatch_jobs: [], project_repos: [] })
    const res = await call('GET', `/v1/admin/fixes/${FIX}/timeline`)
    expect(res.status).toBe(200)
    expect(res.json.data.review).toMatchObject({
      state: 'hold',
      label: 'AI review: hold',
      fixesReport: false,
      findings: [{ severity: 'blocker', file: 'src/a.ts' }],
    })
  })

  it('marks a verdict about an older commit stale, from the attempt head the push webhook keeps', async () => {
    db = makeDb({ fix_attempts: [attempt({ commit_sha: 'newer' })], fix_reviews: [review({ verdict: 'merge' })], fix_events: [], fix_dispatch_jobs: [], project_repos: [] })
    const res = await call('GET', `/v1/admin/fixes/${FIX}/timeline`)
    expect(res.json.data.review).toMatchObject({ state: 'stale', stale: true, verdict: 'merge' })
  })

  it('says "Not reviewed" for an attempt with no review', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [], fix_events: [], fix_dispatch_jobs: [], project_repos: [] })
    const res = await call('GET', `/v1/admin/fixes/${FIX}/timeline`)
    expect(res.json.data.review).toMatchObject({ state: 'not_reviewed', label: 'Not reviewed' })
  })
})

describe('POST /v1/admin/fixes/:id/review — re-run', () => {
  it('re-queues the review but KEEPS the hold: a merge right after is still a 409', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review()] })
    // The same head: only a forced re-run queues a new review (P2-14).
    const res = await call('POST', RERUN, { force: true })
    expect(res.status).toBe(202)
    expect(db.tables.fix_reviews.find((r) => r.fix_attempt_id === FIX)).toMatchObject({ person_requested: true, fresh_requested: true })
    const row = db.tables.fix_reviews.find((r) => r.fix_attempt_id === FIX)!
    expect(row).toMatchObject({ status: 'queued', verdict: 'hold', head_sha: 'sha1', run_id: null, attempts: 0 })
    expect(res.json.data.review).toMatchObject({ state: 'hold', rerunning: true })
    expect(mocks.rate).toHaveBeenCalledWith(expect.anything(), `fix:${FIX}:pr_review_rerun`, 3, 3600)

    const merge = await call('POST', MERGE, {})
    expect(merge.status).toBe(409)
    expect(merge.json.error.code).toBe('REVIEW_HOLD')
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('refuses a review that is already queued, or running and not stale', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ status: 'queued' })] })
    expect((await call('POST', RERUN)).status).toBe(409)
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ status: 'running', started_at: new Date().toISOString() })] })
    const running = await call('POST', RERUN)
    expect(running.status).toBe(409)
    expect(running.json.error.code).toBe('REVIEW_IN_PROGRESS')
    // A run that died long ago may be re-queued.
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ status: 'running', started_at: '2026-01-01T00:00:00Z' })] })
    expect((await call('POST', RERUN, { force: true })).status).toBe(202)
  })

  it('refuses viewers and a burst of re-runs', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review()] })
    mocks.role.value = 'viewer'
    expect((await call('POST', RERUN)).status).toBe(403)
    mocks.role.value = 'member'
    mocks.rate.mockResolvedValue({ allowed: false, retryAfterSec: 1200 })
    const limited = await call('POST', RERUN, { force: true })
    expect(limited.status).toBe(429)
    expect(db.tables.fix_reviews[0]).toMatchObject({ status: 'completed' })
  })

  it('keeps the review of a head it already read, for free, unless forced (P2-14)', async () => {
    db = makeDb({ fix_attempts: [attempt({ check_run_status: 'completed', check_run_conclusion: 'success' })], fix_reviews: [review({ ci_state: 'passed' })] })
    const res = await call('POST', RERUN)
    expect(res.status).toBe(200)
    expect(res.json.data).toMatchObject({ reused: true, review: { state: 'hold', rerunning: false } })
    expect(res.json.data.message).toMatch(/Mushi Mushi already reviewed this commit/)
    expect(mocks.rate).not.toHaveBeenCalled()
    expect(db.tables.fix_reviews[0]).toMatchObject({ status: 'completed' })

    // CI's verdict changed since the review: the inputs differ, so it queues.
    db = makeDb({ fix_attempts: [attempt({ check_run_status: 'completed', check_run_conclusion: 'failure' })], fix_reviews: [review({ ci_state: 'passed' })] })
    expect((await call('POST', RERUN)).status).toBe(202)
    // A new head: it queues, as a person's request.
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review()] })
    mocks.head.sha = 'pushed-since'
    expect((await call('POST', RERUN)).status).toBe(202)
    expect(db.tables.fix_reviews[0]).toMatchObject({ status: 'queued', person_requested: true, fresh_requested: false })
  })

  it('refuses a merged PR', async () => {
    db = makeDb({ fix_attempts: [attempt({ pr_state: 'merged', merged_at: '2026-10-21T00:00:00Z' })], fix_reviews: [] })
    const res = await call('POST', RERUN)
    expect(res.status).toBe(409)
    expect(res.json.error.code).toBe('PR_NOT_OPEN')
  })
})

describe('a hold cannot be unlinked, re-rolled or merged before the review (second review of #534)', () => {
  const OTHER = '3000000f-0000-4000-8000-0000000000bb'

  it('PATCH cannot retarget or clear the PR of a fix that has one, but can set it while unset', async () => {
    db = makeDb({ fix_attempts: [attempt({ commit_sha: 'sha1' })] })
    const retarget = await call('PATCH', `/v1/admin/fixes/${FIX}`, { pr_url: 'https://github.com/acme/app/pull/999' })
    expect(retarget.status).toBe(409)
    expect(retarget.json.error.code).toBe('PR_LINK_LOCKED')
    expect((await call('PATCH', `/v1/admin/fixes/${FIX}`, { pr_url: null })).status).toBe(409)
    expect((await call('PATCH', `/v1/admin/fixes/${FIX}`, { commit_sha: 'other' })).status).toBe(409)
    expect(db.tables.fix_attempts[0]).toMatchObject({ pr_url: 'https://github.com/acme/app/pull/195', commit_sha: 'sha1' })

    db = makeDb({ fix_attempts: [attempt({ pr_url: null, pr_number: null, commit_sha: null })] })
    const first = await call('PATCH', `/v1/admin/fixes/${FIX}`, { pr_url: 'https://github.com/acme/app/pull/196', commit_sha: 'c1' })
    expect(first.status).toBe(200)
    expect(db.tables.fix_attempts[0]).toMatchObject({ pr_url: 'https://github.com/acme/app/pull/196', commit_sha: 'c1' })
  })

  it('finds a hold by the PR\'s identity (repo + number) even when no fix attempt points at the PR any more', async () => {
    // The held fix was unlinked (its attempt now names another PR); a second
    // attempt with no review points at the held PR and tries to merge it.
    db = makeDb({
      fix_attempts: [
        attempt({ pr_url: 'https://github.com/acme/app/pull/999', pr_number: 999 }),
        attempt({ id: OTHER }),
      ],
      fix_reviews: [review({ pr_url: 'https://github.com/acme/app/pull/195' })],
    })
    const res = await call('POST', `/v1/admin/fixes/${OTHER}/merge`, {})
    expect(res.status).toBe(409)
    expect(res.json.error.code).toBe('REVIEW_HOLD')
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('an API key cannot re-run a hold on the LIVE head, whatever commit_sha says; a person can; a new live head re-runs for anyone', async () => {
    // C2: a faked fix_attempts.commit_sha must not unlock a re-run.
    db = makeDb({ fix_attempts: [attempt({ commit_sha: 'faked-newer' })], fix_reviews: [review()] })
    mocks.auth.method = 'apiKey'
    const key = await call('POST', RERUN)
    expect(key.status).toBe(403)
    expect(key.json.error.code).toBe('RERUN_NEEDS_CONSOLE')
    expect(db.tables.fix_reviews[0]).toMatchObject({ status: 'completed', verdict: 'hold' })

    mocks.auth.method = 'jwt'
    expect((await call('POST', RERUN, { force: true })).status).toBe(202)

    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review()] })
    mocks.head.sha = 'pushed-since'
    mocks.auth.method = 'apiKey'
    expect((await call('POST', RERUN)).status).toBe(202)
  })

  it('while the first review runs: an API key gets REVIEW_PENDING; only an owner or admin merges first, with a reason (ADR 0088)', async () => {
    const pending = review({ status: 'running', verdict: null, head_sha: null, reviewed_at: null, started_at: new Date().toISOString() })
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [pending] })
    mocks.auth.method = 'apiKey'
    const key = await call('POST', MERGE, {})
    expect(key.status).toBe(409)
    expect(key.json.error.code).toBe('REVIEW_PENDING')

    mocks.auth.method = 'jwt'
    const unconfirmed = await call('POST', MERGE, {})
    expect(unconfirmed.status).toBe(409)
    expect(unconfirmed.json.error.code).toBe('REVIEW_PENDING')
    expect(mocks.merge).not.toHaveBeenCalled()

    // An older console's confirmPendingReview alone no longer merges.
    expect((await call('POST', MERGE, { confirmPendingReview: true })).status).toBe(409)
    expect((await call('POST', MERGE, { override: true, overrideReason: 'urgent' })).status).toBe(403)
    expect(mocks.merge).not.toHaveBeenCalled()

    mocks.role.value = 'owner'
    const confirmed = await call('POST', MERGE, { override: true, overrideReason: 'Outage, merging now' })
    expect(confirmed.status).toBe(200)
    expect(mocks.merge.mock.calls[0][3]).toMatchObject({ sha: 'sha1' })
    const meta = mocks.audit.mock.calls.find((c) => c[3] === 'fix.merge' && (c[6] as { stage?: string })?.stage === 'merged')?.[6]
    expect(meta).toMatchObject({ merged_before_review: true, override_reason: 'Outage, merging now' })
  })

  it.each(['no_anthropic_key', 'repo_needs_a_person', 'agents_paused'])('a review skipped (%s) does not count as reviewed: an API key is refused, an owner merges anyway with a reason (ADR 0088)', async (skip_reason) => {
    db = makeDb({
      fix_attempts: [attempt()],
      fix_reviews: [review({ status: 'skipped', verdict: null, head_sha: null, reviewed_at: null, skip_reason })],
    })
    mocks.auth.method = 'apiKey'
    const key = await call('POST', MERGE, {})
    expect(key.status).toBe(409)
    expect(key.json.error.code).toBe('REVIEW_MISSING')
    expect(db.table('approvals')).toEqual([])

    mocks.auth.method = 'jwt'
    mocks.role.value = 'owner'
    const res = await call('POST', MERGE, { override: true, overrideReason: 'No AI key on this project' })
    expect(res.status).toBe(200)
    expect(res.json.data.review.state).toBe('skipped')
  })

  it('every merge path goes through the gated merge: only gated-merge.ts calls GitHub\'s merge', () => {
    const root = resolve(__dirname, '../../supabase/functions')
    const callers: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name)
        if (statSync(full).isDirectory()) walk(full)
        else if (name.endsWith('.ts') && /mergeGithubPullRequest\(/.test(readFileSync(full, 'utf8').replace(/export async function mergeGithubPullRequest\(/, ''))) {
          callers.push(relative(root, full).split(sep).join('/'))
        }
      }
    }
    walk(root)
    expect(callers).toEqual(['_shared/gated-merge.ts'])
  })
})

describe('cross-project and URL spelling (final review of #534)', () => {
  const X = '9000000f-0000-4000-8000-0000000000cc'
  const OTHER_FIX = '3000000f-0000-4000-8000-0000000000dd'

  it('the trailing-slash path: a second project cannot attach another spelling of a PR', async () => {
    db = makeDb({ fix_attempts: [attempt({ id: OTHER_FIX, pr_url: null, pr_number: null, commit_sha: null })] })
    const slash = await call('PATCH', `/v1/admin/fixes/${OTHER_FIX}`, { status: 'completed', pr_url: 'https://github.com/o/r/pull/5/' })
    expect(slash.status).toBe(200)
    // Accepted only in its canonical form, so uq_fix_attempts_pr_url sees the same string as every other spelling.
    expect(db.tables.fix_attempts[0]).toMatchObject({ pr_url: 'https://github.com/o/r/pull/5', pr_number: 5 })

    for (const bad of ['https://github.com/o/r/pulls/5', 'http://github.com/o/r/pull/5', 'https://gitlab.com/o/r/pull/5', 'https://github.com/o/r/pull/5/files/../x', 'not a url']) {
      db = makeDb({ fix_attempts: [attempt({ id: OTHER_FIX, pr_url: null, pr_number: null })] })
      const res = await call('PATCH', `/v1/admin/fixes/${OTHER_FIX}`, { pr_url: bad })
      expect(res.status).toBe(400)
      expect(res.json.error.code).toBe('INVALID_PR_URL')
    }
  })

  it('a PR another fix already holds is a 409 PR_ALREADY_LINKED, not a 500 (MUSHI-MUSHI-SERVER-4G)', async () => {
    const dup = { code: '23505', message: 'duplicate key value violates unique constraint "uq_fix_attempts_pr_url"' }
    db = makeDb(
      { fix_attempts: [attempt({ id: OTHER_FIX, pr_url: null, pr_number: null, commit_sha: null })] },
      { failWrite: (table, op) => (table === 'fix_attempts' && op === 'update' ? dup : null) },
    )
    const res = await call('PATCH', `/v1/admin/fixes/${OTHER_FIX}`, { status: 'completed', pr_url: 'https://github.com/o/r/pull/1504' })
    expect(res.status).toBe(409)
    expect(res.json.error.code).toBe('PR_ALREADY_LINKED')
    // Nothing about the attempt that holds the PR (perhaps another project's) is returned.
    expect(JSON.stringify(res.json)).not.toContain(FIX)

    // The same violation on a PATCH that does not set pr_url, and any other
    // write failure, are still server errors.
    db = makeDb(
      { fix_attempts: [attempt({ id: OTHER_FIX })] },
      { failWrite: (table, op) => (table === 'fix_attempts' && op === 'update' ? dup : null) },
    )
    expect((await call('PATCH', `/v1/admin/fixes/${OTHER_FIX}`, { summary: 'x' })).status).toBe(500)
    db = makeDb(
      { fix_attempts: [attempt({ id: OTHER_FIX, pr_url: null, pr_number: null, commit_sha: null })] },
      { failWrite: (table, op) => (table === 'fix_attempts' && op === 'update' ? { code: '42703', message: 'column does not exist' } : null) },
    )
    expect((await call('PATCH', `/v1/admin/fixes/${OTHER_FIX}`, { pr_url: 'https://github.com/o/r/pull/1504' })).status).toBe(500)
  })

  it('a completed PATCH with a PR moves an open report to fixing, never a fixed one back (mushi work, 2026-10-24)', async () => {
    db = makeDb({
      fix_attempts: [attempt({ id: OTHER_FIX, agent: 'mcp', pr_url: null, pr_number: null, commit_sha: null })],
      reports: [{ id: 'rep-1', project_id: P, status: 'classified' }],
    })
    const res = await call('PATCH', `/v1/admin/fixes/${OTHER_FIX}`, { status: 'completed', pr_url: 'https://github.com/o/r/pull/7', branch: 'bugfix/y' })
    expect(res.status).toBe(200)
    expect(db.tables.reports[0]).toMatchObject({ status: 'fixing', fix_pr_url: 'https://github.com/o/r/pull/7' })

    db = makeDb({
      fix_attempts: [attempt({ id: OTHER_FIX, agent: 'mcp', pr_url: null, pr_number: null, commit_sha: null })],
      reports: [{ id: 'rep-1', project_id: P, status: 'fixed' }],
    })
    await call('PATCH', `/v1/admin/fixes/${OTHER_FIX}`, { status: 'completed', pr_url: 'https://github.com/o/r/pull/8' })
    expect(db.tables.reports[0].status).toBe('fixed')
  })

  it('a declared no-PR verdict (MCP submit_fix_result, ADR 0076) is written as the verdict line and category', async () => {
    db = makeDb({
      fix_attempts: [attempt({ id: OTHER_FIX, agent: 'mcp', pr_url: null, pr_number: null, commit_sha: null, status: 'running' })],
      reports: [{ id: 'rep-1', project_id: P, status: 'classified' }],
    })
    const res = await call('PATCH', `/v1/admin/fixes/${OTHER_FIX}`, {
      status: 'failed',
      verdict: 'needs_human',
      verdict_reason: 'Needs a product decision on the paywall copy. Then the rest.',
      summary: 'Needs a product decision on the paywall copy.',
    })
    expect(res.status).toBe(200)
    expect(db.tables.fix_attempts[0]).toMatchObject({
      status: 'failed',
      failure_category: 'needs_human',
      error: 'Agent says this needs a person: Needs a product decision on the paywall copy.',
    })
    // The report is not touched by a needs_human verdict.
    expect(db.tables.reports[0].status).toBe('classified')

    const bad = await call('PATCH', `/v1/admin/fixes/${OTHER_FIX}`, { status: 'failed', verdict: 'gave_up' })
    expect(bad.status).toBe(400)
    expect(bad.json.error.code).toBe('VALIDATION_ERROR')
  })

  it('a fix attempt pointed at a repo the project does not have cannot merge it (403 REPO_NOT_IN_PROJECT)', async () => {
    // Project P's attempt names project X's repo o/r (the exact scenario: submit_fix_result
    // with a trailing slash, refresh_ci fills pr_number, merge_fix).
    db = makeDb({ fix_attempts: [attempt({ id: OTHER_FIX, pr_url: 'https://github.com/o/r/pull/5', pr_number: 5 })] })
    const res = await call('POST', `/v1/admin/fixes/${OTHER_FIX}/merge`, {})
    expect(res.status).toBe(403)
    expect(res.json.error.code).toBe('REPO_NOT_IN_PROJECT')
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('another project\'s hold on the same PR blocks the merge (shared repo)', async () => {
    db = makeDb({
      fix_attempts: [attempt({ id: OTHER_FIX })],
      fix_reviews: [review({ id: 'rev-x', fix_attempt_id: 'fa-in-x', project_id: X })],
    })
    const res = await call('POST', `/v1/admin/fixes/${OTHER_FIX}/merge`, {})
    expect(res.status).toBe(409)
    expect(res.json.error.code).toBe('REVIEW_HOLD')
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('an API key cannot write commit_sha once a PR is attached, even from unset (C2)', async () => {
    db = makeDb({ fix_attempts: [attempt({ commit_sha: null })] })
    mocks.auth.method = 'apiKey'
    const res = await call('PATCH', `/v1/admin/fixes/${FIX}`, { commit_sha: 'faked' })
    expect(res.status).toBe(409)
    expect(res.json.error.code).toBe('PR_LINK_LOCKED')
    expect(db.tables.fix_attempts[0].commit_sha).toBeNull()
  })

  it('W2: a merge verdict for an older head while the newer head\'s review runs is pending for an API key', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge', head_sha: 'old', status: 'queued' })] })
    mocks.head.sha = 'new'
    mocks.auth.method = 'apiKey'
    const key = await call('POST', MERGE, {})
    expect(key.status).toBe(409)
    expect(key.json.error.code).toBe('REVIEW_PENDING')
    mocks.auth.method = 'jwt'
    mocks.role.value = 'owner'
    const confirmed = await call('POST', MERGE, { override: true, overrideReason: 'Checked the new commit' })
    expect(confirmed.status).toBe(200)
    expect(mocks.merge.mock.calls[0][3]).toMatchObject({ sha: 'new' })
  })

  it('a manual re-run of the same head does not block a merge verdict: a key\'s request passes the gates and waits for a person (ADR 0088)', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge', status: 'running' })] })
    mocks.auth.method = 'apiKey'
    const res = await call('POST', MERGE, {})
    expect(res.status).toBe(409)
    expect(res.json.error.code).toBe('APPROVAL_REQUIRED')
    expect(res.json.data.approval).toMatchObject({ kind: 'fix_merge', status: 'pending' })
    expect(res.json.data.approval.url).toContain('approvals?id=')
    expect(db.table('approvals')).toEqual([
      expect.objectContaining({ project_id: P, kind: 'fix_merge', status: 'pending', target: expect.objectContaining({ fixAttemptId: FIX, headSha: 'sha1' }) }),
    ])
    expect(mocks.merge).not.toHaveBeenCalled()
    // Asking again returns the same request.
    const again = await call('POST', MERGE, {})
    expect(again.json.data.approval.id).toBe(res.json.data.approval.id)
    expect(db.table('approvals')).toHaveLength(1)
  })
})

describe('a renamed repo (verification of 90fe9156)', () => {
  const OLD_URL = 'https://github.com/acme/old-app/pull/195'

  it('only the old name connected: the old-name URL gets 409 REPO_RENAMED and the hold under the new name is never bypassed', async () => {
    // The project still has the old name in the legacy settings column; GitHub
    // redirects acme/old-app to acme/app, where another project's review held the PR.
    mocks.base.id = 4242
    mocks.base.fullName = 'Acme/App'
    db = makeFakeDb({
      project_repos: [],
      project_settings: [{ project_id: P, github_repo_url: 'https://github.com/acme/old-app' }],
      fix_attempts: [attempt({ pr_url: OLD_URL })],
      fix_reviews: [review({ id: 'rev-new', fix_attempt_id: 'fa-elsewhere', project_id: '9000000f-0000-4000-8000-0000000000cc', repo_id: 4242 })],
    })
    mocks.auth.method = 'apiKey'
    const res = await call('POST', MERGE, {})
    expect(res.status).toBe(409)
    expect(res.json.error.code).toBe('REPO_RENAMED')
    expect(res.json.error.message).toContain('acme/app')
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('a hold stored under a former name is found by GitHub repo id', async () => {
    mocks.base.id = 4242
    mocks.base.fullName = 'acme/app'
    db = makeDb({
      fix_attempts: [attempt()],
      fix_reviews: [review({ id: 'rev-old', fix_attempt_id: 'fa-elsewhere', project_id: '9000000f-0000-4000-8000-0000000000cc', repo: 'acme/old-app', pr_url: OLD_URL, repo_id: 4242 })],
    })
    const res = await call('POST', MERGE, {})
    expect(res.status).toBe(409)
    expect(res.json.error.code).toBe('REVIEW_HOLD')
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('both names connected: the old-name URL is gated and merged under the name GitHub uses now', async () => {
    mocks.base.id = 4242
    mocks.base.fullName = 'acme/app'
    db = makeFakeDb({
      project_repos: [...REPOS, { project_id: P, repo_url: 'https://github.com/acme/old-app', is_primary: false }],
      fix_attempts: [attempt({ pr_url: OLD_URL })],
      fix_reviews: [review({ fix_attempt_id: 'fa-elsewhere', project_id: '9000000f-0000-4000-8000-0000000000cc', repo_id: 4242 })],
    })
    const held = await call('POST', MERGE, {})
    expect(held.json.error.code).toBe('REVIEW_HOLD')

    db = makeFakeDb({
      project_repos: [...REPOS, { project_id: P, repo_url: 'https://github.com/acme/old-app', is_primary: false }],
      reports: [{ id: 'rep-1', title: 'The lesson page crashes' }],
      fix_attempts: [attempt({ pr_url: OLD_URL })],
      fix_reviews: [review({ verdict: 'merge', pr_url: OLD_URL, repo: 'acme/old-app', repo_id: 4242 })],
    })
    const ok = await call('POST', MERGE, {})
    expect(ok.status).toBe(200)
    expect(mocks.merge.mock.calls[0][1]).toEqual({ owner: 'acme', repo: 'app' })
  })
})

describe('a service caller (the fix-verifier\'s verified merge, ADR 0035)', () => {
  async function serviceMerge(over: Record<string, unknown> = {}) {
    const { gatedMergePullRequest } = await import('../../supabase/functions/_shared/gated-merge.ts')
    return gatedMergePullRequest(db as never, {
      projectId: P,
      token: 'gh-token',
      ref: { owner: 'acme', repo: 'app' },
      number: 195,
      fixAttemptId: FIX,
      caller: 'service',
      reason: 'verified_auto_merge',
      expectedHeadSha: 'sha1',
      // A service caller cannot override, whatever it passes.
      override: true,
      overrideReason: 'trying anyway',
      confirmPendingReview: true,
      authMethod: 'jwt',
      role: 'owner',
      merge: { mergeMethod: 'squash' },
      ...over,
    } as never)
  }

  it('never overrides a hold, even when it passes override and a console auth method', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review()] })
    const out = await serviceMerge()
    expect(out).toMatchObject({ ok: false, status: 409, code: 'REVIEW_HOLD' })
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('never merges past a pending first review', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ status: 'running', verdict: null, head_sha: null, reviewed_at: null })] })
    const out = await serviceMerge()
    expect(out).toMatchObject({ ok: false, code: 'REVIEW_PENDING' })
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('refuses without a current "merge" verdict on this exact head (fix first, stale, none)', async () => {
    for (const r of [review({ verdict: 'fix_first' }), review({ verdict: 'merge', head_sha: 'older' })]) {
      db = makeDb({ fix_attempts: [attempt()], fix_reviews: [r] })
      expect(await serviceMerge()).toMatchObject({ ok: false, code: 'REVIEW_NOT_MERGE' })
    }
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [] })
    expect(await serviceMerge()).toMatchObject({ ok: false, code: 'REVIEW_NOT_MERGE' })
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('refuses a head that moved since the check, and a call that names no head', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })] })
    mocks.head.sha = 'sha2'
    expect(await serviceMerge()).toMatchObject({ ok: false, status: 409, code: 'HEAD_MOVED' })
    mocks.head.sha = 'sha1'
    expect(await serviceMerge({ expectedHeadSha: null })).toMatchObject({ ok: false, status: 400, code: 'HEAD_REQUIRED' })
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('merges a "merge" verdict pinned to the verified head, audits it as a service merge, and records the merge commit', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })] })
    const out = await serviceMerge()
    expect(out.ok).toBe(true)
    expect(mocks.merge).toHaveBeenCalledWith('gh-token', { owner: 'acme', repo: 'app' }, 195, expect.objectContaining({ mergeMethod: 'squash', sha: 'sha1' }))
    if (out.ok) expect(out.audit).toMatchObject({ merged_by: 'service', service_reason: 'verified_auto_merge', merged_head_sha: 'sha1' })
    expect(db.table('fix_merge_gates')).toEqual([
      expect.objectContaining({ fix_attempt_id: FIX, head_sha: 'sha1', merge_sha: 'mergesha', repo: 'acme/app', pr_number: 195 }),
    ])
  })
})

describe('a service merge of a commit no CI tested (ADR 0083)', () => {
  async function serviceMerge() {
    const { gatedMergePullRequest } = await import('../../supabase/functions/_shared/gated-merge.ts')
    return gatedMergePullRequest(db as never, {
      projectId: P,
      token: 'gh-token',
      ref: { owner: 'acme', repo: 'app' },
      number: 195,
      fixAttemptId: FIX,
      caller: 'service',
      reason: 'merge_queue',
      expectedHeadSha: 'sha1',
      merge: { mergeMethod: 'squash' },
    } as never)
  }

  it('refuses when no check run or status reported on the head, and never asks GitHub to merge', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })] })
    mocks.checks.mockResolvedValue(NO_CI)
    expect(await serviceMerge()).toMatchObject({ ok: false, status: 409, code: 'NO_CI' })
    expect(mocks.checks).toHaveBeenCalledWith('gh-token', { owner: 'acme', repo: 'app' }, 'sha1')
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('merges it when the app turned on "Merge without CI"', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })], project_settings: [{ project_id: P, merge_without_ci: true }] })
    mocks.checks.mockResolvedValue(NO_CI)
    expect((await serviceMerge()).ok).toBe(true)
    expect(mocks.merge).toHaveBeenCalledTimes(1)
  })

  it('waits when the checks cannot be read; a console merge of an untested head needs an owner\'s reason (ADR 0088)', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })] })
    mocks.checks.mockResolvedValue(null)
    expect(await serviceMerge()).toMatchObject({ ok: false, code: 'GITHUB_READ_FAILED' })
    const unread = await call('POST', MERGE, {})
    expect(unread.status).toBe(502)
    expect(unread.json.error.code).toBe('GITHUB_READ_FAILED')
    expect(mocks.merge).not.toHaveBeenCalled()

    mocks.checks.mockResolvedValue(NO_CI)
    const member = await call('POST', MERGE, {})
    expect(member.status).toBe(409)
    expect(member.json.error.code).toBe('NO_CI')
    mocks.role.value = 'owner'
    const res = await call('POST', MERGE, { override: true, overrideReason: 'This repo has no CI yet' })
    expect(res.status).toBe(200)
    expect(mocks.merge).toHaveBeenCalledTimes(1)
  })

  it('refuses red or running CI for every caller; only an owner merges past red CI with a reason (ADR 0088)', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })] })
    mocks.checks.mockResolvedValue({ runs: [{ name: 'test', status: 'completed', conclusion: 'failure' }], statuses: [] })
    expect(await serviceMerge()).toMatchObject({ ok: false, status: 409, code: 'CI_FAILED' })
    mocks.auth.method = 'apiKey'
    const key = await call('POST', MERGE, {})
    expect(key.json.error.code).toBe('CI_FAILED')
    expect(db.table('approvals')).toEqual([])
    mocks.auth.method = 'jwt'
    expect((await call('POST', MERGE, {})).json.error.code).toBe('CI_FAILED')

    mocks.checks.mockResolvedValue({ runs: [{ name: 'test', status: 'in_progress', conclusion: null }], statuses: [] })
    expect((await call('POST', MERGE, {})).json.error.code).toBe('CI_PENDING')
    expect(mocks.merge).not.toHaveBeenCalled()

    mocks.checks.mockResolvedValue({ runs: [{ name: 'test', status: 'completed', conclusion: 'failure' }], statuses: [] })
    mocks.role.value = 'owner'
    const res = await call('POST', MERGE, { override: true, overrideReason: 'Flaky test, fixed upstream' })
    expect(res.status).toBe(200)
    const meta = mocks.audit.mock.calls.find((c) => c[3] === 'fix.merge' && (c[6] as { stage?: string })?.stage === 'merged')?.[6]
    expect(meta).toMatchObject({ gate_overrides: ['CI_FAILED'] })
  })
})

// ADR 0083: before, only fix-verifier's own merges checked for weakened tests;
// the merge queue, auto-decide and the trains merged a PR that deleted a test
// on the AI review and green CI alone.
describe('a service merge of a PR that weakens tests (ADR 0083)', () => {
  async function serviceMerge() {
    const { gatedMergePullRequest } = await import('../../supabase/functions/_shared/gated-merge.ts')
    return gatedMergePullRequest(db as never, {
      projectId: P,
      token: 'gh-token',
      ref: { owner: 'acme', repo: 'app' },
      number: 195,
      fixAttemptId: FIX,
      caller: 'service',
      reason: 'merge_queue',
      expectedHeadSha: 'sha1',
      merge: { mergeMethod: 'squash' },
    } as never)
  }

  it('refuses a PR that deletes a test file, and never asks GitHub to merge', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })] })
    mocks.files.mockResolvedValue({ files: [{ filename: 'src/cart.test.ts', status: 'removed', additions: 0, deletions: 40, patch: '' }], complete: true })
    const out = await serviceMerge()
    expect(out).toMatchObject({ ok: false, status: 409, code: 'TESTS_WEAKENED' })
    expect((out as { message: string }).message).toContain('src/cart.test.ts')
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('refuses a PR that changes the test runner setup', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })] })
    mocks.files.mockResolvedValue({ files: [{ filename: 'vitest.config.ts', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1,2 @@\n+exclude' }], complete: true })
    expect(await serviceMerge()).toMatchObject({ ok: false, code: 'TESTS_WEAKENED' })
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('waits when GitHub will not list the files; a console merge that deletes a test needs an owner\'s reason (ADR 0088)', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })] })
    mocks.files.mockResolvedValue(null)
    expect(await serviceMerge()).toMatchObject({ ok: false, code: 'GITHUB_READ_FAILED' })
    mocks.files.mockResolvedValue({ files: [{ filename: 'src/cart.test.ts', status: 'removed', additions: 0, deletions: 40, patch: '' }], complete: true })
    const member = await call('POST', MERGE, {})
    expect(member.status).toBe(409)
    expect(member.json.error.code).toBe('TESTS_WEAKENED')
    mocks.auth.method = 'apiKey'
    expect((await call('POST', MERGE, {})).json.error.code).toBe('TESTS_WEAKENED')
    mocks.auth.method = 'jwt'
    expect(mocks.merge).not.toHaveBeenCalled()
    mocks.role.value = 'owner'
    const res = await call('POST', MERGE, { override: true, overrideReason: 'Test moved to e2e' })
    expect(res.status).toBe(200)
    expect(mocks.merge).toHaveBeenCalledTimes(1)
  })

  it('merges a PR that only changes source', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })] })
    expect((await serviceMerge()).ok).toBe(true)
    expect(mocks.merge).toHaveBeenCalledTimes(1)
  })

  it('refuses a train member that deletes a test, and merges no train', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })] })
    mocks.files.mockResolvedValue({ files: [{ filename: 'src/cart.test.ts', status: 'removed', additions: 0, deletions: 40, patch: '' }], complete: true })
    const { gatedTrainMerge } = await import('../../supabase/functions/_shared/gated-merge.ts')
    const out = await gatedTrainMerge(db as never, {
      projectId: P,
      token: 'gh-token',
      ref: { owner: 'acme', repo: 'app' },
      trainPr: 300,
      trainHeadSha: 'trainsha',
      members: [{ prNumber: 195, fixAttemptId: FIX, headSha: 'sha1' }],
    } as never)
    expect(out).toMatchObject({ ok: false, code: 'MEMBER_REFUSED', refused: [{ prNumber: 195 }] })
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('refuses a train whose head CI failed or is still running, though something tested it, and merges it once green', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })] })
    const { gatedTrainMerge } = await import('../../supabase/functions/_shared/gated-merge.ts')
    const train = {
      projectId: P,
      token: 'gh-token',
      ref: { owner: 'acme', repo: 'app' },
      trainPr: 300,
      trainHeadSha: 'trainsha',
      members: [{ prNumber: 195, fixAttemptId: FIX, headSha: 'sha1' }],
    } as never
    mocks.checks.mockResolvedValue({ runs: [{ name: 'test', status: 'completed', conclusion: 'failure' }], statuses: [] })
    expect(await gatedTrainMerge(db as never, train)).toMatchObject({ ok: false, code: 'CI_FAILED', refused: [] })
    mocks.checks.mockResolvedValue({ runs: [{ name: 'test', status: 'in_progress', conclusion: null }], statuses: [] })
    expect(await gatedTrainMerge(db as never, train)).toMatchObject({ ok: false, code: 'CI_PENDING', refused: [] })
    expect(mocks.merge).not.toHaveBeenCalled()
    expect(mocks.checks.mock.calls.every((c) => c[2] === 'trainsha')).toBe(true)
    mocks.checks.mockResolvedValue(GREEN_CI)
    expect(await gatedTrainMerge(db as never, train)).toMatchObject({ ok: true })
    expect(mocks.merge).toHaveBeenCalledTimes(1)
    expect(mocks.merge.mock.calls[0][3]).toMatchObject({ sha: 'trainsha' })
  })
})

describe('every merge through gated-merge records the merged head for the regression watch (ADR 0035)', () => {
  it('a console merge of a fix writes merge_sha onto that head\'s row', async () => {
    db = makeDb({
      fix_attempts: [attempt()],
      fix_reviews: [review({ verdict: 'merge' })],
      fix_merge_gates: [{ id: 'g1', fix_attempt_id: FIX, project_id: P, head_sha: 'sha1', gates: [], passed: true, auto_merge_state: 'skipped', merge_sha: null, merged_at: null }],
    })
    const res = await call('POST', MERGE, {})
    expect(res.status).toBe(200)
    expect(db.table('fix_merge_gates')).toEqual([expect.objectContaining({ id: 'g1', merge_sha: 'mergesha', auto_merge_state: 'skipped' })])
    expect(db.table('fix_merge_gates')[0].merged_at).toBeTruthy()
  })

  it('records nothing when GitHub did not merge', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })] })
    mocks.merge.mockResolvedValue({ merged: false, alreadyMerged: false, message: 'conflict' })
    await call('POST', MERGE, {})
    expect(db.table('fix_merge_gates')).toEqual([])
  })
})

describe('GET /v1/admin/fixes/:id/timeline — carries the merge checks (ADR 0035)', () => {
  it('is null before the first check, the head\'s gates after', async () => {
    db = makeDb({ fix_attempts: [attempt({ commit_sha: 'sha1' })], fix_reviews: [], fix_events: [] })
    expect((await call('GET', `/v1/admin/fixes/${FIX}/timeline`)).json.data.verification).toBeNull()
    db = makeDb({
      fix_attempts: [attempt({ commit_sha: 'sha1' })],
      fix_reviews: [],
      fix_events: [],
      fix_merge_gates: [{ id: 'g1', fix_attempt_id: FIX, head_sha: 'sha1', gates: [{ id: 'ci', status: 'pending', label: 'CI is running', detail: 'x' }], passed: false, second_judge: null, auto_merge_state: 'none', auto_merge_detail: null, merged_at: null, merge_sha: null, evaluated_at: '2026-10-21T10:00:00Z' }],
    })
    const res = await call('GET', `/v1/admin/fixes/${FIX}/timeline`)
    expect(res.json.data.verification).toMatchObject({ headSha: 'sha1', passed: false, autoMerge: { state: 'none', detail: null }, regressions: [] })
    expect(res.json.data.verification.gates).toEqual([expect.objectContaining({ id: 'ci', status: 'pending' })])
  })
})

describe('the quality gate at the shared merge gate (ADR 0102)', () => {
  async function serviceMerge() {
    const { gatedMergePullRequest } = await import('../../supabase/functions/_shared/gated-merge.ts')
    return gatedMergePullRequest(db as never, {
      projectId: P,
      token: 'gh-token',
      ref: { owner: 'acme', repo: 'app' },
      number: 195,
      fixAttemptId: FIX,
      caller: 'service',
      reason: 'merge_queue',
      expectedHeadSha: 'sha1',
      merge: { mergeMethod: 'squash' },
    } as never)
  }
  const SETTINGS = [{ project_id: P, quality_gate_mode: 'block' }]
  const verdict = (v: string, reasons: string[] = []) => [{ fix_attempt_id: FIX, head_sha: 'sha1', verdict: v, reasons, approved_at: null }]

  it('a stored hold: Mushi never merges it, a console member is refused, an owner overrides with a reason (audited)', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })], project_settings: SETTINGS, fix_quality_checks: verdict('hold', ['A colour written as a hex code instead of a design token. (src/Card.tsx)']) })
    expect(await serviceMerge()).toMatchObject({ ok: false, code: 'QUALITY_HOLD' })
    const member = await call('POST', MERGE, {})
    expect(member.status).toBe(409)
    expect(member.json.error.code).toBe('QUALITY_HOLD')
    expect(member.json.error.message).toContain('hex code')
    expect(mocks.merge).not.toHaveBeenCalled()
    mocks.role.value = 'owner'
    const res = await call('POST', MERGE, { override: true, overrideReason: 'Token added in the same release' })
    expect(res.status).toBe(200)
    const meta = mocks.audit.mock.calls.find((c) => c[3] === 'fix.merge' && (c[6] as { stage?: string })?.stage === 'merged')?.[6]
    expect(meta).toMatchObject({ gate_overrides: ['QUALITY_HOLD'], override_reason: 'Token added in the same release' })
  })

  it('needs-you: Mushi waits, a person in the console is that person', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })], project_settings: SETTINGS, fix_quality_checks: verdict('needs_you', ['It changes the database (supabase/migrations/1.sql), so a person looks first, whichever model wrote it.']) })
    const out = await serviceMerge()
    expect(out).toMatchObject({ ok: false, code: 'QUALITY_NEEDS_YOU' })
    expect((out as { message: string }).message).toContain('the database')
    expect(mocks.merge).not.toHaveBeenCalled()
    expect((await call('POST', MERGE, {})).status).toBe(200)
    expect(mocks.merge).toHaveBeenCalledTimes(1)
  })

  it('a head the gate never checked: Mushi does not merge it on its own; a person\'s merge is their own review', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })], project_settings: SETTINGS, fix_quality_checks: [] })
    expect(await serviceMerge()).toMatchObject({ ok: false, code: 'QUALITY_NOT_CHECKED' })
    expect(mocks.merge).not.toHaveBeenCalled()
    expect((await call('POST', MERGE, {})).status).toBe(200)
  })

  it('warn mode shows the verdict but stops nothing', async () => {
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })], project_settings: [{ project_id: P, quality_gate_mode: 'warn' }], fix_quality_checks: verdict('hold') })
    expect(await serviceMerge()).toMatchObject({ ok: true })
  })

  it('a rolled-back release freezes the repo: Mushi merges no fix there until the revert merges', async () => {
    const freeze = { id: 'rb1', project_id: P, repo: 'acme/app', merge_sha: 'abcdef1234', revert_pr_url: 'https://github.com/acme/app/pull/77', lifted_at: null, created_at: '2026-12-04T02:00:00Z' }
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })], project_settings: SETTINGS, release_rollbacks: [freeze] })
    const out = await serviceMerge()
    expect(out).toMatchObject({ ok: false, code: 'RELEASE_FROZEN' })
    expect((out as { message: string }).message).toContain('pull/77')
    expect(mocks.merge).not.toHaveBeenCalled()
    // Another repo of the app is not frozen.
    db = makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ verdict: 'merge' })], project_settings: SETTINGS, release_rollbacks: [{ ...freeze, repo: 'acme/other' }] })
    expect(await serviceMerge()).toMatchObject({ ok: true })
  })
})

describe('the re-run route carries the experience findings (ADR 0131)', () => {
  const EXPERIENCE = { restores_flow: 'partly', new_breakdowns: ['hab'], vertical_fit: 'yes', hypothesis_tested: 'unknown', hides_useful_seam: false }

  /**
   * Like PostgREST, return fix_reviews.experience only to a select that names it: the gate's
   * columns (FIX_REVIEW_PUBLIC_COLUMNS) leave it out on purpose.
   */
  function projectExperience(fake: FakeDb): FakeDb {
    const from = fake.from.bind(fake)
    ;(fake as unknown as { from: (n: string) => unknown }).from = (n: string) => {
      const q = from(n) as unknown as Record<string, any>
      if (n !== 'fix_reviews') return q
      let cols = '*'
      const select = q.select.bind(q)
      q.select = (c?: string, o?: unknown) => {
        cols = c ?? '*'
        return select(c, o)
      }
      const then = q.then.bind(q)
      q.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
        then((res: { data: unknown }) => {
          if (cols === '*' || cols.includes('experience')) return ok(res)
          const strip = (r: unknown) => {
            if (!r || typeof r !== 'object') return r
            const { experience: _e, ...rest } = r as Row
            return rest
          }
          return ok({ ...res, data: Array.isArray(res.data) ? res.data.map(strip) : strip(res.data) })
        }, bad)
      return q
    }
    return fake
  }

  it('a review already in progress answers with its findings, not without them', async () => {
    db = projectExperience(makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ status: 'queued', experience: EXPERIENCE })] }))
    const res = await call('POST', RERUN)
    expect(res.status).toBe(409)
    expect(res.json.error.code).toBe('REVIEW_IN_PROGRESS')
    expect(res.json.data.review.experience).toMatchObject({ restores_flow: 'partly', new_breakdowns: ['hab'] })
  })

  it('a re-run keeps showing the last findings while the new review runs', async () => {
    db = projectExperience(makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ experience: EXPERIENCE })] }))
    const res = await call('POST', RERUN, { force: true })
    expect(res.status).toBe(202)
    expect(res.json.data.review).toMatchObject({ state: 'hold', rerunning: true, experience: { restores_flow: 'partly' } })
  })

  it('the merge gate never reads the column', async () => {
    db = projectExperience(makeDb({ fix_attempts: [attempt()], fix_reviews: [review({ experience: EXPERIENCE })] }))
    const res = await call('POST', MERGE, {})
    expect(res.status).toBe(409)
    expect(res.json.error.code).toBe('REVIEW_HOLD')
    expect(res.json.data.review.experience ?? null).toBeNull()
  })

  it('a database without the column still answers, with no findings', async () => {
    db = makeDb(
      { fix_attempts: [attempt()], fix_reviews: [review({ status: 'queued' })] },
      { failRead: () => null },
    )
    const from = db.from.bind(db)
    ;(db as unknown as { from: (n: string) => unknown }).from = (n: string) => {
      const q = from(n) as unknown as Record<string, any>
      if (n !== 'fix_reviews') return q
      const select = q.select.bind(q)
      q.select = (c?: string, o?: unknown) =>
        c === 'experience' ? { eq: () => ({ maybeSingle: async () => ({ data: null, error: { code: '42703', message: 'column fix_reviews.experience does not exist' } }) }) } : select(c, o)
      return q
    }
    const res = await call('POST', RERUN)
    expect(res.status).toBe(409)
    expect(res.json.error.code).toBe('REVIEW_IN_PROGRESS')
    expect(res.json.data.review.experience).toBeNull()
  })
})
