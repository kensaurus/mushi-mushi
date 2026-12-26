/**
 * FILE: agent-account-merge.test.ts
 * PURPOSE: An AI agent's own account (MUSHI_AGENT_USER_IDS) signs in to the console like a person and
 *          is never one on a merge path (ADR 0088 amendment, 2026-12-17). Through the real
 *          gatedMergePullRequest and gatedTrainMerge, with the account's real shape (a jwt console
 *          session, role owner):
 *            - it merges a fix only with a `ship` verdict on the exact head;
 *            - "a person looks first", a hold, no verdict and a `ship` for an older head refuse, with
 *              an override and a reason too, and in an app whose gate mode is off;
 *            - a pull request that is no AI fix refuses (nothing said ship);
 *            - what it queued is held to the same, alone and in a train, unless a person approved the head;
 *            - an approval the account itself left never counts;
 *            - a draft it queued waits: only a person's queueing marks a draft ready;
 *            - a key's request (checkOnly) still reaches a person;
 *            - upkeep (ADR 0161) it never merges, whatever the verdict;
 *            - a person merging the same fix is unaffected.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const P = '1000000f-0000-4000-8000-0000000000ac'
const FIX = '3000000f-0000-4000-8000-0000000000ac'
const AGENT = '2000000f-0000-4000-8000-0000000000ac'
const PERSON = '2000000f-0000-4000-8000-0000000000ad'
const HEAD = 'head-sha-2'

const mocks = vi.hoisted(() => ({ merge: vi.fn(), mode: 'block', safety: [] as string[], linked: true }))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/safety-stops.ts', () => ({
  safetyCheck: async (_db: unknown, _p: string, what: string) => { mocks.safety.push(what); return { allowed: true } },
}))
vi.mock('../../supabase/functions/_shared/github-pr-checks.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), connectedRepoRefs: async () => [{ owner: 'acme', repo: 'app' }], requiredChecks: async () => [],
}))
vi.mock('../../supabase/functions/_shared/github.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  fetchPullRequest: async () => ({ number: 7, draft: false, state: 'open', merged: false, headSha: 'head-sha-2', baseRepoId: 1, baseRepoFullName: 'acme/app', baseRef: 'main' }),
  fetchPullRequestDetails: async () => ({ number: 7, body: '', htmlUrl: null, headRef: null }),
  fetchPullRequestFiles: async () => ({ files: [{ filename: 'src/components/Button.tsx', status: 'modified', additions: 3, deletions: 1, patch: '+x\n', previousFilename: null }], complete: true }),
  readCommitChecks: async () => ({ runs: [{ name: 'ci', status: 'completed', conclusion: 'success' }], statuses: [] }),
  commitWasTested: async () => true,
}))
vi.mock('../../supabase/functions/_shared/fix-review-db.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  loadReviewsForPr: async () => ({ rows: [] }),
  decidePrGate: (_f: unknown, head: string | null, _c: unknown, attemptId: string | null) => ({
    ok: true, review: { state: 'merge', verdict: 'merge', headSha: head, stale: false }, overridden: false, mergedBeforeReview: false, expectedHeadSha: head,
    attemptIds: attemptId ? [attemptId] : [], reviewIds: [],
  }),
}))
vi.mock('../../supabase/functions/_shared/pr-check-read.ts', async (orig) => ({ ...(await orig<Record<string, unknown>>()), mushiCheckMergeRefusals: async () => [] }))
// The stored verdict is read for real from the fake table; only the freeze and the app's mode are set here.
vi.mock('../../supabase/functions/_shared/quality-gate-read.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), activeFreezes: async () => [], readQualityMode: async () => mocks.mode,
}))
vi.mock('../../supabase/functions/_shared/person-changes-db.ts', () => ({ activeAskRefusal: async () => null }))
vi.mock('../../supabase/functions/_shared/fix-verify-db.ts', () => ({ recordMergedHead: async () => undefined }))
vi.mock('../../supabase/functions/_shared/fix-merge.ts', () => ({ mergeGithubPullRequest: (...a: unknown[]) => mocks.merge(...a) }))

const { processRow } = await import('../../supabase/functions/merge-queue/worker.ts')
const { gatedMergePullRequest, gatedTrainMerge } = await import('../../supabase/functions/_shared/gated-merge.ts')

let db: FakeDb
const check = (over: Row = {}): Row => ({ fix_attempt_id: FIX, project_id: P, head_sha: HEAD, verdict: 'ship', reasons: [], approved_at: null, approved_by: null, ...over })
const needsYou = (over: Row = {}): Row => check({ verdict: 'needs_you', reasons: ['It changes how refunds are added up.'], ...over })
function seed(checks: Row[], queue: Row[] = []) {
  db = makeFakeDb({
    project_settings: [{ project_id: P }],
    reports: [{ id: 'r1', title: 'The save button does nothing' }],
    fix_attempts: [{ id: FIX, project_id: P, report_id: 'r1', pr_number: 7, commit_sha: HEAD }],
    fix_quality_checks: checks,
    fix_merge_queue: queue,
  })
}

const base = { projectId: P, token: 't', ref: { owner: 'acme', repo: 'app' }, number: 7, merge: { mergeMethod: 'squash' as const }, override: false, overrideReason: null, confirmPendingReview: false }
/** The agent account's real shape: a signed-in console session that owns the project. */
const agent = { ...base, userId: AGENT, fixAttemptId: FIX, authMethod: 'jwt', role: 'owner' }
const person = { ...agent, userId: PERSON }
const queued = { ...base, userId: AGENT, fixAttemptId: FIX, authMethod: 'service', role: null, caller: 'service' as const, expectedHeadSha: HEAD }

