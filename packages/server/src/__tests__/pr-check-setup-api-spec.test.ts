/**
 * Mushi check setup (GET …/pr-checks?setup=1) says once, on the project, whether an
 * API spec check (mcp-ci spec-drift) posts results, so the API contract item never
 * repeats a setup tip on every pull request (lead decision, release 8). A read
 * that fails is null, never "not set up".
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return logger
})
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: () => {} }))

type Routes = typeof import('../../supabase/functions/api/routes/pr-checks.ts')
let routes: Routes
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  routes = await import('../../supabase/functions/api/routes/pr-checks.ts')
})

const P = '10000000-0000-4000-8000-000000000001'
const NOW = new Date('2026-12-06T12:00:00Z')
const run = (started_at: string, project_id = P) => ({ id: `g-${started_at}`, project_id, gate: 'spec_drift', status: 'pass', started_at })

describe('setup: the API spec tip', () => {
  it('a spec-drift run in the last 30 days: set up', async () => {
    const db = makeFakeDb({ gate_runs: [run('2026-11-20T00:00:00Z')] })
    expect((await routes.setupFor(db as never, P, NOW)).apiSpec).toBe(true)
  })

  it('none in 30 days, or only another app\'s, or another gate: not set up', async () => {
    const db = makeFakeDb({ gate_runs: [run('2026-10-01T00:00:00Z'), run('2026-12-05T00:00:00Z', 'other'), { ...run('2026-12-05T00:00:00Z'), gate: 'api_contract' }] })
    expect((await routes.setupFor(db as never, P, NOW)).apiSpec).toBe(false)
  })

  it('a failed read is null, never "not set up"', async () => {
    const db = makeFakeDb({}, { failRead: (t) => (t === 'gate_runs' ? 'boom' : null) })
    expect((await routes.setupFor(db as never, P, NOW)).apiSpec).toBeNull()
  })
})
