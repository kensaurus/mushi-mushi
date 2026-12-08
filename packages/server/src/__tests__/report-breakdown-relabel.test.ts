/**
 * "Not how it broke?" (ADR 0133): a person corrects a report's breakdown through
 * PATCH /v1/admin/reports/:id `{ breakdown: { primary, secondary?, reason? } }`. The person's
 * label is kept as the source, the change is kept as a relabel (a calibration label), and it is
 * audited. Stage 2 and Signals never overwrite it (experience-writeback personSetBreakdown).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { personSetBreakdown } from '../../supabase/functions/_shared/experience-writeback.ts'

const P = '1000000e-0000-4000-8000-000000000002'
const REPORT = '2000000e-0000-4000-8000-000000000002'
const USER = '3000000e-0000-4000-8000-000000000002'

let db: FakeDb
const audits: unknown[][] = []
const auth = vi.hoisted(() => ({ method: 'jwt' }))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', auth.method)
    c.set('projectId', P)
    c.set('isOrgScopedKey', false)
    await next()
  }
  return { jwtAuth: pass, adminOrApiKey: () => pass, apiKeyAuth: pass }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async (...args: unknown[]) => { audits.push(args) } }))

let app: Hono

beforeAll(async () => {
  ;(globalThis as { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno = {
    env: { get: (k: string) => (k === 'SUPABASE_URL' ? 'https://x.supabase.co' : k === 'SUPABASE_SERVICE_ROLE_KEY' ? 'srk' : undefined) },
  }
  const { registerReportsRoutes } = await import('../../supabase/functions/api/routes/reports.ts')
  app = new Hono()
  registerReportsRoutes(app as never)
})

beforeEach(() => {
  audits.length = 0
  auth.method = 'jwt'
  db = makeFakeDb({
    projects: [{ id: P, name: 'App', owner_id: USER }],
    reports: [
      {
        id: REPORT, project_id: P, source: 'widget', status: 'classified', reporter_token_hash: 'rk1_person', custom_metadata: {},
        created_at: '2026-12-01T00:00:00Z', eb_primary: 'exp', eb_secondary: null,
        experience: { version: 'ebt-v1', source: 'stage2', intent: 'save', journey_stage: null, reversibility: null, harmed: [], relation: null, confidence: 0.9, evidence: ['said saved'], layer_trace: [], p_raw: 0.96, p_method: 'self_report', p: null },
      },
    ],
  })
  db.rpc = (fn: string, args?: Record<string, unknown>) => {
    const owner = fn === 'project_access_role' && db.table('projects').some((p) => p.id === args?.p_project_id && p.owner_id === args?.p_user_id)
    const rpcResult = { data: owner ? 'owner' : null, error: null }
    const pending = Promise.resolve(rpcResult) as Promise<typeof rpcResult> & { maybeSingle: () => Promise<typeof rpcResult> }
    pending.maybeSingle = () => Promise.resolve(rpcResult)
    return pending as never
  }
})

async function patch(body: unknown) {
  const res = await app.request(`/v1/admin/reports/${REPORT}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, json: (await res.json()) as { ok: boolean; error?: { code: string; message: string } } }
}
const row = () => db.table('reports').find((r) => r.id === REPORT)! as Record<string, unknown>

describe('a person corrects how it broke', () => {
  it('sets the codes, makes the person the source, keeps a relabel and audits it', async () => {
    const res = await patch({ breakdown: { primary: 'mis', secondary: 'reg', reason: 'the total on the receipt is wrong' } })
    expect(res.status).toBe(200)
    expect(row().eb_primary).toBe('mis')
    expect(row().eb_secondary).toBe('reg')
    const exp = row().experience as Record<string, unknown>
    expect(exp.source).toBe('person')
    expect(exp.intent).toBe('save')
    expect(exp.relabels).toEqual([
      expect.objectContaining({ from: 'exp', to: 'mis', by: 'person', reason: 'the total on the receipt is wrong', from_p_raw: 0.96 }),
    ])
    expect(personSetBreakdown(exp)).toBe(true)
    expect(audits).toContainEqual([expect.anything(), P, USER, 'report.breakdown_relabelled', 'report', REPORT, {
      from: 'exp', to: 'mis', secondary: 'reg', reason: 'the total on the receipt is wrong',
    }])
    // The status was not touched.
    expect(row().status).toBe('classified')
  })

  it('a second correction appends', async () => {
    await patch({ breakdown: { primary: 'mis' } })
    await patch({ breakdown: { primary: 'reg', reason: 'it reverted' } })
    expect((row().experience as { relabels: Array<{ from: string; to: string }> }).relabels.map((r) => `${r.from}>${r.to}`)).toEqual(['exp>mis', 'mis>reg'])
  })

  it("an API key (an agent, MCP) cannot write a person's label", async () => {
    auth.method = 'apiKey'
    const res = await patch({ breakdown: { primary: 'mis' } })
    expect(res.status).toBe(403)
    expect(res.json.error?.code).toBe('PERSON_ONLY')
    expect(row().eb_primary).toBe('exp')
    expect((row().experience as { source: string }).source).toBe('stage2')
    expect(audits).toHaveLength(0)
  })

  it('refuses an unknown code, a long reason, and changes nothing', async () => {
    for (const breakdown of [{ primary: 'crash' }, { primary: 'mis', reason: 'x'.repeat(201) }, 'mis', { primary: 'mis', secondary: 'none' }]) {
      const res = await patch({ breakdown })
      expect(res.status).toBe(400)
      expect(res.json.error?.code).toBe('VALIDATION_ERROR')
    }
    expect(row().eb_primary).toBe('exp')
    expect(audits).toHaveLength(0)
  })
})
