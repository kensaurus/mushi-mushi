/**
 * FILE: packages/server/src/__tests__/sentry-policy-routes.test.ts
 * PURPOSE: POST /v1/admin/sentry/verdict-backfill (api/routes/sentry-policy.ts,
 *          ADR 0076): a dry run may span every project; a run that writes to
 *          Sentry must name one project (400 otherwise) and leaves an audit
 *          row on that project.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'

const P = 'a0000000-0000-4000-8000-0000000000aa'
const ME = 'c0000000-0000-4000-8000-000000000001'

const logAudit = vi.fn(async () => {})
const backfill = vi.fn(async (_db: unknown, opts: { dryRun: boolean }) => ({
  dryRun: opts.dryRun,
  items: [{ reportId: 'r1', outcome: opts.dryRun ? 'would_apply' : 'applied' }],
  foreign: [],
  next: null,
}))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', ME)
    await next()
  }
  return { jwtAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/super-admin.ts', () => ({
  requireSuperAdmin: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit }))
vi.mock('../../supabase/functions/_shared/sentry-verdict-backfill.ts', () => ({ backfillSentryVerdicts: backfill }))

let app: Hono

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const mod = await import('../../supabase/functions/api/routes/sentry-policy.ts')
  app = new Hono()
  mod.registerSentryPolicyRoutes(app as never)
})

beforeEach(() => {
  logAudit.mockClear()
  backfill.mockClear()
})

async function post(body: unknown) {
  const res = await app.request('/v1/admin/sentry/verdict-backfill', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json()) as { ok: boolean; error?: { code: string } } }
}

describe('POST /v1/admin/sentry/verdict-backfill', () => {
  it('a dry run may span every project and writes no audit row', async () => {
    const res = await post({})
    expect(res.status).toBe(200)
    expect(backfill).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ dryRun: true, projectId: undefined }))
    expect(logAudit).not.toHaveBeenCalled()
  })

  it('a real run without projectId is refused before anything runs', async () => {
    const res = await post({ dryRun: false })
    expect(res.status).toBe(400)
    expect(res.json.error?.code).toBe('BAD_REQUEST')
    expect(backfill).not.toHaveBeenCalled()
    expect(logAudit).not.toHaveBeenCalled()
  })

  it('a real run for one project writes that project an audit row with what it did', async () => {
    const res = await post({ dryRun: false, projectId: P })
    expect(res.status).toBe(200)
    expect(backfill).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ dryRun: false, projectId: P }))
    expect(logAudit).toHaveBeenCalledWith(
      expect.anything(),
      P,
      ME,
      'settings.updated',
      'sentry_verdict_backfill',
      P,
      expect.objectContaining({ applied: 1, unlinked: 0, super_admin: true }),
    )
  })
})
