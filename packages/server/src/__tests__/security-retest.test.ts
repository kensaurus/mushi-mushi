/**
 * FILE: security-retest.test.ts
 * PURPOSE: The re-test of one security finding once its fix is seen live (trigger 'fix_live',
 *          run.ts SecurityRetestScope; 2026-12-17: the merge-time re-test ran 17 minutes before
 *          the deploy, and nothing re-tested the finding after it):
 *          - it never files a report, even when the app shows a finding nobody filed yet (an
 *            insert into reports throws in these tests), and never touches another report;
 *          - still found: the report stays open, "merged, still open", with fresh evidence;
 *          - gone: the report closes as proven through the same step a full run uses;
 *          - a report with no merged fix waiting, or not of this app, is left alone before any
 *            catalog read;
 *          - its run is never "the latest scan".
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import type { TenancyCatalog, TenancyFk, TenancyPolicy, TenancyTable } from '../../supabase/functions/_shared/security-check/tenancy.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => {
    throw new Error('real getServiceClient must not be used in tests')
  },
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let run: typeof import('../../supabase/functions/_shared/security-check/run.ts')
let read: typeof import('../../supabase/functions/_shared/security-check/read.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  run = await import('../../supabase/functions/_shared/security-check/run.ts')
  read = await import('../../supabase/functions/_shared/security-check/read.ts')
})

const P = '2000000d-0000-4000-8000-000000000000'
const OTHER = '2000000e-0000-4000-8000-000000000000'
const REF = 'retestrefretestrefre'
const NOW = new Date('2026-12-17T11:30:00Z')
const GRANTS = { select: true, insert: true, update: true, delete: true }
const UID = '( SELECT auth.uid() AS uid)'
const MEMBER = `(company_id IN ( SELECT m.company_id FROM members m WHERE (m.user_id = ${UID})))`

function table(name: string, columns: string[]): TenancyTable {
  return { name, rls: true, force: false, owner: 'postgres', columns, uuidColumns: columns.filter((c) => c === 'id' || c.endsWith('_id')), grants: GRANTS, writableTenantColumns: columns.filter((c) => c.endsWith('_id')), triggerColumns: [] }
}
function fk(tbl: string, cols: string[], ref: string, refCols: string[] = ['id']): TenancyFk {
  return { table: tbl, columns: cols, refSchema: 'public', refTable: ref, refColumns: refCols, onDelete: 'c' }
}
function pol(tbl: string, name: string, cmd: string, qual: string | null, withCheck: string | null = null): TenancyPolicy {
  return { table: tbl, name, roles: ['authenticated'], cmd, qual, withCheck }
}

/** Three tenant tables under companies. `cross` adds a key that can point into another company; `composite` keeps it with a tenant key beside it. */
function catalog(opts: { cross: boolean; composite?: boolean; unindexed?: boolean }): TenancyCatalog {
  const tables = [table('companies', ['id', 'owner_id', 'name']), table('invoices', ['id', 'company_id', 'number', 'customer_id']), table('customers', ['id', 'company_id', 'email']), table('notes', ['id', 'company_id', 'body'])]
  const fks = [fk('invoices', ['company_id'], 'companies'), fk('customers', ['company_id'], 'companies'), fk('notes', ['company_id'], 'companies')]
  if (opts.cross) fks.push(fk('invoices', ['customer_id'], 'customers'))
  // Validated, MATCH SIMPLE on NOT NULL columns: it holds every row (tenantKeyCovers).
  if (opts.composite) fks.push({ ...fk('invoices', ['company_id', 'customer_id'], 'customers', ['company_id', 'id']), matchType: 's', validated: true, notNull: ['company_id', 'customer_id'] })
  return {
    tables,
    fks,
    leading: tables.map((t) => ({ table: t.name, columns: t.name === 'companies' || (opts.unindexed && t.name === 'notes') ? ['id'] : ['id', 'company_id'] })),
    uniques: [],
    policies: ['invoices', 'customers', 'notes'].flatMap((t) => [pol(t, `${t}_read`, 'SELECT', MEMBER), pol(t, `${t}_write`, 'ALL', MEMBER, MEMBER)]),
    metadataPolicies: [],
    metadataFunctions: [],
    loginRoles: [{ name: 'postgres', bypassRls: true, super: false }, { name: 'authenticator', bypassRls: false, super: false }],
  }
}

