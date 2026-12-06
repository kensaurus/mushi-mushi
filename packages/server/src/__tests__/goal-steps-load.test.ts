/**
 * FILE: packages/server/src/__tests__/goal-steps-load.test.ts
 * PURPOSE: The goal steps' signals (ADR 0128) read only the chosen goal's tables, with
 *          server-side filters and limits; Home's SDK signal and A1-A3 pass through untouched,
 *          and a failed read throws (Home then shows no goal steps, never a wrong tick).
 */
import { describe, expect, it, vi } from 'vitest'
import { loadGoalSignals, type GoalSignalInput } from '../../supabase/functions/_shared/goal-steps-load.ts'
import type { GoalId } from '../../supabase/functions/_shared/goal-steps.ts'

type Call = { table: string; ops: unknown[][] }
type TableResult = { data: unknown; error?: { message: string } | null }

/** A chainable PostgREST stand-in: records every call and resolves to the table's rows. */
function makeDb(tables: Record<string, TableResult>) {
  const calls: Call[] = []
  const db = {
    from(table: string) {
      const rec: Call = { table, ops: [] }
      calls.push(rec)
      const result = () => {
        const r = tables[table] ?? { data: [] }
        return { data: r.data, error: r.error ?? null }
      }
      const builder: unknown = new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === 'then') return (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(result()).then(ok, bad)
            if (prop === 'maybeSingle') {
              return () => {
                rec.ops.push(['maybeSingle'])
                const r = result()
                return Promise.resolve({ data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: r.error })
              }
            }
            return (...args: unknown[]) => {
              rec.ops.push([String(prop), ...args])
              return builder
            }
          },
        },
      )
      return builder
    },
  }
  return { db: db as never, calls }
}

const T = '2026-12-07T09:00:00.000Z'
const NOW = new Date('2026-12-07T12:00:00.000Z')
const input: GoalSignalInput = { projectId: 'p1', organizationId: 'o1', userId: 'u1', keyIds: ['k1', 'k2'], sdkInstalled: true, activation: null }
const integration = vi.fn(async () => new Map([['p1', { hasGithub: true }]]))
const load = (db: never, goal: GoalId) => loadGoalSignals(db, input, goal, { integration, now: () => NOW })
const tables = (calls: Call[]) => [...new Set(calls.map((c) => c.table))].sort()

describe('loadGoalSignals', () => {
  it('pr_check reads the check mode and pr_checks, plus GitHub', async () => {
    integration.mockClear()
    const { db, calls } = makeDb({ project_settings: { data: [{ pr_check_mode: 'block' }] }, pr_checks: { data: [{ created_at: T }] } })
    const s = await load(db, 'pr_check')
    expect(tables(calls)).toEqual(['pr_checks', 'project_settings'])
    expect(integration).toHaveBeenCalledWith(db, ['p1'])
    expect(s).toMatchObject({ githubConnected: true, prCheckOn: true, prCheckBlock: true, prCheckPostedAt: T, prCheckScreens: true, sdkInstalled: true })
    const posted = calls.find((c) => c.table === 'pr_checks' && c.ops.some((o) => o[0] === 'eq' && o[1] === 'status'))!
    expect(posted.ops).toEqual(expect.arrayContaining([['eq', 'status', 'done'], ['not', 'check_run_id', 'is', null], ['limit', 1]]))
  })

  it('mode off (or no settings row) is not on', async () => {
    const { db } = makeDb({ project_settings: { data: [] }, pr_checks: { data: [] } })
    expect(await load(db, 'pr_check')).toMatchObject({ prCheckOn: false, prCheckBlock: false, prCheckPostedAt: null, prCheckScreens: false })
  })

  it('mobile reads only the native key origins', async () => {
    integration.mockClear()
    const { db, calls } = makeDb({ project_api_key_origins: { data: [{ first_seen_at: T }] } })
    const s = await load(db, 'mobile')
    expect(tables(calls)).toEqual(['project_api_key_origins'])
    expect(integration).not.toHaveBeenCalled()
    expect(s.nativeOriginAt).toBe(T)
    expect(calls[0]!.ops).toEqual(expect.arrayContaining([['eq', 'origin_kind', 'native'], ['eq', 'project_id', 'p1'], ['limit', 1]]))
  })

  it('agent reads ok MCP calls by app or by its keys, and the fix-context tools', async () => {
    const { db, calls } = makeDb({ mcp_tool_invocations: { data: [{ created_at: T }] } })
    const s = await load(db, 'agent')
    expect(tables(calls)).toEqual(['mcp_tool_invocations'])
    expect(s).toMatchObject({ mcpOkAt: T, mcpFixContextAt: T })
    expect(calls[0]!.ops).toEqual(expect.arrayContaining([['or', 'project_id.eq.p1,api_key_id.in.(k1,k2)'], ['eq', 'status', 'ok']]))
    expect(calls[1]!.ops).toEqual(expect.arrayContaining([['in', 'tool_name', ['get_fix_context', 'get_report_detail']]]))
  })

  it("self_host counts the app's, its team's and its owners' model keys, and the person's fresh, unrevoked workers", async () => {
    const row = (provider_slug: string, status = 'active') => ({ project_id: null, organization_id: 'o1', provider_slug, status, test_status: 'passed' })
    const keyRows = vi.fn(async () => ({ byProject: new Map(), byOrg: new Map([['o1', [row('openai')]]]), universalByOrg: new Map() }))
    const { db, calls } = makeDb({ work_hosts: { data: [{ last_heartbeat_at: T }] } })
    const s = await loadGoalSignals(db, input, 'self_host', { integration, keyRows: keyRows as never, now: () => NOW })
    expect(keyRows).toHaveBeenCalledWith(db, ['p1'], ['o1'])
    expect(tables(calls)).toEqual(['work_hosts'])
    expect(s).toMatchObject({ byokKey: true, workerSeenAt: T })
    // A Firecrawl key, or a revoked model key, is not a model key.
    const other = vi.fn(async () => ({ byProject: new Map([['p1', [row('firecrawl'), row('anthropic', 'revoked')]]]), byOrg: new Map(), universalByOrg: new Map() }))
    expect((await loadGoalSignals(makeDb({}).db, input, 'self_host', { integration, keyRows: other as never, now: () => NOW })).byokKey).toBe(false)
    const w = calls.find((c) => c.table === 'work_hosts')!
    expect(w.ops).toEqual(
      expect.arrayContaining([['eq', 'owner_user_id', 'u1'], ['is', 'revoked_at', null], ['gte', 'last_heartbeat_at', '2026-11-30T12:00:00.000Z']]),
    )
  })

  it('explore and web read nothing new beyond GitHub for web', async () => {
    integration.mockClear()
    const explore = makeDb({})
    await load(explore.db, 'explore')
    expect(explore.calls).toEqual([])
    expect(integration).not.toHaveBeenCalled()
    const web = makeDb({})
    expect((await load(web.db, 'web')).githubConnected).toBe(true)
    expect(web.calls).toEqual([])
  })

  it('a failed read throws instead of reading as not done', async () => {
    const { db } = makeDb({ mcp_tool_invocations: { data: null, error: { message: 'timeout' } } })
    await expect(load(db, 'agent')).rejects.toThrow(/mcp calls read failed: timeout/)
  })
})
