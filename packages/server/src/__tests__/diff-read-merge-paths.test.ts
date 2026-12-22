/**
 * FILE: diff-read-merge-paths.test.ts
 * PURPOSE: ADR 0132 on every merge path, through the real gatedMergePullRequest
 *          and gatedTrainMerge (the two functions every merge goes through,
 *          ADR 0088). The other gates are stubbed to pass so only this one
 *          decides:
 *            - console merge (jwt, owner): refused without a read, even with
 *              an override and a reason; merges after a 1-minute view of this
 *              head or a person's GitHub review;
 *            - API key (checkOnly) is not refused here: the approving person
 *              runs the gate as themselves;
 *            - service merges (fix-verifier, merge queue) are refused the same;
 *            - a release train leaves an unread member out (blocked);
 *            - a fold PR merged from the Pull requests page needs a read per
 *              high-risk member (its own files when it has no contract) and a
 *              person's decision per held member (D22, 2026-12-10);
 *            - an unreadable attention table refuses (fail closed);
 *            - a low-risk change is untouched.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'
import { isDiffReadDetail } from '../../supabase/functions/_shared/diff-read-gate.ts'

const P = '1000000f-0000-4000-8000-0000000000bb'
const FIX = '3000000f-0000-4000-8000-0000000000bb'
const REPORT = '4000000f-0000-4000-8000-0000000000bb'
const HEAD = 'head-sha-1'

const mocks = vi.hoisted(() => ({
  files: vi.fn(),
  reviews: vi.fn(),
  details: vi.fn(),
  merge: vi.fn(),
  head: { sha: 'head-sha-1' as string | null },
}))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/safety-stops.ts', () => ({ safetyCheck: async () => ({ allowed: true }) }))
vi.mock('../../supabase/functions/_shared/github-pr-checks.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  connectedRepoRefs: async () => [{ owner: 'acme', repo: 'app' }],
  requiredChecks: async () => [],
}))
vi.mock('../../supabase/functions/_shared/github.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchPullRequest: async () => ({ number: 7, draft: false, state: 'open', merged: false, headSha: mocks.head.sha, baseRepoId: 1, baseRepoFullName: 'acme/app', baseRef: 'main' }),
  fetchPullRequestDetails: (...a: unknown[]) => mocks.details(...a),
  fetchPullRequestFiles: (...a: unknown[]) => mocks.files(...a),
  readCommitChecks: async () => ({ runs: [{ name: 'ci', status: 'completed', conclusion: 'success' }], statuses: [] }),
  commitWasTested: async () => true,
}))
vi.mock('../../supabase/functions/_shared/fix-review-db.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadReviewsForPr: async () => ({ rows: [] }),
  decidePrGate: (_found: unknown, head: string | null, _caller: unknown, attemptId: string | null) => ({
    ok: true,
    review: { state: 'merge', verdict: 'merge', headSha: head, stale: false },
    overridden: false,
    mergedBeforeReview: false,
    expectedHeadSha: head,
    attemptIds: attemptId ? [attemptId] : [],
    reviewIds: [],
  }),
}))
vi.mock('../../supabase/functions/_shared/fix-verify.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  protectedGate: () => ({ status: 'pass', detail: '' }),
}))
vi.mock('../../supabase/functions/_shared/pr-check-read.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  mushiCheckMergeRefusals: async () => [],
}))
vi.mock('../../supabase/functions/_shared/quality-gate-read.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  activeFreezes: async () => [],
  readQualityMode: async () => 'off',
}))
vi.mock('../../supabase/functions/_shared/person-changes-db.ts', () => ({ activeAskRefusal: async () => null }))
vi.mock('../../supabase/functions/_shared/fix-verify-db.ts', () => ({ recordMergedHead: async () => undefined }))
vi.mock('../../supabase/functions/_shared/fix-merge.ts', () => ({ mergeGithubPullRequest: (...a: unknown[]) => mocks.merge(...a) }))
vi.mock('../../supabase/functions/_shared/fix-attention.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchPullReviews: async (...a: unknown[]) => mocks.reviews(...a),
}))

const { gatedMergePullRequest, gatedTrainMerge } = await import('../../supabase/functions/_shared/gated-merge.ts')

let db: FakeDb
function seed(tables: Record<string, Row[]> = {}, opts?: Parameters<typeof makeFakeDb>[1]) {
  db = makeFakeDb({ project_settings: [{ project_id: P }], reports: [{ id: REPORT, title: 'The save button does nothing' }], fix_attempts: [{ id: FIX, project_id: P, report_id: REPORT, pr_number: 7, commit_sha: HEAD }], ...tables }, opts)
}

const AUTH_DIFF = { files: [{ filename: 'src/auth/session.ts', status: 'modified', additions: 3, deletions: 1, patch: '+x\n', previousFilename: null }], complete: true }
const LOW_DIFF = { files: [{ filename: 'src/components/Button.tsx', status: 'modified', additions: 3, deletions: 1, patch: '+x\n', previousFilename: null }], complete: true }

const view = (over: Row = {}): Row => ({
  project_id: P,
  fix_attempt_id: FIX,
  source: 'console_view',
  actor_kind: 'person',
  state: null,
  dwell_bucket: 'lt5m',
  head_sha: HEAD,
  at: '2026-12-08T00:00:00Z',
  external_id: 'view:abcdefgh',
  ...over,
})

/** A person's verified decision on the fix's head (R4-2, fix_verified_reads). */
const verified = (over: Row = {}): Row => ({ fix_attempt_id: FIX, project_id: P, head_sha: HEAD, proof_id: 'proof-1', user_id: 'u1', via: 'hold_fine', created_at: '2026-12-10T00:00:00Z', ...over })