function runDeps(cat: TenancyCatalog) {
  const reads = { sql: 0 }
  return {
    reads,
    deps: {
      now: () => NOW,
      resolvePat: async () => 'sbp_test_token',
      mcpFor: () => ({
        async sql<T>(q: string) {
          reads.sql++
          if (q.includes(') as tenancy')) return [{ tenancy: cat }] as T[]
          return [] as T[]
        },
        async tool(name: string) {
          if (name === 'get_advisors') return { status: 200, text: '{"lints":[]}', error: null }
          return { status: 403, text: null, error: 'not allowed' }
        },
      }),
      readSecret: async () => null,
      probeFetch: async () => new Response('[]', { status: 200 }),
      fetchText: async () => null,
    },
  }
}

function seedDb() {
  return makeFakeDb(
    {
      project_settings: [{ project_id: P, supabase_project_ref: REF, crawler_base_url: null }],
      security_check_settings: [{ project_id: P, overrides: { tenancy: { column: 'company_id', root: 'companies', confirmed: true } }, live_tests: false }],
      security_check_runs: [],
      app_recipe_snapshots: [],
      site_watches: [],
      reports: [],
      projects: [{ id: P, name: 'pilot', organization_id: 'o1', created_at: '2026-01-01' }],
    } as never,
    { autoId: true },
  )
}

/** The fake database, with any insert or upsert into reports refused. */
function noFiling(db: ReturnType<typeof seedDb>) {
  return new Proxy(db, {
    get(target, prop, recv) {
      if (prop !== 'from') return Reflect.get(target, prop, recv)
      return (name: string) => {
        const q = target.from(name)
        if (name !== 'reports') return q
        return new Proxy(q, {
          get(t, p, r) {
            if (p === 'insert' || p === 'upsert') return () => { throw new Error('a re-test filed a report') }
            return Reflect.get(t, p, r)
          },
        })
      }
    },
  })
}

type Report = Record<string, unknown> & { id: string; status: string; environment: { securityCheck: { ruleId: string } } }
const reportsOf = (db: ReturnType<typeof seedDb>) => db.tables.reports as Report[]
const ruleReport = (db: ReturnType<typeof seedDb>, rule: string) => reportsOf(db).find((r) => r.environment.securityCheck.ruleId === rule)!

/** A full run files the cross-tenant key and the missing index; the key's fix then merges (ADR 0129: the report stays open). */
async function filedAndMerged() {
  const db = seedDb()
  await run.runSecurityCheck(db as never, P, runDeps(catalog({ cross: true, unindexed: true })).deps as never, 'manual')
  const fkReport = ruleReport(db, 'tenant_fk_cross')
  fkReport.status = 'fixing'
  fkReport.custom_metadata = { merged_fix: { at: '2026-12-17T10:58:49Z', prUrl: 'https://github.com/acme/app/pull/772', attemptId: 'a1', via: 'merge' } }
  return { db, fkReport, indexReport: ruleReport(db, 'tenant_no_index') }
}

