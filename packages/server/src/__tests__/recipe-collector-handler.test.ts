/**
 * recipe-collector deploy-before-migration: a missing queue table or
 * claim_next_recipe_collection_job must not 500. The daily cron still
 * collects a bounded batch (master's 25 / 60 s loop), not three projects.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const collected: string[] = []
const holder = vi.hoisted(() => ({ db: null as unknown }))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ withSentry: (_n: string, h: unknown) => h, reportError: vi.fn() }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => holder.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/telemetry.ts', () => ({
  startCronRun: async () => ({ finish: async () => {}, fail: async () => {} }),
}))
vi.mock('../../supabase/functions/_shared/design-plane.ts', () => ({
  refreshRecipeSnapshot: async (_db: unknown, projectId: string) => {
    collected.push(projectId)
    return { ok: true, tokenCount: 0 }
  },
  designScanDue: async () => ({ ok: true, due: false }),
  runDesignDeviance: async () => ({ ok: true, run: { status: 'pass', score: 1 } }),
}))
vi.mock('../../supabase/functions/_shared/recipe-phase2.ts', () => ({
  collectProjectPhase2: async () => ({ gates: [] }),
  collectOrgPortfolio: async () => ({ findings: 0, resolved: 0, unknown: 0 }),
}))
const finalize = vi.hoisted(() => ({ fail: false }))
vi.mock('../../supabase/functions/_shared/llm-cost-reconcile.ts', () => ({
  GAP_ALERT_PCT: 10,
  repriceTransientInvocations: async () => {
    if (finalize.fail) throw new Error('reconcile exploded')
    return { checked: 0, priced: 0 }
  },
  reconcileLlmCosts: async () => [],
}))
vi.mock('../../supabase/functions/_shared/ops-events.ts', () => ({
  emitOpsEvent: async () => {},
}))

let handler: (req: Request) => Promise<Response>

beforeAll(async () => {
  ;({ handler } = await import('../../supabase/functions/recipe-collector/index.ts'))
})

const ids = [
  '1000000a-0000-4000-8000-000000000001',
  '1000000b-0000-4000-8000-000000000002',
  '1000000c-0000-4000-8000-000000000003',
  '1000000d-0000-4000-8000-000000000004',
]

function seedMissingQueue() {
  return makeFakeDb(
    {
      project_repos: ids.map((project_id) => ({ project_id, is_primary: true })),
      connector_bindings: [],
      connector_instances: [],
      app_recipe_snapshots: [],
      connector_snapshots: [],
      projects: ids.map((id) => ({ id, organization_id: '0000000a-0000-4000-8000-000000000000' })),
      recipe_collection_jobs: [],
    } as never,
    {
      autoId: true,
      failRead: (table) =>
        table === 'recipe_collection_jobs'
          ? { code: 'PGRST205', message: 'Could not find the table public.recipe_collection_jobs' }
          : null,
      rpcError: (fn) =>
        fn === 'claim_next_recipe_collection_job'
          ? { code: 'PGRST202', message: 'Could not find the function public.claim_next_recipe_collection_job' }
          : null,
    },
  )
}

describe('recipe-collector handler before the queue migration', () => {
  // mushi-report: 186662b9-0612-452e-a30f-4d2dce7e256a
  it('falls back to the daily project loop when the claim function is missing, and does not stop after three projects', async () => {
    collected.length = 0
    holder.db = seedMissingQueue()
    const res = await handler(new Request('https://x.test/recipe-collector', {
      method: 'POST',
      body: JSON.stringify({ trigger: 'cron' }),
    }))
    expect(res.status).toBe(200)
    const body = await res.json() as { ok: boolean; data: { collected: number; total: number } }
    expect(body.ok).toBe(true)
    expect(body.data.total).toBe(4)
    expect(body.data.collected).toBe(4)
    expect(collected).toEqual(ids)
  })

  // mushi-report: 186662b9-0612-452e-a30f-4d2dce7e256a
  it('records a failed finalize job instead of marking it done when finalize throws', async () => {
    finalize.fail = true
    const job = {
      id: '3000000a-0000-4000-8000-000000000001',
      run_date: '2026-12-22',
      kind: 'finalize',
      project_id: null,
      status: 'running',
      attempts: 2,
      max_attempts: 2,
      run_after: '2026-12-22T03:35:00Z',
      claimed_at: '2026-12-22T03:35:00Z',
      lease_until: '2026-12-22T03:40:00Z',
      started_at: '2026-12-22T03:35:00Z',
      finished_at: null,
      last_error: null,
      result: null,
      created_at: '2026-12-22T03:35:00Z',
    }
    holder.db = makeFakeDb(
      {
        recipe_collection_jobs: [
          job,
          { id: '3000000a-0000-4000-8000-000000000002', run_date: '2026-12-22', kind: 'project', project_id: ids[0], status: 'done' },
        ],
        projects: [{ id: ids[0], organization_id: '0000000a-0000-4000-8000-000000000000' }],
      } as never,
      {
        autoId: true,
        rpc: (fn) => (fn === 'claim_next_recipe_collection_job' ? [job] : null),
      },
    )
    const res = await handler(new Request('https://x.test/recipe-collector', {
      method: 'POST',
      body: JSON.stringify({ trigger: 'cron', mode: 'tick' }),
    }))
    expect(res.status).toBe(200)
    const row = (holder.db as { table: (name: string) => Array<Record<string, unknown>> }).table('recipe_collection_jobs').find((r) => r.id === job.id)
    expect(row?.status).toBe('failed')
    expect(String(row?.last_error)).toContain('reconcile exploded')
    finalize.fail = false
  })
})
