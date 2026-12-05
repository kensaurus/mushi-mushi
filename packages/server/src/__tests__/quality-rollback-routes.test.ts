/**
 * FILE: packages/server/src/__tests__/quality-rollback-routes.test.ts
 * PURPOSE: The console's "Revert this fix", "Roll back this release" and
 *          "Lift the freeze" routes (ADR 0102):
 *          - only an owner or admin, and only with a reason (role matrix);
 *          - Roll back names the merge commit the person saw, and a second
 *            request returns the first rollback without a second redeploy;
 *          - no audit row, no change: nothing reaches GitHub (ADR 0090);
 *          - a batch-merged fix that shares files with other fixes of its
 *            batch names them first, and writes nothing until confirmed.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000d-0000-4000-8000-000000000001'
const USER = '2000000d-0000-4000-8000-000000000001'
const FIX = '3000000d-0000-4000-8000-000000000001'
const FIX2 = '3000000d-0000-4000-8000-000000000002'
const TRAIN = '4000000d-0000-4000-8000-000000000001'
const MERGE = 'fedcba9876543210fedcba9876543210fedcba98'

const state = vi.hoisted(() => ({ db: null as unknown, role: 'owner' as string, calls: [] as string[] }))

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
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, userCanAccessProject: async () => ({ allowed: true, role: state.role }) }
})
const FILES: Record<number, string[]> = { 11: ['src/Card.tsx'], 12: ['src/Card.tsx', 'src/Title.tsx'] }
vi.mock('../../supabase/functions/_shared/quality-rollback-github.ts', () => ({
  liveRollbackGithub: () => ({
    token: async () => 'tok',
    defaultBranch: async () => 'main',
    prFiles: async (_t: string, _r: unknown, n: number) => FILES[n] ?? null,
    commitFiles: async () => ({ files: ['src/Card.tsx'], parent: 'a'.repeat(40) }),
    compare: async () => ({ status: 'ahead', totalCommits: 0, commitsListed: 0, files: [] }),
    openRevert: async (i: { mergeSha: string }) => {
      state.calls.push(`revert:${i.mergeSha.slice(0, 7)}`)
      return { url: 'https://github.com/acme/app/pull/99', number: 99, branch: 'mushi/revert-x' }
    },
    setBranch: async () => {
      state.calls.push('branch')
    },
    dispatch: async () => {
      state.calls.push('dispatch')
      return { url: 'https://github.com/acme/app/actions/runs/1' }
    },
  }),
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerQualityGateRoutes } = await import('../../supabase/functions/api/routes/quality-gate.ts')
  app = new Hono()
  registerQualityGateRoutes(app as never)
})

let db: FakeDb
let auditDown = false
const attempt = (id: string, n: number, over: Record<string, unknown> = {}) => ({
  id, project_id: P, report_id: null, agent: 'cursor', branch: `mushi/fix-${n}`, pr_url: `https://github.com/acme/app/pull/${n}`, pr_number: n, pr_state: 'merged', commit_sha: null,
  summary: `fix: ${n}`, llm_model: null, merged_at: '2026-12-04T00:00:00Z', merge_commit_sha: 'c'.repeat(40), merged_via_pr_number: null, merged_via_pr_url: null, repo_id: null, ...over,
})

beforeEach(() => {
  state.role = 'owner'
  state.calls = []
  auditDown = false
  db = makeFakeDb(
    {
      fix_attempts: [attempt(FIX, 11), attempt(FIX2, 12)],
      fix_regressions: [],
      fix_events: [],
      release_trains: [{ id: TRAIN, project_id: P, repo: 'acme/app', pr_number: 50, state: 'merged', merge_sha: MERGE }],
      release_rollbacks: [],
      project_settings: [{ project_id: P, rollback_workflow: '.github/workflows/deploy.yml' }],
      audit_logs: [],
    },
    {
      autoId: true,
      // migration 20261205900000: one standing rollback per release.
      partialUniques: { release_rollbacks: { keys: ['train_id'], where: (r) => r.state !== 'failed' && !r.lifted_at } },
      failWrite: (table, op) => (auditDown && table === 'audit_logs' && op === 'insert' ? { code: '57P01', message: 'down' } : null),
    },
  )
  state.db = db
})

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(path, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, json: (await res.json()) as Record<string, any> }
}
const rollback = (body: unknown) => call('POST', `/v1/admin/releases/trains/${TRAIN}/rollback`, body)
const revert = (id: string, body: unknown) => call('POST', `/v1/admin/fixes/${id}/revert`, body)
const audits = (action: string) => db.table('audit_logs').filter((a) => a.action === action)

describe('Roll back this release', () => {
  const ok = { reason: 'checkout broke after this release', mergeSha: MERGE.slice(0, 12) }

  it('role matrix: a viewer and a member are refused; an admin and an owner roll back', async () => {
    for (const role of ['viewer', 'member']) {
      state.role = role
      expect((await rollback(ok)).status, role).toBe(403)
    }
    expect(state.calls).toEqual([])
    state.role = 'admin'
    const res = await rollback(ok)
    expect(res.status).toBe(200)
    expect(state.calls).toEqual(['revert:fedcba9', 'branch', 'dispatch'])
  })

  it('needs a reason and the merge commit the person saw', async () => {
    expect((await rollback({ mergeSha: MERGE })).status).toBe(400)
    expect((await rollback({ reason: 'x', mergeSha: MERGE })).status).toBe(400)
    expect((await rollback({ reason: 'checkout broke' })).status).toBe(400)
    const moved = await rollback({ reason: 'checkout broke', mergeSha: 'abcdef1' })
    expect([moved.status, moved.json.error?.code]).toEqual([409, 'HEAD_MOVED'])
    expect(state.calls).toEqual([])
    expect(db.table('release_rollbacks')).toEqual([])
  })

  it('asked twice, the second answer is the first rollback: one row, one redeploy', async () => {
    const first = await rollback(ok)
    expect(first.json.data.deployRunUrl).toBe('https://github.com/acme/app/actions/runs/1')
    const second = await rollback(ok)
    expect(second.status).toBe(200)
    expect(second.json.data).toMatchObject({ alreadyStarted: true, revertPrUrl: 'https://github.com/acme/app/pull/99' })
    expect(state.calls.filter((c) => c === 'dispatch')).toHaveLength(1)
    expect(db.table('release_rollbacks')).toHaveLength(1)
    expect(db.table('release_rollbacks')[0]).toMatchObject({ state: 'done', train_id: TRAIN })
    expect(audits('release.rolled_back')[0]).toMatchObject({ metadata: expect.objectContaining({ reason: ok.reason, merge_sha: MERGE }) })
  })

  it('no audit row: nothing reaches GitHub and nothing is stored', async () => {
    auditDown = true
    const res = await rollback(ok)
    expect([res.status, res.json.error?.code]).toEqual([503, 'AUDIT_UNAVAILABLE'])
    expect(state.calls).toEqual([])
    expect(db.table('release_rollbacks')).toEqual([])
  })

  it('lifting the freeze is audited first: no row, the freeze stays', async () => {
    await rollback(ok)
    const id = db.table('release_rollbacks')[0]!.id as string
    auditDown = true
    const res = await call('POST', `/v1/admin/projects/${P}/release-freezes/${id}/lift`, { reason: 'revert merged by hand' })
    expect(res.status).toBe(503)
    expect(db.table('release_rollbacks')[0]!.lifted_at ?? null).toBeNull()
    auditDown = false
    expect((await call('POST', `/v1/admin/projects/${P}/release-freezes/${id}/lift`, { reason: 'revert merged by hand' })).status).toBe(200)
    expect(db.table('release_rollbacks')[0]!.lifted_at).toEqual(expect.any(String))
    // Lifted, the release may be rolled back again.
    expect((await rollback(ok)).json.data.alreadyStarted).toBeUndefined()
    expect(state.calls.filter((c) => c === 'dispatch')).toHaveLength(2)
  })
})

describe('Revert this fix', () => {
  it('role matrix: a viewer and a member are refused; an admin and an owner revert, with a reason', async () => {
    for (const role of ['viewer', 'member']) {
      state.role = role
      expect((await revert(FIX, { reason: 'broke the card' })).status, role).toBe(403)
    }
    state.role = 'admin'
    expect((await revert(FIX, {})).status).toBe(400)
    const res = await revert(FIX, { reason: 'broke the card' })
    expect(res.status).toBe(200)
    expect(res.json.data.revertPrUrl).toBe('https://github.com/acme/app/pull/99')
    expect(audits('fix.reverted')[0]).toMatchObject({ resource_id: FIX, metadata: expect.objectContaining({ reason: 'broke the card' }) })
  })

  it('no audit row: no revert PR and no regression row', async () => {
    auditDown = true
    const res = await revert(FIX, { reason: 'broke the card' })
    expect([res.status, res.json.error?.code]).toEqual([503, 'AUDIT_UNAVAILABLE'])
    expect(state.calls).toEqual([])
    expect(db.table('fix_regressions')).toEqual([])
  })

  it('a batch-merged fix names the other fix it would undo; only the exact confirmation reverts both', async () => {
    db.table('fix_attempts').splice(0, 2,
      attempt(FIX, 11, { merge_commit_sha: null, merged_via_pr_number: 70, merged_via_pr_url: 'https://github.com/acme/app/pull/70' }),
      attempt(FIX2, 12, { merge_commit_sha: null, merged_via_pr_number: 70, merged_via_pr_url: 'https://github.com/acme/app/pull/70' }),
    )
    db.table('release_trains').push({ id: 'tr70', project_id: P, repo: 'acme/app', pr_number: 70, state: 'merged', merge_sha: 'b'.repeat(40) })
    const preview = await revert(FIX, { reason: 'broke the card' })
    expect(preview.status).toBe(200)
    expect(preview.json.data).toMatchObject({ ok: false, needsConfirm: true, alsoUndoes: [{ id: FIX2, files: ['src/Card.tsx'] }] })
    expect(state.calls).toEqual([])
    expect(audits('fix.reverted')).toEqual([])
    const go = await revert(FIX, { reason: 'broke the card', alsoUndo: [FIX2] })
    expect(go.json.data.revertPrUrl).toBe('https://github.com/acme/app/pull/99')
    expect(audits('fix.reverted')[0]).toMatchObject({ metadata: expect.objectContaining({ also_undoes: [{ id: FIX2, title: 'fix: 12' }] }) })
  })
})