const base = {
  projectId: P,
  token: 'gh-token',
  ref: { owner: 'acme', repo: 'app' },
  number: 7,
  userId: 'u1',
  merge: { mergeMethod: 'squash' as const },
}
// R4-2: the console person proved it is them (a fresh passkey); a test without it says so.
const consoleOwner = { ...base, fixAttemptId: FIX, override: false, overrideReason: null, confirmPendingReview: false, authMethod: 'jwt', role: 'owner', personVerified: true }
const apiKey = { ...consoleOwner, authMethod: 'api_key', role: null, checkOnly: true }
const service = { ...base, fixAttemptId: FIX, override: false, overrideReason: null, confirmPendingReview: false, authMethod: null, role: null, caller: 'service' as const, expectedHeadSha: HEAD }

beforeEach(() => {
  mocks.files.mockReset().mockResolvedValue(AUTH_DIFF)
  mocks.reviews.mockReset().mockResolvedValue([])
  mocks.details.mockReset().mockResolvedValue({ number: 7, body: '', htmlUrl: null, headRef: null })
  mocks.merge.mockReset().mockResolvedValue({ merged: true, alreadyMerged: false, sha: 'merge-sha' })
  mocks.head.sha = HEAD
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  seed()
})

describe('console merge (POST /v1/admin/fixes/:id/merge, Decide-for-me approvals run as a person)', () => {
  it('refuses a high-risk fix nobody read, with the next step, and never offers an override', async () => {
    const out = await gatedMergePullRequest(db as never, consoleOwner)
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.gates?.map((g) => g.code)).toEqual(['DIFF_NOT_READ'])
    expect(out.code).toBe('DIFF_NOT_READ')
    expect(out.message).toBe('Open the diff and read it before merging this change: it touches sign-in. A review on GitHub counts too.')
    expect(out.overridable).toBe(false)
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('an owner override with a reason does not get past it', async () => {
    const out = await gatedMergePullRequest(db as never, { ...consoleOwner, override: true, overrideReason: 'I trust it' })
    expect(out.ok).toBe(false)
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('merges after a person viewed this head for a minute or more', async () => {
    seed({ fix_attention_events: [view()] })
    const out = await gatedMergePullRequest(db as never, consoleOwner)
    expect(out.ok).toBe(true)
    expect(mocks.merge).toHaveBeenCalledTimes(1)
  })

  // R4-2: the read is a minute's console view, which an agent driving the owner's browser can
  // produce; the person's fresh passkey or authenticator proof it cannot.
  it('a read high-risk fix still needs the console person\'s proof; a low-risk one and a service merge do not', async () => {
    seed({ fix_attention_events: [view()] })
    const out = await gatedMergePullRequest(db as never, { ...consoleOwner, personVerified: false, personProofRefusal: 'no_factor' })
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.code).toBe('PERSON_PROOF_REQUIRED')
    expect(out.message).toBe('Add an authenticator app in Settings › Security to merge a high-risk fix. Mushi Mushi asks for it so an agent using your browser cannot decide for you.')
    expect(out.overridable).toBe(false)
    // An override does not get past it either.
    expect((await gatedMergePullRequest(db as never, { ...consoleOwner, personVerified: false, override: true, overrideReason: 'trust me' })).ok).toBe(false)
    expect(mocks.merge).not.toHaveBeenCalled()
    mocks.files.mockResolvedValue(LOW_DIFF)
    expect((await gatedMergePullRequest(db as never, { ...consoleOwner, personVerified: false })).ok).toBe(true)
    // A service merge does not ask for a console proof; it needs a verified read instead (below).
    mocks.files.mockResolvedValue(AUTH_DIFF)
    seed({ fix_attention_events: [view()], fix_verified_reads: [verified()] })
    expect((await gatedMergePullRequest(db as never, service)).ok).toBe(true)
  })

  it("a combined fix's other report, read on its own page, counts for the lead's PR (ADR 0111)", async () => {
    const MEMBER = '5000000f-0000-4000-8000-0000000000bb'
    seed({
      fix_attempts: [
        { id: FIX, project_id: P, report_id: REPORT, pr_number: 7, commit_sha: HEAD },
        { id: MEMBER, project_id: P, report_id: 'other', combined_into: FIX, commit_sha: null },
      ],
      fix_attention_events: [view({ fix_attempt_id: MEMBER })],
    })
    const out = await gatedMergePullRequest(db as never, consoleOwner)
    expect(out.ok).toBe(true)
  })

  it('a view under a minute, an automated view or a view of an older commit is not a read', async () => {
    seed({ fix_attention_events: [view({ dwell_bucket: 'lt1m' }), view({ actor_kind: 'automation', dwell_bucket: 'ge15m', external_id: 'view:b' }), view({ head_sha: 'older', external_id: 'view:c' })] })
    const out = await gatedMergePullRequest(db as never, consoleOwner)
    expect(out.ok).toBe(false)
  })

  it('merges after a person reviewed the PR on GitHub (read live, then recorded)', async () => {
    mocks.reviews.mockResolvedValue([{ id: 99, user: { login: 'kenji', type: 'User' }, state: 'APPROVED', submitted_at: '2026-12-08T00:00:00Z', commit_id: HEAD }])
    const out = await gatedMergePullRequest(db as never, consoleOwner)
    expect(out.ok).toBe(true)
    expect(db.tables.fix_attention_events?.some((r) => r.external_id === 'review:99' && r.actor_kind === 'person')).toBe(true)
  })

  it("a bot's review (Mushi's own AI review included) is not a read", async () => {
    mocks.reviews.mockResolvedValue([{ id: 98, user: { login: 'mushi-mushi-app[bot]', type: 'Bot' }, state: 'APPROVED', submitted_at: '2026-12-08T00:00:00Z', commit_id: HEAD }])
    const out = await gatedMergePullRequest(db as never, consoleOwner)
    expect(out.ok).toBe(false)
  })

  it('fails closed when the attention table cannot be read', async () => {
    seed({}, { failRead: (t) => (t === 'fix_attention_events' ? { code: '42P01', message: 'relation does not exist' } : null) })
    const out = await gatedMergePullRequest(db as never, consoleOwner)
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.code).toBe('DIFF_READ_UNAVAILABLE')
  })

  it('refuses when GitHub cannot list the files (an unread file list is high risk)', async () => {
    mocks.files.mockResolvedValue(null)
    const out = await gatedMergePullRequest(db as never, consoleOwner)
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.gates?.some((g) => g.code === 'DIFF_NOT_READ')).toBe(true)
  })

  it('leaves a low-risk change alone', async () => {
    mocks.files.mockResolvedValue(LOW_DIFF)
    const out = await gatedMergePullRequest(db as never, consoleOwner)
    expect(out.ok).toBe(true)
  })
})

