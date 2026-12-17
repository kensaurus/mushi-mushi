/**
 * FILE: approvals-diff-read.test.ts
 * PURPOSE: ADR 0132 on "Waiting for your OK": a key's merge request for a
 *          high-risk fix nobody read never leaves the person stuck.
 *            - Approving before a read answers 409 DIFF_NOT_READ with the
 *              plain reason and "Open the diff to review" (the bug's page),
 *              and the request keeps waiting, so it can be approved after the
 *              read;
 *            - after a read the approval runs the merge;
 *            - when the live gate still refuses after the claim (the stored
 *              contract said low risk, or none was stored), the row turns
 *              failed with the reason AND the next step stored on it.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-0000000000f1'
const FIX = '3000000a-0000-4000-8000-0000000000f1'
const REPORT = '2000000a-0000-4000-8000-0000000000f1'
const APPROVAL = '6000000a-0000-4000-8000-0000000000f1'
const HEAD = 'head-1'

const AGENT = '2000000a-0000-4000-8000-0000000000ac'

const state = vi.hoisted(() => ({
  user: 'user-approver',
  role: 'member',
  db: null as unknown,
  merge: vi.fn(),
  /** R4-2: what claim_person_proof answers for the approver's fresh verification. */
  proof: { ok: true, proofId: 'proof-1', method: 'mfa/webauthn' } as Record<string, unknown>,
}))
vi.mock('../../supabase/functions/_shared/person-proof-db.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), claimPersonProof: async () => state.proof }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', state.user)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { adminOrApiKey: () => pass, apiKeyAuth: pass, jwtAuth: pass, requireServiceRoleAuth: () => null }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: () => {}, reportMessage: () => {} }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = {}
  for (const l of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) noop[l] = () => {}
  noop.child = () => noop
  return { log: noop, createLogger: () => noop }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  callerProjectIds: async () => [P],
  callerCanAccessProject: async () => ({ allowed: true, role: state.role }),
}))
// The merge itself (the gate on the live diff) is fix-merge-run's; here it answers as the test says.
vi.mock('../../supabase/functions/api/routes/fix-merge-run.ts', () => ({ runFixMerge: (...a: unknown[]) => state.merge(...a) }))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const approvals = await import('../../supabase/functions/api/routes/approvals.ts')
  app = new Hono()
  approvals.registerApprovalsRoutes(app as never)
})

let db: FakeDb
function seed(expectation: Row | null, attention: Row[] = []) {
  db = makeFakeDb({
    approvals: [{
      id: APPROVAL,
      project_id: P,
      kind: 'fix_merge',
      target: { fixAttemptId: FIX, prNumber: 7, repo: 'acme/app', headSha: HEAD, mergeMethod: 'squash' },
      target_key: `fix_merge:${FIX}`,
      summary: 'Merge PR #7 in acme/app',
      requested_by_key_id: 'k1',
      requested_by_user_id: 'u1',
      requested_by_key_prefix: 'mushi_test01',
      requested_via: 'mcp',
      status: 'pending',
      approver_user_id: null,
      decided_via: null,
      reason: null,
      result: null,
      created_at: new Date(Date.now() - 60_000).toISOString(),
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      decided_at: null,
    }],
    fix_attempts: [{ id: FIX, project_id: P, report_id: REPORT, commit_sha: HEAD, combined_into: null, expectation }],
    fix_attention_events: attention,
    fix_merge_queue: [],
  })
  state.db = db
}