describe('a security fix re-tested once it is live', () => {
  it('still found: the report stays open as "merged, still open", and a finding nobody filed is not filed', async () => {
    const { db, fkReport, indexReport } = await filedAndMerged()
    const before = reportsOf(db).length
    const indexBefore = JSON.stringify(indexReport)
    // The app now also shows a finding with no report: a full run would file it.
    const cat = catalog({ cross: true, unindexed: true })
    cat.uniques = [{ table: 'customers', columns: ['email'], types: ['text'], generated: false } as never]
    const s = await run.runSecurityCheck(noFiling(db) as never, P, runDeps(cat).deps as never, 'fix_live', { reportId: fkReport.id })
    expect(s.status).toBe('done')
    expect(s.filed).toBe(0)
    expect(s.mergedStillOpen).toBe(1)
    expect(s.findings.map((f) => [f.ruleId, f.state])).toEqual([['tenant_fk_cross', 'merged_still_open']])
    expect(reportsOf(db)).toHaveLength(before)
    expect(fkReport.status).toBe('fixing')
    expect((fkReport.custom_metadata as { security_check?: { live?: string } }).security_check?.live).toBe('still_open')
    expect(JSON.stringify(indexReport)).toBe(indexBefore)
    // The same app read by a full run would file that finding: the guard is what stopped it.
    const full = await run.runSecurityCheck(noFiling(db) as never, P, runDeps(cat).deps as never, 'manual')
    expect(full.status).toBe('error')
    expect(full.warnings.join(' ')).toContain('filed a report')
  })

  it('gone: the report closes as proven, through the same step as a full run, and nothing else changes', async () => {
    const { db, fkReport, indexReport } = await filedAndMerged()
    const before = reportsOf(db).length
    const indexBefore = JSON.stringify(indexReport)
    // The fix: a composite tenant key beside the old one (the rule fix of the same day), and the index is still missing.
    const s = await run.runSecurityCheck(noFiling(db) as never, P, runDeps(catalog({ cross: true, composite: true, unindexed: true })).deps as never, 'fix_live', { reportId: fkReport.id })
    expect(s.closed.map((c) => c.reportId)).toEqual([fkReport.id])
    expect(fkReport.status).toBe('verified')
    expect((fkReport.custom_metadata as { resolution?: { kind?: string } }).resolution?.kind).toBe('security_recheck')
    expect(reportsOf(db)).toHaveLength(before)
    expect(JSON.stringify(indexReport)).toBe(indexBefore)
  })

  it('leaves a report with no merged fix, or of another app, before reading the app at all', async () => {
    const { db, indexReport } = await filedAndMerged()
    const r1 = runDeps(catalog({ cross: false }))
    const s1 = await run.runSecurityCheck(noFiling(db) as never, P, r1.deps as never, 'fix_live', { reportId: indexReport.id })
    expect(s1.sentence).toContain('Nothing to re-test')
    expect(indexReport.status).toBe('classified')
    const s2 = await run.runSecurityCheck(noFiling(db) as never, OTHER, r1.deps as never, 'fix_live', { reportId: indexReport.id })
    expect(s2.sentence).toContain('Nothing to re-test')
    expect(r1.reads.sql).toBe(0)
  })

  it('needs its report, and only a fix_live run has one', async () => {
    const db = seedDb()
    const { deps } = runDeps(catalog({ cross: false }))
    await expect(run.runSecurityCheck(db as never, P, deps as never, 'fix_live')).rejects.toThrow(/needs its report/)
    await expect(run.runSecurityCheck(db as never, P, deps as never, 'manual', { reportId: 'x' })).rejects.toThrow(/needs its report/)
  })

  it('the writer it uses can update its one report and nothing else', () => {
    const db = seedDb()
    const w = run.reportUpdatesOnly(db as never, 'r1') as unknown as { from: (t: string) => Record<string, unknown> }
    expect(() => w.from('security_check_runs')).toThrow(/only its report/)
    expect(Object.keys(w.from('reports'))).toEqual(['update'])
  })

  it('its run is never "the latest scan"', async () => {
    const { db, fkReport } = await filedAndMerged()
    const full = await read.latestSecurityRun(db as never, P, NOW)
    await run.runSecurityCheck(db as never, P, runDeps(catalog({ cross: true, unindexed: true })).deps as never, 'fix_live', { reportId: fkReport.id })
    const latest = await read.latestSecurityRun(db as never, P, NOW)
    expect((db.tables.security_check_runs as Array<{ trigger: string }>).map((r) => r.trigger)).toEqual(['manual', 'fix_live'])
    expect(latest?.id).toBe(full?.id)
  })
})