describe('API key / MCP merge request (checkOnly, ADR 0088)', () => {
  it('is not refused by this gate: the approving person runs it as themselves', async () => {
    const out = await gatedMergePullRequest(db as never, apiKey)
    expect(out.ok).toBe(true)
    if (out.ok) expect(out.checkedOnly).toBe(true)
    expect(mocks.merge).not.toHaveBeenCalled()
  })
})

// R4-2 (the lead, 2026-12-10): Mushi Mushi merging on its own takes only a person's verified decision
// on the head (fix_verified_reads); a console view or a GitHub review is an attention signal only.
describe('service merges (fix-verifier verified merge, merge queue single PR)', () => {
  it('refuses an unread high-risk fix', async () => {
    const out = await gatedMergePullRequest(db as never, service)
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.code).toBe('DIFF_NOT_READ')
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('refuses a high-risk fix a person only viewed or reviewed on GitHub, with the verified-read message', async () => {
    seed({ fix_attention_events: [view({ dwell_bucket: 'ge15m' })] })
    mocks.reviews.mockResolvedValue([{ id: 99, user: { login: 'kenji', type: 'User' }, state: 'APPROVED', submitted_at: '2026-12-08T00:00:00Z', commit_id: HEAD }])
    const out = await gatedMergePullRequest(db as never, service)
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.code).toBe('DIFF_NOT_READ')
    expect(out.message).toBe('Mushi Mushi merges this change on its own only after a person verified with a passkey that they read it: it touches sign-in. Merge it yourself from the fix, or queue it with "Verify it\'s you".')
    expect(isDiffReadDetail(out.message)).toBe(true)
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('merges once a person verified a decision on this head; a verified read of an older head does not count', async () => {
    seed({ fix_verified_reads: [verified({ head_sha: 'older-head' })] })
    expect((await gatedMergePullRequest(db as never, service)).ok).toBe(false)
    seed({ fix_verified_reads: [verified()] })
    const out = await gatedMergePullRequest(db as never, service)
    expect(out.ok).toBe(true)
  })

  it('says unavailable, never merges, when the verified reads cannot be read', async () => {
    seed({}, { failRead: (t: string) => (t === 'fix_verified_reads' ? { code: 'XX000', message: 'boom' } : null) })
    const out = await gatedMergePullRequest(db as never, service)
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.code).toBe('DIFF_READ_UNAVAILABLE')
  })
})

describe('release train (merge queue, Decide for me)', () => {
  const train = { projectId: P, token: 'gh-token', ref: { owner: 'acme', repo: 'app' }, trainPr: 50, trainHeadSha: 'train-head', members: [{ fixAttemptId: FIX, prNumber: 7, headSha: HEAD }] }

  it('leaves an unread high-risk member out, blocked, so the queue does not rebuild around it', async () => {
    const out = await gatedTrainMerge(db as never, train)
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.code).toBe('MEMBER_REFUSED')
    // R4-2 (behaviour change): a train is Mushi merging on its own, so its refusal asks for a verified decision.
    expect(out.refused).toEqual([{ prNumber: 7, reason: expect.stringContaining('only after a person verified with a passkey'), blocked: true }])
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('a member only viewed is still left out: a train needs a verified decision on its head (R4-2)', async () => {
    seed({ fix_attention_events: [view()] })
    const out = await gatedTrainMerge(db as never, train)
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.refused).toEqual([{ prNumber: 7, reason: expect.stringContaining('only after a person verified'), blocked: true }])
  })

  it('merges when a person verified a decision on the head the train carries', async () => {
    seed({ fix_verified_reads: [verified()] })
    const out = await gatedTrainMerge(db as never, train)
    expect(out.ok).toBe(true)
  })
})

describe('a fold PR merged from the Pull requests page', () => {
  const personPr = { ...base, override: false, overrideReason: null, confirmPendingReview: false, authMethod: 'jwt', role: 'owner', personVerified: true }
  const foldBody = `Fold of 2 fixes\n\nMushi report: ${REPORT}\n`

  it('refuses while a high-risk member has no read, and names it', async () => {
    seed({ fix_attempts: [{ id: FIX, project_id: P, report_id: REPORT, pr_number: 7, commit_sha: HEAD, expectation: { version: 1, risk: 'high', riskAreas: ['payments'] }, created_at: '2026-12-01T00:00:00Z' }] })
    mocks.details.mockResolvedValue({ number: 60, body: foldBody, htmlUrl: null, headRef: null })
    mocks.files.mockResolvedValue(LOW_DIFF)
    const out = await gatedMergePullRequest(db as never, { ...personPr, number: 60 })
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.code).toBe('DIFF_NOT_READ')
    expect(out.message).toContain('it touches payments')
    expect(out.message).toContain(`report ${REPORT.slice(0, 8)}`)
  })

  it('R4-2: a read high-risk member still needs the person\'s proof to merge the fold from the console', async () => {
    seed({
      fix_attempts: [{ id: FIX, project_id: P, report_id: REPORT, pr_number: 7, commit_sha: HEAD, expectation: { version: 1, risk: 'high', riskAreas: ['payments'] }, created_at: '2026-12-01T00:00:00Z' }],
      fix_attention_events: [view()],
    })
    mocks.details.mockResolvedValue({ number: 60, body: foldBody, htmlUrl: null, headRef: null })
    mocks.files.mockResolvedValue(LOW_DIFF)
    const out = await gatedMergePullRequest(db as never, { ...personPr, number: 60, personVerified: false })
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.code).toBe('PERSON_PROOF_REQUIRED')
  })

  it("merges once that member's own head was read", async () => {
    seed({
      fix_attempts: [{ id: FIX, project_id: P, report_id: REPORT, pr_number: 7, commit_sha: HEAD, expectation: { version: 1, risk: 'high', riskAreas: ['payments'] }, created_at: '2026-12-01T00:00:00Z' }],
      fix_attention_events: [view()],
    })
    mocks.details.mockResolvedValue({ number: 60, body: foldBody, htmlUrl: null, headRef: null })
    mocks.files.mockResolvedValue(LOW_DIFF)
    const out = await gatedMergePullRequest(db as never, { ...personPr, number: 60 })
    expect(out.ok).toBe(true)
  })

  it("a member with no stored contract takes the fold's own diff", async () => {
    mocks.details.mockResolvedValue({ number: 60, body: foldBody, htmlUrl: null, headRef: null })
    mocks.files.mockResolvedValue(AUTH_DIFF)
    const out = await gatedMergePullRequest(db as never, { ...personPr, number: 60 })
    expect(out.ok).toBe(false)
  })

  // Review r3 P0-2: every one of the 202 held batch ships to 2026-12-10 had no stored contract.
  it("a member with no stored contract whose own files are high-risk needs its read, even in a low-risk fold", async () => {
    seed({ fix_attempts: [{ id: FIX, project_id: P, report_id: REPORT, pr_number: 7, commit_sha: HEAD, files_changed: ['package.json', 'pnpm-lock.yaml'], created_at: '2026-12-01T00:00:00Z' }] })
    mocks.details.mockResolvedValue({ number: 60, body: foldBody, htmlUrl: null, headRef: null })
    mocks.files.mockResolvedValue(LOW_DIFF)
    const out = await gatedMergePullRequest(db as never, { ...personPr, number: 60 })
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.code).toBe('DIFF_NOT_READ')
    expect(out.message).toContain('it touches dependencies')
  })

  // D22 as changed by the lead (2026-12-10): a held member merges only after a person decided it, on its head.
  describe('a held member', () => {
    const member = { id: FIX, project_id: P, report_id: REPORT, pr_number: 7, commit_sha: HEAD, files_changed: ['src/components/Button.tsx'], created_at: '2026-12-01T00:00:00Z' }
    const held = { id: 'rv-1', fix_attempt_id: FIX, project_id: P, status: 'completed', verdict: 'hold', completed_at: '2026-12-02T00:00:00Z' }
    const decision = (over: Row = {}): Row => ({ fix_attempt_id: FIX, project_id: P, outcome: 'fine', evidence: 'person_verified', head_sha: HEAD, decided_at: '2026-12-09T00:00:00Z', decided_by: 'u-1', ...over })
    const merge = async (tables: Record<string, Row[]>) => {
      seed({ fix_attempts: [member], fix_reviews: [held], ...tables })
      mocks.details.mockResolvedValue({ number: 60, body: `${foldBody}Resolved ${REPORT.slice(0, 8)}: reworded and re-tested.\n`, htmlUrl: null, headRef: null })
      mocks.files.mockResolvedValue(LOW_DIFF)
      return gatedMergePullRequest(db as never, { ...personPr, number: 60, override: true, overrideReason: 'the batch says it is resolved' })
    }

    it('is refused without a person\'s decision, a "Resolved" line and an override notwithstanding', async () => {
      const out = await merge({})
      expect(out.ok).toBe(false)
      if (out.ok) return
      expect(out.code).toBe('HOLD_NOT_DECIDED')
      expect(out.overridable).toBe(false)
      expect(out.message).toContain(`report ${REPORT.slice(0, 8)}`)
    })

    it("merges after a person's \"fine\" on its head; not on an older head, and not after \"needs a fix\"", async () => {
      expect((await merge({ fix_hold_decisions: [decision()] })).ok).toBe(true)
      expect(await merge({ fix_hold_decisions: [decision({ head_sha: 'older' })] })).toMatchObject({ ok: false, code: 'HOLD_NOT_DECIDED' })
      const needsFix = await merge({ fix_hold_decisions: [decision({ outcome: 'needs_fix' })] })
      expect(needsFix).toMatchObject({ ok: false, code: 'HOLD_NOT_DECIDED' })
      if (!needsFix.ok) expect(needsFix.message).toContain('needs a fix')
    })
  })

  it("a person's own PR that lists no Mushi fix is untouched", async () => {
    mocks.files.mockResolvedValue(AUTH_DIFF)
    const out = await gatedMergePullRequest(db as never, { ...personPr, number: 61 })
    expect(out.ok).toBe(true)
  })
})