const approve = async (body: Record<string, unknown> = { personProof: true }) => {
  const res = await app.request(`/v1/admin/approvals/${APPROVAL}/approve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, json: (await res.json()) as Record<string, any> }
}
const HIGH = { version: 1, risk: 'high', riskAreas: ['sign-in'] }
const read: Row = { project_id: P, fix_attempt_id: FIX, source: 'console_view', actor_kind: 'person', state: null, dwell_bucket: 'lt5m', head_sha: HEAD, at: new Date().toISOString(), external_id: 'view:abcdefgh' }

beforeEach(() => {
  state.merge.mockReset().mockResolvedValue({ status: 200, body: { ok: true, data: { merged: true, sha: 'm1' } } })
  state.proof = { ok: true, proofId: 'proof-1', method: 'mfa/webauthn' }
})

describe("approving a key's merge as an AI agent's own account (ADR 0088 amendment)", () => {
  it('is refused whatever the risk, and the request keeps waiting for a person', async () => {
    const deno = (globalThis as { Deno?: unknown }).Deno
    ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => (k === 'MUSHI_AGENT_USER_IDS' ? AGENT : undefined) } }
    state.user = AGENT
    try {
      seed({ version: 1, risk: 'low', riskAreas: [] }, [read])
      const res = await approve()
      expect(res.status).toBe(403)
      expect(res.json.error).toMatchObject({ code: 'AGENT_ACCOUNT', message: "A person approves a merge; this account is an agent's. This request still waits for a person's OK." })
      expect(db.table('approvals')[0]).toMatchObject({ status: 'pending', decided_at: null })
      expect(state.merge).not.toHaveBeenCalled()
    } finally {
      state.user = 'user-approver'
      ;(globalThis as { Deno?: unknown }).Deno = deno
    }
  })
})

describe('approving a key\'s merge where only the owner merges', () => {
  it('an admin or member cannot, the owner needs the check, and the request keeps waiting', async () => {
    const low = { version: 1, risk: 'low', riskAreas: [] }
    const ownerOnly = () => {
      seed(low, [read])
      db.tables.project_settings = [{ project_id: P, owner_merges_only: true }]
    }
    ownerOnly()
    const member = await approve()
    expect([member.status, member.json.error.code]).toEqual([403, 'OWNER_MERGES'])
    state.role = 'owner'
    try {
      const unproven = await approve({})
      expect([unproven.status, unproven.json.error.code]).toEqual([403, 'PERSON_PROOF_REQUIRED'])
      expect(db.table('approvals')[0]).toMatchObject({ status: 'pending', decided_at: null })
      expect(state.merge).not.toHaveBeenCalled()
      expect((await approve()).status).toBe(200)
    } finally {
      state.role = 'member'
    }
  })
})

describe('approving a merge whose diff nobody read (ADR 0132)', () => {
  it('answers with the reason and "Open the diff to review", and the request keeps waiting', async () => {
    seed(HIGH)
    const res = await approve()
    expect(res.status).toBe(409)
    expect(res.json.error).toEqual({
      code: 'DIFF_NOT_READ',
      message: 'Open the diff and read it before merging this change: it touches sign-in. This request still waits for your OK.',
    })
    expect(res.json.data.next).toEqual({ label: 'Open the diff to review', reportId: REPORT, fixAttemptId: FIX })
    expect(res.json.data.approval.status).toBe('pending')
    expect(db.table('approvals')[0]).toMatchObject({ status: 'pending', decided_at: null })
    expect(state.merge).not.toHaveBeenCalled()
  })

  it('runs the merge once a person read the diff', async () => {
    seed(HIGH, [read])
    const res = await approve()
    expect(res.status).toBe(200)
    expect(state.merge).toHaveBeenCalledTimes(1)
    // R4-2: the approver's proof goes with the merge, so it is recorded as a verified person's.
    expect(state.merge.mock.calls[0]![2]).toMatchObject({ proof: { ok: true, proofId: 'proof-1' } })
    expect(db.table('approvals')[0]).toMatchObject({ status: 'approved', result: { merged: true } })
  })

  it('when the live gate still refuses after the claim, the row keeps the reason and the next step', async () => {
    seed({ version: 1, risk: 'medium', riskAreas: [] })
    state.merge.mockResolvedValue({
      status: 409,
      body: { ok: false, error: { code: 'DIFF_NOT_READ', message: 'Open the diff and read it before merging this change: it touches deleting data. A review on GitHub counts too.' } },
    })
    const res = await approve()
    expect(res.status).toBe(409)
    expect(db.table('approvals')[0]).toMatchObject({
      status: 'failed',
      result: {
        code: 'DIFF_NOT_READ',
        message: 'Open the diff and read it before merging this change: it touches deleting data. A review on GitHub counts too.',
        next: { label: 'Open the diff to review', reportId: REPORT, fixAttemptId: FIX },
      },
    })
  })

  it('another refusal keeps its own reason and offers no diff link', async () => {
    seed(null)
    state.merge.mockResolvedValue({ status: 409, body: { ok: false, error: { code: 'CI_FAILED', message: 'CI failed on this commit.' } } })
    await approve()
    const row = db.table('approvals')[0]!
    expect(row).toMatchObject({ status: 'failed', result: { code: 'CI_FAILED', message: 'CI failed on this commit.' } })
    expect((row.result as Record<string, unknown>).next).toBeUndefined()
  })
})

describe('R4-2: approving a high-risk merge needs the person\'s proof', () => {
  it('refuses before the one-time claim without a fresh verification; the request keeps waiting', async () => {
    seed(HIGH, [read])
    const none = await approve({})
    expect(none.status).toBe(403)
    expect(none.json.error).toMatchObject({ code: 'PERSON_PROOF_REQUIRED', reason: 'not_fresh' })
    expect(none.json.error.message).toContain('This request still waits for your OK.')
    state.proof = { ok: false, code: 'factor_new' }
    const fresh = await approve()
    expect(fresh.status).toBe(403)
    expect(fresh.json.error.reason).toBe('factor_new')
    expect(db.table('approvals')[0]).toMatchObject({ status: 'pending', decided_at: null })
    expect(state.merge).not.toHaveBeenCalled()
  })

  it('a merge that needs no read still runs without proof (recorded unverified by the merge)', async () => {
    seed({ version: 1, risk: 'low', riskAreas: [] })
    const res = await approve({})
    expect(res.status).toBe(200)
    expect(state.merge.mock.calls[0]![2]).toMatchObject({ proof: null })
  })
})
