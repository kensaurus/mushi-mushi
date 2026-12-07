/**
 * FILE: setup-signals-sdk-heartbeat.test.ts
 * PURPOSE: The "Install the SDK" setup step is done only on an SDK-key
 *          check-in. A test or site-audit report (which carry a platform), a
 *          repo-scan observation or an MCP key's calls marked lets-talk and
 *          mushi-demo "4/4 setup" while the switcher said "SDK not seen yet"
 *          (2026-10-26), which hid Home's checklist and its Fix it.
 */
import { describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})

const { loadProjectSetupSignals } = await import('../../supabase/functions/_shared/setup-signals.ts')

const P = '1000000f-0000-4000-8000-000000000000'
const now = new Date().toISOString()

function seed(keys: Array<Record<string, unknown>>) {
  return makeFakeDb({
    project_api_keys: keys,
    reports: [{ id: 'r1', project_id: P, environment: { platform: 'web' }, created_at: now }],
    project_sdk_observations: [{ project_id: P, sdk_package: '@mushi-mushi/web', sdk_version: '1.33.1', source: 'repo_scan' }],
  })
}

describe('loadProjectSetupSignals hasSdk', () => {
  it('is false with reports, an observation and an MCP key heartbeat but no SDK-key check-in', async () => {
    const db = seed([
      { project_id: P, is_active: true, scopes: ['report:write'], last_seen_at: null },
      { project_id: P, is_active: true, scopes: ['report:write', 'mcp:read'], last_seen_at: now },
    ])
    const sig = (await loadProjectSetupSignals(db as never, [P])).get(P)!
    expect(sig.hasKey).toBe(true)
    expect(sig.heartbeat).toBeNull()
    expect(sig.hasSdk).toBe(false)
  })

  it('is true once an SDK key checks in', async () => {
    const db = seed([{ project_id: P, is_active: true, scopes: ['report:write'], last_seen_at: now }])
    const sig = (await loadProjectSetupSignals(db as never, [P])).get(P)!
    expect(sig.hasSdk).toBe(true)
    expect(sig.heartbeat?.last_seen_at).toBe(now)
  })
})

// MB-089 (lead 2026-12-07): the setup checklist reads the keys once, the revoked ones with the rest,
// and takes the project rows it already has. A database before 20261208120000 (no revoked_seen_at)
// loses only the revoked-key line.
describe('loadProjectSetupSignals: one keys read, the project rows passed in', () => {
  vi.stubGlobal('Deno', { env: { get: () => undefined } })
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
  const keys = () => [
    { project_id: P, is_active: true, scopes: ['report:write'], last_seen_at: ago(3_600_000), label: 'Web' },
    { project_id: P, is_active: false, scopes: ['report:write'], last_seen_at: ago(9_000_000), revoked_seen_at: ago(60_000), label: 'Old' },
  ]
  function track(db: ReturnType<typeof seed>, missing?: string) {
    const tables: string[] = []
    const from = db.from.bind(db)
    vi.spyOn(db, 'from').mockImplementation((table: string) => {
      tables.push(table)
      const q = from(table) as unknown as { select: (c: string, o?: unknown) => unknown }
      const select = q.select.bind(q)
      if (missing) q.select = (c: string, o?: unknown) => (c.includes(missing) ? from('__missing__').select(c, o) : select(c, o))
      return q as never
    })
    return tables
  }

  it('reads project_api_keys once and the project rows not at all when given, with the same signals', async () => {
    const db = seed(keys())
    ;(db.tables as Record<string, unknown[]>).projects = [{ id: P, organization_id: null, owner_id: 'u1' }]
    const tables = track(db)
    const sig = (await loadProjectSetupSignals(db as never, [P], { projects: [{ id: P, organization_id: null, owner_id: 'u1' }] })).get(P)!
    expect(tables.filter((t) => t === 'project_api_keys')).toHaveLength(1)
    expect(tables.filter((t) => t === 'projects')).toHaveLength(0)
    expect(sig.hasKey).toBe(true)
    expect(sig.heartbeat?.key_label).toBe('Web')
    expect(sig.revokedKeySeenAt).not.toBeNull()
  })

  it('a database without revoked_seen_at keeps every other signal', async () => {
    const db = makeFakeDb(
      { project_api_keys: keys(), projects: [{ id: P, organization_id: null, owner_id: 'u1' }] },
      { failRead: (t) => (t === '__missing__' ? { code: '42703', message: 'column revoked_seen_at does not exist' } : null) },
    )
    track(db as never, 'revoked_seen_at')
    const sig = (await loadProjectSetupSignals(db as never, [P])).get(P)!
    expect(sig.hasKey).toBe(true)
    expect(sig.heartbeat?.key_label).toBe('Web')
    expect(sig.revokedKeySeenAt).toBeNull()
  })
})
