/**
 * FILE: soc2-evidence-controls.test.ts
 * PURPOSE: The evidence collector labels each control with the SOC 2
 *          criterion it actually measures, and CC6.1 checks policies as well
 *          as the RLS flag (readiness review 2026-12-02).
 *   - retention is C1.2 (was CC6.7), DSAR lag is P5.1 (was CC8.1), and the
 *     integration probe ratio carries no A1 id (was A1.2);
 *   - RLS off is a fail. RLS on with no policy passes as server-only when no
 *     client role (anon/authenticated) holds a table privilege, and warns
 *     when one does: decided from the catalogue, no hand-kept allowlist;
 *   - until the policy-aware function is deployed, CC6.1 says so (warn), it
 *     never reads as a pass;
 *   - stored rows are not rewritten: readers map an old id onto its new id,
 *     so an old row and a new row form one history per control.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/telemetry.ts', () => ({
  startCronRun: async () => ({ finish: async () => {}, fail: async () => {} }),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ withSentry: (_n: string, h: unknown) => h, reportError: () => {} }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))

const { collectControlsForProject } = await import('../../supabase/functions/soc2-evidence/index.ts')
const { canonicalSoc2Control, latestEvidenceByControl, SOC2_CONTROL } = await import('../../supabase/functions/_shared/soc2-controls.ts')

const P = '44444444-4444-4444-8444-444444444444'
let coverage: Array<{ table_name: string; rls_enabled: boolean; policy_count?: number; client_privileges?: string[] }>
let policyFnMissing = false

const makeDb = (): FakeDb =>
  makeFakeDb(
    { project_retention_policies: [], audit_logs: [], data_subject_requests: [], integration_health_history: [] },
    {
      rpc: (fn) => (fn === 'mushi_rls_policy_coverage_snapshot' || fn === 'mushi_rls_coverage_snapshot' ? coverage : null),
      rpcError: (fn) => (policyFnMissing && fn === 'mushi_rls_policy_coverage_snapshot' ? { code: 'PGRST202', message: 'function not found' } : null),
    },
  )

beforeEach(() => {
  policyFnMissing = false
  coverage = [
    { table_name: 'reports', rls_enabled: true, policy_count: 3, client_privileges: ['authenticated:SELECT'] },
    { table_name: 'audit_logs', rls_enabled: true, policy_count: 1, client_privileges: ['authenticated:SELECT'] },
  ]
})

const byControl = async () => Object.fromEntries((await collectControlsForProject(makeDb() as never, P)).map((r) => [r.control, r]))

describe('SOC 2 evidence control ids', () => {
  it('writes C1.2, CC6.1, CC7.2, P5.1 and INTEGRATIONS, and none of the retired ids', async () => {
    const controls = Object.keys(await byControl()).sort()
    expect(controls).toEqual(['C1.2', 'CC6.1', 'CC7.2', 'INTEGRATIONS', 'P5.1'])
    expect(controls.some((c) => c !== canonicalSoc2Control(c))).toBe(false)
    expect(SOC2_CONTROL.disposal).toBe('C1.2')
    expect(['CC6.7', 'CC8.1', 'A1.2'].map(canonicalSoc2Control)).toEqual(['C1.2', 'P5.1', 'INTEGRATIONS'])
  })

  it('reads an old row and a new row as one control, newest first', () => {
    const latest = latestEvidenceByControl([
      { project_id: P, control: 'CC6.7', status: 'warn', generated_at: '2026-12-01T04:30:00Z' },
      { project_id: P, control: 'C1.2', status: 'pass', generated_at: '2026-12-02T04:30:00Z' },
      { project_id: P, control: 'CC8.1', status: 'fail', generated_at: '2026-12-01T04:30:00Z' },
    ])
    expect(latest.map((r) => r.control).sort()).toEqual(['C1.2', 'P5.1'])
    expect(latest.find((r) => r.control === 'C1.2')).toMatchObject({ status: 'pass' })
    expect(latest.find((r) => r.control === 'P5.1')).toMatchObject({ status: 'fail', generated_at: '2026-12-01T04:30:00Z' })
  })

  it('names every check in plain words: no table or policy jargon, no long dash', async () => {
    const names = Object.values(await byControl()).map((r) => r.control_label)
    expect(new Set(names).size).toBe(5)
    for (const name of names) expect(name).not.toMatch(/—|_|\bRLS\b|\bprobe|\bpolicy\b|data subject|retention/i)
  })

  it('says the integration ratio is not Mushi uptime', async () => {
    expect((await byControl()).INTEGRATIONS.control_label).toMatch(/not Mushi Mushi uptime/)
  })
})

describe('CC6.1 RLS coverage', () => {
  it('passes when a client-reachable table has a policy', async () => {
    expect((await byControl())['CC6.1']).toMatchObject({
      status: 'pass',
      payload: { tables_client_grant_without_policy: [], tables_server_only: [], policies_measured: true },
    })
  })

  it('passes a server-only table: RLS on, no policy, no client privilege', async () => {
    coverage.push({ table_name: 'server_only_cache', rls_enabled: true, policy_count: 0, client_privileges: [] })
    const cc61 = (await byControl())['CC6.1']
    expect(cc61).toMatchObject({
      status: 'pass',
      payload: {
        tables_server_only: [{ table: 'server_only_cache', reason: 'server-only: no client access' }],
        tables_client_grant_without_policy: [],
      },
    })
    expect(cc61.payload).not.toHaveProperty('note')
  })

  it('warns when a client role holds a privilege on an RLS-on table with no policy', async () => {
    coverage.push({ table_name: 'granted_cache', rls_enabled: true, policy_count: 0, client_privileges: ['authenticated:SELECT', 'authenticated:DELETE'] })
    coverage.push({ table_name: 'server_only_cache', rls_enabled: true, policy_count: 0, client_privileges: [] })
    expect((await byControl())['CC6.1']).toMatchObject({
      status: 'warn',
      payload: {
        tables_client_grant_without_policy: [{ table: 'granted_cache', client_privileges: ['authenticated:SELECT', 'authenticated:DELETE'] }],
        tables_server_only: [{ table: 'server_only_cache' }],
        tables_without_rls: [],
      },
    })
  })

  it('warns on a client TRUNCATE alone: it ignores RLS', async () => {
    coverage.push({ table_name: 'truncatable_cache', rls_enabled: true, policy_count: 0, client_privileges: ['anon:TRUNCATE'] })
    expect((await byControl())['CC6.1']).toMatchObject({
      status: 'warn',
      payload: { tables_client_grant_without_policy: [{ table: 'truncatable_cache', client_privileges: ['anon:TRUNCATE'] }] },
    })
  })

  it('warns on a client MAINTAIN alone: it allows LOCK TABLE in any mode', async () => {
    coverage.push({ table_name: 'lockable_cache', rls_enabled: true, policy_count: 0, client_privileges: ['authenticated:MAINTAIN'] })
    expect((await byControl())['CC6.1']).toMatchObject({
      status: 'warn',
      payload: { tables_client_grant_without_policy: [{ table: 'lockable_cache', client_privileges: ['authenticated:MAINTAIN'] }] },
    })
  })

  it('never reads an unmeasured client grant as server-only', async () => {
    coverage.push({ table_name: 'unknown_cache', rls_enabled: true, policy_count: 0 })
    expect((await byControl())['CC6.1']).toMatchObject({
      status: 'warn',
      payload: { tables_client_grant_without_policy: [{ table: 'unknown_cache', client_privileges: null }], tables_server_only: [] },
    })
  })

  it('fails on a table without RLS, whatever its policies', async () => {
    coverage.push({ table_name: 'open_table', rls_enabled: false, policy_count: 0 })
    expect((await byControl())['CC6.1']).toMatchObject({ status: 'fail', payload: { tables_without_rls: ['open_table'] } })
  })

  it('warns, never passes, while only the flag-only snapshot is deployed', async () => {
    policyFnMissing = true
    coverage = coverage.map(({ table_name, rls_enabled }) => ({ table_name, rls_enabled }))
    expect((await byControl())['CC6.1']).toMatchObject({ status: 'warn', payload: { policies_measured: false } })
  })
})