const saved = process.env.MUSHI_AGENT_USER_IDS
beforeEach(() => {
  ;(globalThis as { Deno?: unknown }).Deno = undefined
  process.env.MUSHI_AGENT_USER_IDS = AGENT
  mocks.merge.mockReset().mockResolvedValue({ merged: true, alreadyMerged: false, sha: 'merge-sha' })
  mocks.mode = 'block'
  mocks.safety.length = 0
})
afterEach(() => {
  if (saved === undefined) delete process.env.MUSHI_AGENT_USER_IDS
  else process.env.MUSHI_AGENT_USER_IDS = saved
})

async function refusal(input: Parameters<typeof gatedMergePullRequest>[1]) {
  const out = await gatedMergePullRequest(db as never, input)
  expect(out.ok).toBe(false)
  expect(mocks.merge).not.toHaveBeenCalled()
  if (out.ok) throw new Error('merged')
  return out
}

describe("an agent account's console merge", () => {
  it('merges a fix the quality gate says to ship on this head, under the same stops as any automatic merge', async () => {
    seed([check()])
    expect((await gatedMergePullRequest(db as never, agent)).ok).toBe(true)
    expect(mocks.merge).toHaveBeenCalledTimes(1)
    expect(mocks.safety).toEqual(['merge_auto'])
  })

  it('never stands in for the person a "needs you" waits for, and says why in plain words', async () => {
    seed([needsYou()])
    const out = await refusal(agent)
    expect(out.code).toBe('AGENT_NEEDS_SHIP')
    expect(out.message).toBe("Not merged: a person looks first: It changes how refunds are added up. An AI agent's account merges only a commit the quality gate says to ship. A person merges this one.")
    expect(out.overridable).toBe(false)
  })

  it('refuses with no verdict at all, and with a ship for an older head', async () => {
    seed([])
    expect((await refusal(agent)).message).toContain('has not checked this exact commit')
    seed([check({ head_sha: 'head-sha-1' })])
    expect((await refusal(agent)).message).toContain('has not checked this exact commit')
  })

  it('refuses a held fix and cannot override it, though its role is owner', async () => {
    seed([check({ verdict: 'hold', reasons: ['It fails a test.'] })])
    const out = await refusal({ ...agent, override: true, overrideReason: 'looks fine to me', personVerified: true })
    expect(out.gates?.map((g) => g.code)).toContain('AGENT_NEEDS_SHIP')
    expect(out.overridable).toBe(false)
  })

  it('holds in an app whose quality gate is off or only warns', async () => {
    seed([])
    for (const mode of ['off', 'warn']) {
      mocks.mode = mode
      expect((await refusal(agent)).code).toBe('AGENT_NEEDS_SHIP')
    }
  })

  it('refuses a pull request that is no AI fix: nothing said ship', async () => {
    seed([check()])
    expect((await refusal({ ...agent, fixAttemptId: null, listsNoFixes: true })).message).toContain('not a fix Mushi Mushi checked')
  })

  it('refuses when the verdict cannot be read', async () => {
    db = makeFakeDb({ project_settings: [{ project_id: P }], fix_attempts: [{ id: FIX, project_id: P }] }, { failRead: (t) => (t === 'fix_quality_checks' ? { code: 'XX000', message: 'boom' } : null) })
    expect((await refusal(agent)).gates?.some((g) => g.code === 'AGENT_NEEDS_SHIP')).toBe(true)
  })

  it('a person approved this head: the person merges it, or the queue does; the agent account does not', async () => {
    seed([needsYou({ approved_at: '2026-12-17T00:00:00Z', approved_by: PERSON })])
    expect((await refusal(agent)).code).toBe('AGENT_NEEDS_SHIP')
    expect((await gatedMergePullRequest(db as never, queued)).ok).toBe(true)
  })
})

