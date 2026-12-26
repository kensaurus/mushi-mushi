/**
 * FILE: packages/server/src/__tests__/quality-screens-routes.test.ts
 * PURPOSE: The console's branch screen scoring routes (ADR 0112):
 *          - Score this fix's screens queues a capture of its base and head,
 *            carries the presser's grant, and says why when it cannot;
 *          - an owner or admin sets how the app is served; only an owner gives
 *            the standing sign-in grant (a reason, 30 days at most), written
 *            with its audit row, and anyone allowed can revoke it at once;
 *          - no grant for an app whose test accounts are off (it would change nothing).
 *          Also here, on the same fake: POST /quality/approve refuses an AI agent's own account.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000c-0000-4000-8000-000000000001'
const USER = '2000000c-0000-4000-8000-000000000001'
const FIX = '3000000c-0000-4000-8000-000000000001'
const HEAD = 'd'.repeat(40)

const state = vi.hoisted(() => ({ db: null as unknown, role: 'owner' as string, auditDown: false, prOpen: true }))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/audit-required.ts', () => ({
  requireAudit: async (c: { json: (b: unknown, s: number) => Response }, db: FakeDb, entry: Record<string, unknown>) => {
    if (state.auditDown) return c.json({ ok: false, error: { code: 'AUDIT_UNAVAILABLE' } }, 503)
    db.table('audit_logs').push(entry)
    return null
  },
}))
vi.mock('../../supabase/functions/_shared/llm-reservations.ts', () => ({ reserveRunBudget: async () => ({ ok: true }), releaseRunBudget: async () => null, scorecardReserveUsd: () => 0.1 }))
vi.mock('../../supabase/functions/_shared/screens-capture-plan.ts', () => ({ pageVisits: async () => [] }))
vi.mock('../../supabase/functions/_shared/github.ts', () => ({
  resolveProjectGithubToken: async () => 'gh-token',
  installationIdForAttempt: async () => 1,
  fetchPullRequestDetails: async () => ({ headSha: HEAD, title: 'fix: settings', state: state.prOpen ? 'open' : 'closed', merged: false }),
  fetchPullRequestFiles: async () => ({ files: [{ filename: 'app/settings/page.tsx', patch: '' }], complete: true }),
}))
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, userCanAccessProject: async () => ({ allowed: true, role: state.role }) }
})
vi.mock('../../supabase/functions/api/viewer-gate.ts', () => ({
  denyViewerWrite: (c: { json: (b: unknown, s: number) => Response }, role: string | null) => (role === 'viewer' ? c.json({ ok: false, error: { code: 'FORBIDDEN' } }, 403) : null),
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerQualityGateRoutes } = await import('../../supabase/functions/api/routes/quality-gate.ts')
  app = new Hono()
  registerQualityGateRoutes(app as never)
})

let db: FakeDb
beforeEach(() => {
  state.role = 'owner'
  state.auditDown = false
  state.prOpen = true
  db = makeFakeDb(
    {
      fix_attempts: [{ id: FIX, project_id: P, report_id: null, agent: 'cursor', branch: 'mushi/fix-1', pr_url: 'https://github.com/acme/app/pull/7', pr_number: 7, pr_state: 'open', commit_sha: HEAD, summary: null, llm_model: null, merged_at: null, merge_commit_sha: null, merged_via_pr_number: null, merged_via_pr_url: null, repo_id: null }],
      project_settings: [{ project_id: P, screens_serve_command: 'npm run dev -- --port {port}', screens_signin_grant_until: null, screens_signin_grant_by: null, screens_signin_grant_reason: null, screens_signin_granted_at: null, ux_scorecard_viewport: null, fresh_eyes_accounts: 'mushi' }],
      ux_runs: [],
      audit_logs: [],
      fix_regressions: [],
    },
    { autoId: true },
  )
  state.db = db
})

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(path, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, json: (await res.json()) as Record<string, any> }
}

describe('POST /v1/admin/fixes/:id/quality/approve', () => {
  const approve = () => call('POST', `/v1/admin/fixes/${FIX}/quality/approve`, { headSha: HEAD })
  it("takes an owner's answer, and refuses an AI agent's own account before anything is written", async () => {
    db.tables.fix_quality_checks = [{ fix_attempt_id: FIX, project_id: P, head_sha: HEAD, verdict: 'needs_you', reasons: ['Read it first.'], approved_at: null, approved_by: null }]
    const deno = (globalThis as { Deno?: unknown }).Deno
    ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => (k === 'MUSHI_AGENT_USER_IDS' ? USER : undefined) } }
    try {
      const res = await approve()
      expect(res.status).toBe(403)
      expect(res.json.error).toMatchObject({ code: 'AGENT_ACCOUNT', message: "A person approves a fix the quality gate stopped; this account is an agent's." })
      expect(db.table('audit_logs')).toHaveLength(0)
      expect(db.table('fix_quality_checks')[0]).toMatchObject({ approved_at: null })
    } finally {
      ;(globalThis as { Deno?: unknown }).Deno = deno
    }
    expect((await approve()).status).toBe(200)
    expect(db.table('fix_quality_checks')[0]).toMatchObject({ approved_by: USER })
  })
})

describe('POST /v1/admin/fixes/:id/quality/score-screens', () => {
  it("queues this head's capture with the presser's grant, once; Score again queues another", async () => {
    const r = await call('POST', `/v1/admin/fixes/${FIX}/quality/score-screens`, {})
    expect(r.status).toBe(200)
    expect(r.json.data).toMatchObject({ queued: true, headSha: HEAD })
    expect(db.table('ux_runs')[0]).toMatchObject({ account_granted_by: USER, current_progress: { kind: 'branch_capture', sign_in: 'pressed', head_sha: HEAD } })
    expect((await call('POST', `/v1/admin/fixes/${FIX}/quality/score-screens`, {})).json.data).toMatchObject({ queued: false })
    // One that failed is not "already waiting": the same press takes the pages again.
    db.table('ux_runs').at(-1)!.status = 'failed'
    expect((await call('POST', `/v1/admin/fixes/${FIX}/quality/score-screens`, {})).json.data).toMatchObject({ queued: true })
    db.table('ux_runs')[0]!.status = 'done'
    expect((await call('POST', `/v1/admin/fixes/${FIX}/quality/score-screens`, { again: true })).json.data).toMatchObject({ queued: true })
    expect(db.table('ux_runs')).toHaveLength(3)
  })

  it('a member asks signed out; a viewer cannot; no serve command and a closed PR say why', async () => {
    state.role = 'member'
    await call('POST', `/v1/admin/fixes/${FIX}/quality/score-screens`, {})
    expect(db.table('ux_runs')[0]).toMatchObject({ account_granted_by: null, current_progress: { sign_in: null } })
    state.role = 'viewer'
    expect((await call('POST', `/v1/admin/fixes/${FIX}/quality/score-screens`, { again: true })).status).toBe(403)
    state.role = 'owner'
    db.table('project_settings')[0]!.screens_serve_command = null
    const none = await call('POST', `/v1/admin/fixes/${FIX}/quality/score-screens`, { again: true })
    expect(none.status).toBe(409)
    expect(none.json.error).toMatchObject({ code: 'NO_SERVE_COMMAND' })
    state.prOpen = false
    expect((await call('POST', `/v1/admin/fixes/${FIX}/quality/score-screens`, {})).json.error).toMatchObject({ code: 'PR_NOT_OPEN' })
  })
})

describe('PUT /v1/admin/projects/:id/screens-scoring', () => {
  it('an admin sets the serve command; only an owner gives the standing grant, with a reason, for 30 days at most', async () => {
    state.role = 'admin'
    expect((await call('PUT', `/v1/admin/projects/${P}/screens-scoring`, { serveCommand: 'pnpm dev --port {port}' })).status).toBe(200)
    expect(db.table('project_settings')[0]).toMatchObject({ screens_serve_command: 'pnpm dev --port {port}' })
    expect((await call('PUT', `/v1/admin/projects/${P}/screens-scoring`, { signInGrant: { days: 30, reason: 'hold design regressions' } })).status).toBe(403)
    state.role = 'owner'
    expect((await call('PUT', `/v1/admin/projects/${P}/screens-scoring`, { signInGrant: { days: 31, reason: 'too long' } })).status).toBe(400)
    expect((await call('PUT', `/v1/admin/projects/${P}/screens-scoring`, { signInGrant: { days: 30, reason: '' } })).status).toBe(400)
    const ok = await call('PUT', `/v1/admin/projects/${P}/screens-scoring`, { signInGrant: { days: 30, reason: 'owner 2026-12-04: hold AI fixes that make design worse' } })
    expect(ok.status).toBe(200)
    const row = db.table('project_settings')[0]!
    expect(row).toMatchObject({ screens_signin_grant_by: USER, screens_signin_grant_reason: 'owner 2026-12-04: hold AI fixes that make design worse' })
    expect(Date.parse(row.screens_signin_grant_until as string) - Date.now()).toBeGreaterThan(29 * 86_400_000)
    expect(db.table('audit_logs')[0]).toMatchObject({ resourceType: 'screens_signin_grant', metadata: { granted: true, days: 30 } })
  })

  it('revoking clears the grant with an audit row; with the audit store down nothing changes', async () => {
    db.table('project_settings')[0]!.screens_signin_grant_until = '2027-01-01T00:00:00Z'
    db.table('project_settings')[0]!.screens_signin_grant_by = USER
    state.auditDown = true
    expect((await call('PUT', `/v1/admin/projects/${P}/screens-scoring`, { signInGrant: null })).status).toBe(503)
    expect(db.table('project_settings')[0]!.screens_signin_grant_until).toBe('2027-01-01T00:00:00Z')
    state.auditDown = false
    expect((await call('PUT', `/v1/admin/projects/${P}/screens-scoring`, { signInGrant: null })).status).toBe(200)
    expect(db.table('project_settings')[0]).toMatchObject({ screens_signin_grant_until: null, screens_signin_grant_by: null })
    expect(db.table('audit_logs')[0]).toMatchObject({ metadata: { revoked: true } })
  })

  it('an app with test accounts off cannot get a grant (it would change nothing), and the read says so', async () => {
    db.table('project_settings')[0]!.fresh_eyes_accounts = 'off'
    const r = await call('PUT', `/v1/admin/projects/${P}/screens-scoring`, { signInGrant: { days: 30, reason: 'hold design regressions' } })
    expect(r.status).toBe(409)
    expect(r.json.error).toMatchObject({ code: 'TEST_ACCOUNTS_OFF' })
    expect(r.json.error.message).toContain('Test people, then Test accounts')
    expect(db.table('project_settings')[0]).toMatchObject({ screens_signin_grant_until: null })
    expect(db.table('audit_logs')).toHaveLength(0)
    expect((await call('GET', `/v1/admin/projects/${P}/quality-policy`)).json.data.screens.testAccounts).toBe(false)
    // Revoking never needs test accounts.
    expect((await call('PUT', `/v1/admin/projects/${P}/screens-scoring`, { signInGrant: null })).status).toBe(200)
    db.table('project_settings')[0]!.fresh_eyes_accounts = 'hook'
    expect((await call('GET', `/v1/admin/projects/${P}/quality-policy`)).json.data.screens.testAccounts).toBe(true)
  })

  it('the policy read shows the serve command and an active grant only', async () => {
    db.table('project_settings')[0]!.screens_signin_grant_until = '2020-01-01T00:00:00Z'
    const r = await call('GET', `/v1/admin/projects/${P}/quality-policy`)
    expect(r.json.data.screens).toMatchObject({ serveCommand: 'npm run dev -- --port {port}', signInGrant: null, grantMaxDays: 30 })
  })
})

describe('POST /v1/admin/quality/held-reverts (Keep the fix, ADR 0117)', () => {
  const H1 = '5000000a-0000-4000-8000-000000000000'
  const H2 = '5000000b-0000-4000-8000-000000000000'
  const H3 = '5000000c-0000-4000-8000-000000000000'
  it('keeps a held revert, Undo puts it back; a row not waiting, an unknown id and a viewer are refused', async () => {
    for (const [id, revert_state] of [[H1, 'needs_person'], [H2, 'pr_opened']]) {
      db.table('fix_regressions').push({ id, project_id: P, fix_attempt_id: FIX, signal: 'ci_failed_on_merge', revert_state, created_at: '2026-12-05T00:00:00Z' })
    }
    const act = async (action: string, ids: string[]) => (await call('POST', '/v1/admin/quality/held-reverts', { action, ids })).json.data.results
    expect(await act('keep', [H1, H2, H3])).toEqual([
      { id: H1, ok: true, message: 'Kept: the fix stays, and Mushi Mushi does not revert it.' },
      { id: H2, ok: false, message: 'This revert is not waiting for a person any more.' },
      { id: H3, ok: false, message: 'Revert not found.' },
    ])
    const stateOf = (id: string) => db.table('fix_regressions').find((r) => r.id === id)!.revert_state
    expect([stateOf(H1), stateOf(H2)]).toEqual(['kept', 'pr_opened'])
    expect((await act('unkeep', [H1]))[0]).toMatchObject({ ok: true })
    expect(stateOf(H1)).toBe('needs_person')
    state.role = 'viewer'
    expect((await act('keep', [H1]))[0]).toMatchObject({ ok: false, message: 'Viewers cannot decide on a revert.' })
    expect(stateOf(H1)).toBe('needs_person')
    expect((await call('POST', '/v1/admin/quality/held-reverts', { action: 'merge', ids: [H1] })).status).toBe(400)
  })
})