describe('what an agent account queued', () => {
  const train = { projectId: P, token: 't', ref: { owner: 'acme', repo: 'app' }, trainPr: 50, trainHeadSha: 'train-head', members: [{ fixAttemptId: FIX, prNumber: 7, headSha: HEAD }] }
  const byAgent: Row[] = [{ fix_attempt_id: FIX, queued_by: AGENT }]

  it('merges from the queue and in a train with a ship on its head', async () => {
    seed([check()], byAgent)
    expect((await gatedMergePullRequest(db as never, queued)).ok).toBe(true)
    expect((await gatedTrainMerge(db as never, train)).ok).toBe(true)
  })

  it('waits without one, in every gate mode, alone and in a train', async () => {
    for (const mode of ['block', 'warn', 'off']) {
      mocks.mode = mode
      seed([needsYou()], byAgent)
      expect((await refusal(queued)).gates?.map((g) => g.code)).toContain('AGENT_NEEDS_SHIP')
      const out = await gatedTrainMerge(db as never, train)
      expect(out).toMatchObject({ ok: false, code: 'MEMBER_REFUSED', refused: [{ prNumber: 7, blocked: true }] })
    }
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('never merges upkeep, from the console, the queue or a train, whatever the verdict', async () => {
    const upkeep = () => {
      seed([check()], byAgent)
      db.table('fix_attempts')[0]!.agent = 'upkeep'
      db.tables.skill_runs = [{ id: FIX, project_id: P, kind: 'upkeep' }]
    }
    for (const input of [agent, queued]) {
      upkeep()
      const out = await refusal(input)
      expect([out.code, out.message, out.overridable]).toEqual(['PERSON_ONLY', "Only a person sends upkeep on. An AI agent's account can close this run, drop it or open its pull request.", false])
    }
    upkeep()
    expect((await gatedTrainMerge(db as never, train)).ok).toBe(false)
    expect((await gatedMergePullRequest(db as never, { ...agent, checkOnly: true })).ok).toBe(true)
    expect((await gatedMergePullRequest(db as never, person)).ok).toBe(true)
  })

  it("the account's own approval never counts", async () => {
    seed([needsYou({ approved_at: '2026-12-17T00:00:00Z', approved_by: AGENT })], byAgent)
    await refusal(queued)
    expect((await gatedTrainMerge(db as never, train)).ok).toBe(false)
    // Nor does it release a fix Mushi or a person queued.
    await refusal({ ...queued, userId: null })
  })

  it('a draft it queued is not marked ready; a draft a person queued is', async () => {
    for (const [by, readied] of [[AGENT, 0], [PERSON, 1]] as const) {
      const ready = vi.fn(async () => ({ ok: true }))
      const row = { id: 'q1', fix_attempt_id: FIX, project_id: P, repo: 'acme/app', pr_number: 7, state: 'queued', detail: null, head_sha: null, queued_by: by, conflict_agents: 0, cursor_agent_id: null, agent_started_at: null, agent_head_sha: null }
      db = makeFakeDb({ fix_attempts: [{ id: FIX, project_id: P, pr_url: 'https://github.com/acme/app/pull/7', pr_number: 7 }], fix_merge_queue: [{ ...row }] })
      const deps = { token: async () => 't', pull: async () => ({ state: 'open', merged: false, draft: true, mergeable: true, mergeableState: 'clean', headSha: HEAD, baseRef: 'main' }), checks: async () => ({ pending: 0, failed: [] }), ready }
      expect(await processRow(db as never, row as never, deps as never)).toBe('waiting')
      expect(ready).toHaveBeenCalledTimes(readied)
    }
  })

  it('a train waits when Mushi cannot read who queued its fixes', async () => {
    db = makeFakeDb({ project_settings: [{ project_id: P }], fix_quality_checks: [check()] }, { failRead: (t) => (t === 'fix_merge_queue' ? { code: 'XX000', message: 'boom' } : null) })
    expect(await gatedTrainMerge(db as never, train)).toMatchObject({ ok: false, code: 'QUALITY_UNAVAILABLE' })
  })
})

describe('an app where only the owner merges (owner_merges_only)', () => {
  const on = (checks: Row[], queue: Row[] = []) => {
    seed(checks, queue)
    db.table('project_settings')[0]!.owner_merges_only = true
  }
  const owner = { ...person, personVerified: true }
  it('wins over a ship verdict for Mushi, an agent account, an admin, a member and a key', async () => {
    on([check()])
    for (const who of [{ ...queued, userId: null }, queued, agent, { ...person, role: 'admin', personVerified: true }, { ...person, role: 'member', personVerified: true }, { ...person, authMethod: 'api_key' }]) {
      const out = await refusal({ ...who, override: true, overrideReason: 'please' })
      expect(out).toMatchObject({ code: 'OWNER_MERGES', status: 409, overridable: false })
    }
    const train = { projectId: P, token: 't', ref: { owner: 'acme', repo: 'app' }, trainPr: 50, trainHeadSha: 'train-head', members: [{ fixAttemptId: FIX, prNumber: 7, headSha: HEAD }] }
    expect(await gatedTrainMerge(db as never, train)).toMatchObject({ ok: false, code: 'OWNER_MERGES' })
    expect(mocks.merge).not.toHaveBeenCalled()
  })
  it('the owner merges after a fresh check that it is them, and is asked for it when there is none', async () => {
    on([check()])
    expect((await refusal({ ...person, personProofRefusal: 'no_factor' })).code).toBe('PERSON_PROOF_REQUIRED')
    expect((await gatedMergePullRequest(db as never, owner)).ok).toBe(true)
  })
  it("a key's request still reaches the owner, and an unreadable rule merges nothing", async () => {
    on([check()])
    expect(await gatedMergePullRequest(db as never, { ...person, authMethod: 'api_key', checkOnly: true })).toMatchObject({ ok: true, checkedOnly: true })
    db = makeFakeDb({}, { failRead: (t) => (t === 'project_settings' ? { code: 'XX000', message: 'down' } : null) })
    expect(await refusal(owner)).toMatchObject({ code: 'OWNER_RULE_UNAVAILABLE', status: 503 })
  })
})

describe('everyone else', () => {
  it('a person merges a "needs you" fix, a fix with no verdict, and a pull request that is no fix, as before', async () => {
    seed([needsYou()])
    expect((await gatedMergePullRequest(db as never, person)).ok).toBe(true)
    seed([])
    expect((await gatedMergePullRequest(db as never, person)).ok).toBe(true)
    expect((await gatedMergePullRequest(db as never, { ...person, fixAttemptId: null, listsNoFixes: true })).ok).toBe(true)
    expect(mocks.safety).toEqual(['merge', 'merge', 'merge'])
  })

  it("a key the agent account owns still reaches a person: the request is checked, and merges nothing", async () => {
    seed([needsYou()])
    const out = await gatedMergePullRequest(db as never, { ...agent, authMethod: 'api_key', checkOnly: true })
    expect(out).toMatchObject({ ok: true, checkedOnly: true })
    expect(mocks.merge).not.toHaveBeenCalled()
    // A merge the same key says was confirmed is the agent account's own merge.
    await refusal({ ...agent, authMethod: 'api_key' })
  })
})
