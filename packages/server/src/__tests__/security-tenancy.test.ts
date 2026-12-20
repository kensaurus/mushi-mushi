/**
 * FILE: security-tenancy.test.ts
 * PURPOSE: The tenancy check (ADR 0095 amendment 2026-12-16, _shared/security-check/tenancy.ts) on
 *          made-up catalogs shaped like SQL_TENANCY_CATALOG's answer:
 *          - the model: the tenant column most tables point at one root with, a tie is no model,
 *            too few tables is no model, a confirmed choice wins, a scope limits the tables;
 *          - each rule fires on its case and stays quiet on the false positives the pilot found
 *            on live catalogs (service-role-only policies, app_metadata roles, public slices,
 *            USING (false), a text number unique by construction, dedup keys, public slugs,
 *            expression indexes, audit tables, child rows reached through a parent, triggers
 *            that set the tenant column, write policies that check the key);
 *          - the runner: a detected model lists findings as proposed and files none; a confirmed
 *            one files them (person_only, except the plain index); a changed model closes none;
 *            parseOverrides keeps the choice for every writer.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { parseOverrides } from '../../supabase/functions/_shared/security-check/check.ts'
import {
  appMetadataOnly,
  detectTenancyModel,
  evaluateTenancy,
  ownCalls,
  serviceRoleOnly,
  tenantKeyCovers,
  tenantNoun,
  type TenancyCatalog,
  type TenancyFk,
  type TenancyPolicy,
  type TenancyTable,
} from '../../supabase/functions/_shared/security-check/tenancy.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => {
    throw new Error('real getServiceClient must not be used in tests')
  },
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let run: typeof import('../../supabase/functions/_shared/security-check/run.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  run = await import('../../supabase/functions/_shared/security-check/run.ts')
})

// ── Fixtures ─────────────────────────────────────────────────────────────────

const GRANTS = { select: true, insert: true, update: true, delete: true }

function table(name: string, columns: string[], over: Partial<TenancyTable> = {}): TenancyTable {
  return { name, rls: true, force: false, owner: 'postgres', columns, uuidColumns: columns.filter((c) => c === 'id' || c.endsWith('_id')), grants: GRANTS, writableTenantColumns: columns.filter((c) => c.endsWith('_id')), triggerColumns: [], ...over }
}
function fk(tbl: string, col: string, ref: string, over: Partial<TenancyFk> = {}): TenancyFk {
  return { table: tbl, columns: [col], refSchema: 'public', refTable: ref, refColumns: ['id'], onDelete: 'c', ...over }
}
function pol(tbl: string, name: string, cmd: string, qual: string | null, withCheck: string | null = null, roles = ['authenticated']): TenancyPolicy {
  return { table: tbl, name, roles, cmd, qual, withCheck }
}
const UID = '( SELECT auth.uid() AS uid)'
const MEMBER = `(company_id IN ( SELECT m.company_id FROM members m WHERE (m.user_id = ${UID})))`

/** Three tenant tables under companies, each scoped by membership, with indexes and root keys. */
function base(): TenancyCatalog {
  const tables = [
    table('companies', ['id', 'owner_id', 'name']),
    table('invoices', ['id', 'company_id', 'number', 'customer_id']),
    table('customers', ['id', 'company_id', 'email']),
    table('notes', ['id', 'company_id', 'body']),
  ]
  return {
    tables,
    fks: [fk('invoices', 'company_id', 'companies'), fk('customers', 'company_id', 'companies'), fk('notes', 'company_id', 'companies')],
    leading: tables.map((t) => ({ table: t.name, columns: t.name === 'companies' ? ['id'] : ['id', 'company_id'] })),
    uniques: [],
    policies: ['invoices', 'customers', 'notes'].flatMap((t) => [pol(t, `${t}_read`, 'SELECT', MEMBER), pol(t, `${t}_write`, 'ALL', MEMBER, MEMBER)]),
    metadataPolicies: [],
    metadataFunctions: [],
    loginRoles: [{ name: 'postgres', bypassRls: true, super: false }, { name: 'authenticator', bypassRls: false, super: false }],
  }
}
const CTX = { existingKeys: new Set<string>(), advisorLints: new Set<string>() }

function judge(cat: TenancyCatalog) {
  const det = detectTenancyModel(cat, null)
  expect(det.model).not.toBeNull()
  return evaluateTenancy(cat, det.model!, CTX)
}
const rules = (cat: TenancyCatalog) => judge(cat).findings.map((f) => f.ruleId)

// ── The model ────────────────────────────────────────────────────────────────

describe('detectTenancyModel', () => {
  it('picks the column most tables point at one root with, and names the root owner', () => {
    const det = detectTenancyModel(base(), null)
    expect(det.model).toMatchObject({ column: 'company_id', root: 'companies', rootOwner: 'owner_id', source: 'detected' })
    expect(det.model!.tables).toEqual(['customers', 'invoices', 'notes'])
  })

  it('is no model below three tables, or on a tie, and says why', () => {
    const few = base()
    few.fks = few.fks.slice(0, 2)
    expect(detectTenancyModel(few, null).model).toBeNull()
    const tie = base()
    tie.tables.push(table('teams', ['id']), ...['a', 'b', 'c'].map((n) => table(n, ['id', 'team_id'])))
    tie.fks.push(...['a', 'b', 'c'].map((n) => fk(n, 'team_id', 'teams')))
    const d = detectTenancyModel(tie, null)
    expect(d.model).toBeNull()
    expect(d.reason).toContain('company_id')
    expect(d.reason).toContain('team_id')
  })

  it('a confirmed choice wins; "no tenants" is no model; a scope keeps another app out', () => {
    expect(detectTenancyModel(base(), { column: 'company_id', root: 'companies', confirmed: true })!.model!.source).toBe('confirmed')
    expect(detectTenancyModel(base(), { none: true }).model).toBeNull()
    expect(detectTenancyModel(base(), null, new Set(['companies', 'invoices'])).model).toBeNull()
  })

  it('records the root\'s own tenant as the parent (projects under organizations)', () => {
    const cat = base()
    cat.tables[0] = table('companies', ['id', 'owner_id', 'organization_id'])
    cat.tables.push(table('organizations', ['id']))
    cat.fks.push(fk('companies', 'organization_id', 'organizations'))
    expect(detectTenancyModel(cat, null).model!.parent).toEqual({ column: 'organization_id', root: 'organizations' })
  })

  it('names one tenant without the shared app prefix', () => {
    expect(tenantNoun({ root: 'yen_yen_workspaces', tables: ['yen_yen_bills', 'yen_yen_tags'] })).toBe('workspace')
    expect(tenantNoun({ root: 'companies', tables: ['invoices'] })).toBe('company')
  })
})

// ── Rules ────────────────────────────────────────────────────────────────────

describe('evaluateTenancy', () => {
  it('a clean catalog files nothing and marks every rule passed', () => {
    const { findings, summary } = judge(base())
    expect(findings).toEqual([])
    expect(summary.marks.every((m) => m.bad === 0)).toBe(true)
  })

  it('a policy that checks neither the tenant nor the owner is a finding; personal columns make it high', () => {
    const cat = base()
    cat.policies.push(pol('customers', 'any_signed_in', 'SELECT', "(auth.role() = 'authenticated'::text)"))
    const f = judge(cat).findings.find((x) => x.ruleId === 'tenant_policy_unscoped')!
    expect(f.target).toEqual({ kind: 'table', name: 'customers' })
    expect(f.severity).toBe('high')
    expect(f.facts.sensitiveColumns).toEqual(['email'])
  })

  it('pilot false positives stay quiet: service role only, app_metadata role, public slice, USING (false)', () => {
    const cat = base()
    cat.policies.push(
      pol('notes', 'service role full access', 'ALL', "(( SELECT auth.role() AS role) = 'service_role'::text)", "(( SELECT auth.role() AS role) = 'service_role'::text)", ['public']),
      pol('notes', 'super admin read all', 'SELECT', "(((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text) = 'super_admin'::text)", null, ['public']),
      pol('invoices', 'public_read', 'SELECT', "(visibility = 'public'::text)", null, ['anon', 'authenticated']),
      pol('invoices', 'no_delete', 'DELETE', 'false'),
    )
    const { findings, summary } = judge(cat)
    expect(findings).toEqual([])
    expect(summary.facts.roleGated).toEqual(['notes.super admin read all'])
    expect(summary.facts.publicSlices).toEqual(['invoices.public_read'])
  })

  it('a policy calling a function of the app\'s own is not judged, and the owner pins a row', () => {
    const cat = base()
    cat.policies.push(pol('notes', 'admin', 'SELECT', 'private.is_admin()'), pol('notes', 'mine', 'SELECT', `(user_id = ${UID})`))
    cat.tables[3] = table('notes', ['id', 'company_id', 'user_id', 'body'])
    const { findings, summary } = judge(cat)
    expect(findings).toEqual([])
    expect(summary.facts.notJudged).toEqual(['notes.admin'])
  })

  it('USING (true) on a tenant table is a finding unless the policy_* rules already filed it', () => {
    const cat = base()
    cat.policies.push(pol('notes', 'open', 'SELECT', 'true', null, ['anon']))
    expect(rules(cat)).toEqual(['tenant_policy_unscoped'])
    const det = detectTenancyModel(cat, null)
    const taken = evaluateTenancy(cat, det.model!, { ...CTX, existingKeys: new Set(['security_check:policy_public_read_user_data:table:notes']) })
    expect(taken.findings).toEqual([])
  })

  it('a write that binds the owner but not the tenant is one grouped finding with a restrictive draft', () => {
    const cat = base()
    cat.tables[3] = table('notes', ['id', 'company_id', 'user_id', 'body'])
    cat.policies = cat.policies.filter((p) => p.table !== 'notes')
    cat.policies.push(pol('notes', 'own_insert', 'INSERT', null, `(user_id = ${UID})`), pol('notes', 'own_read', 'SELECT', `(user_id = ${UID})`))
    const f = judge(cat).findings.find((x) => x.ruleId === 'tenant_write_unbound')!
    expect(f.target).toEqual({ kind: 'tenancy', name: 'write_unbound' })
    expect(f.facts.targets).toEqual(['notes'])
    expect(f.migration).toContain('as restrictive for insert to authenticated')
    expect(f.migration).toContain('owner_id = (select auth.uid())')
  })

  it('no write finding when the client cannot set the column, or a trigger sets it', () => {
    const cat = base()
    cat.tables[3] = table('notes', ['id', 'company_id', 'user_id'], { writableTenantColumns: [] })
    cat.policies.push(pol('notes', 'own_insert', 'INSERT', null, `(user_id = ${UID})`))
    expect(rules(cat)).not.toContain('tenant_write_unbound')
    cat.tables[3] = table('notes', ['id', 'company_id', 'user_id'], { triggerColumns: ['company_id'] })
    expect(rules(cat)).not.toContain('tenant_write_unbound')
  })

  it('user_metadata: a policy or a tenant/role key is a finding; a sign-up source or a name is not', () => {
    const cat = base()
    cat.metadataFunctions = [{ schema: 'public', name: 'funnel', keys: ['signup_source', 'full_name'] }]
    expect(rules(cat)).toEqual([])
    cat.metadataFunctions.push({ schema: 'public', name: 'on_signup', keys: ['org_id'] })
    expect(judge(cat).findings[0]!.facts.targets).toEqual(['function public.on_signup (org_id)'])
    const adv = base()
    adv.metadataPolicies = [{ table: 'notes', name: 'by_meta' }]
    expect(rules(adv)).toEqual(['tenant_user_metadata'])
    const det = detectTenancyModel(adv, null)
    expect(evaluateTenancy(adv, det.model!, { ...CTX, advisorLints: new Set(['rls_references_user_metadata']) }).findings).toEqual([])
  })

  it('a global unique key a person types is a finding; generated, built, made and public keys are not', () => {
    const cat = base()
    cat.uniques = [{ table: 'customers', name: 'customers_email_key', partial: false, columns: ['email'], types: ['text'], generated: false }]
    expect(rules(cat)).toEqual(['tenant_unique_global'])
    const quiet = base()
    quiet.uniques = [
      { table: 'invoices', name: 'n1', partial: false, columns: ['number'], types: ['character varying'], generated: false },
      { table: 'invoices', name: 'n2', partial: false, columns: ['number'], types: ['bigint'], generated: true },
      { table: 'notes', name: 'n3', partial: false, columns: ['event_name', 'dedup_key'], types: ['text', 'text'], generated: false },
      { table: 'invoices', name: 'n4', partial: false, columns: ['customer_id'], types: ['uuid'], generated: false },
    ]
    quiet.fks.push(fk('invoices', 'customer_id', 'customers', { columns: ['customer_id'] }))
    quiet.policies.push(pol('invoices', 'invoices_extra', 'INSERT', null, `(${MEMBER} AND (customer_id IN (SELECT c.id FROM customers c)))`))
    expect(rules(quiet)).toEqual([])
    const pub = base()
    pub.uniques = [{ table: 'notes', name: 'slug', partial: false, columns: ['slug'], types: ['text'], generated: false }]
    pub.tables[3] = table('notes', ['id', 'company_id', 'slug'])
    pub.policies.push(pol('notes', 'public_read', 'SELECT', "(visibility = 'public'::text)", null, ['anon']))
    expect(rules(pub)).toEqual([])
  })

  it('a foreign key between tenant tables without the tenant crosses; a trigger or a policy check keeps it in', () => {
    const cat = base()
    cat.fks.push(fk('invoices', 'customer_id', 'customers'))
    expect(judge(cat).findings.find((f) => f.ruleId === 'tenant_fk_cross')!.facts.targets).toEqual(['invoices.customer_id → customers'])
    const trig = base()
    trig.fks.push(fk('invoices', 'customer_id', 'customers'))
    trig.tables[1] = { ...trig.tables[1]!, triggerColumns: ['company_id'] }
    expect(rules(trig)).not.toContain('tenant_fk_cross')
    const checked = base()
    checked.fks.push(fk('invoices', 'customer_id', 'customers'))
    checked.policies.push(pol('invoices', 'check_customer', 'INSERT', null, '(customer_id IN (SELECT c.id FROM customers c WHERE (c.company_id = invoices.company_id)))'))
    expect(rules(checked)).not.toContain('tenant_fk_cross')
  })

  describe('an old single-column key kept beside a composite tenant key', () => {
    /** invoices (company_id, customer_id) → customers (company_id, id), validated, MATCH SIMPLE, both columns NOT NULL. */
    const composite = (over: Partial<TenancyFk> = {}): TenancyFk => ({ table: 'invoices', columns: ['company_id', 'customer_id'], refSchema: 'public', refTable: 'customers', refColumns: ['company_id', 'id'], onDelete: 'a', matchType: 's', validated: true, notNull: ['company_id', 'customer_id'], ...over })
    const withKeys = (...extra: TenancyFk[]) => {
      const c = base()
      c.tables[2] = table('customers', ['id', 'company_id', 'email', 'account_id'])
      c.fks.push(fk('invoices', 'customer_id', 'customers'), ...extra)
      return c
    }
    const crossing = (c: TenancyCatalog) => judge(c).findings.find((f) => f.ruleId === 'tenant_fk_cross')?.facts.targets ?? []
    const OLD = ['invoices.customer_id → customers']

    it('is not filed when the composite is validated and its tenant column cannot be NULL (or it is MATCH FULL)', () => {
      expect(crossing(withKeys(composite()))).toEqual([])
      expect(crossing(withKeys(composite({ matchType: 'f', notNull: ['customer_id'] })))).toEqual([])
    })

    it('is filed when the composite points customer_id at another parent column', () => {
      expect(crossing(withKeys(composite({ refColumns: ['company_id', 'legacy_id'] })))).toEqual(OLD)
    })

    it('(a) is filed when the composite maps the tenant column to a parent column that is not the tenant', () => {
      expect(crossing(withKeys(composite({ refColumns: ['account_id', 'id'] })))).toEqual(OLD)
    })

    it('(b) is filed when the composite is MATCH SIMPLE on a nullable tenant column: a NULL company_id skips the check', () => {
      expect(crossing(withKeys(composite({ notNull: ['customer_id'] })))).toEqual(OLD)
    })

    it('(c) is filed when the composite was added NOT VALID: the rows already there were never checked', () => {
      expect(crossing(withKeys(composite({ validated: false })))).toEqual(OLD)
    })

    it('a validated CHECK (ref IS NULL OR company_id IS NOT NULL) counts like NOT NULL; any other does not', () => {
      const withCheck = (def: string, over: { validated?: boolean; table?: string } = {}) => {
        const c = withKeys(composite({ notNull: [] }))
        c.checks = [{ table: 'invoices', def, validated: true, ...over }]
        return crossing(c)
      }
      const EXACT = 'CHECK (((customer_id IS NULL) OR (company_id IS NOT NULL)))'
      expect(withCheck(EXACT)).toEqual([])
      expect(withCheck('CHECK ((("customer_id" IS NULL) OR ("company_id" IS NOT NULL)))')).toEqual([])
      expect(withCheck(EXACT, { validated: false })).toEqual(OLD)
      expect(withCheck(EXACT, { table: 'notes' })).toEqual(OLD)
      for (const def of [
        `${EXACT} NOT VALID`,
        'CHECK (((number IS NULL) OR (company_id IS NOT NULL)))',
        'CHECK (((customer_id IS NULL) OR (number IS NOT NULL)))',
        'CHECK (((customer_id IS NOT NULL) OR (company_id IS NOT NULL)))',
        'CHECK (((customer_id IS NULL) AND (company_id IS NOT NULL)))',
        'CHECK (((customer_id IS NULL) OR (number IS NULL) OR (company_id IS NOT NULL)))',
        'CHECK (((customer_id IS NULL) OR (company_id IS NOT NULL) OR (number IS NOT NULL)))',
        "CHECK (((customer_id IS NULL) OR (company_id IS NOT NULL) OR (number = 'x'::text)))",
      ]) expect(withCheck(def), def).toEqual(OLD)
    })

    it('is filed when another column of a MATCH SIMPLE composite can be NULL, or the tenant maps to another tenant level', () => {
      const extra = { columns: ['company_id', 'customer_id', 'number'], refColumns: ['company_id', 'id', 'email'] }
      expect(crossing(withKeys(composite({ ...extra })))).toEqual(OLD)
      expect(crossing(withKeys(composite({ ...extra, notNull: ['company_id', 'number'] })))).toEqual([])
      const old = fk('invoices', 'customer_id', 'customers')
      const levels = composite({ refColumns: ['organization_id', 'id'] })
      expect(tenantKeyCovers(levels, old, 'company_id', ['id', 'company_id', 'organization_id'])).toBe(false)
    })

    it('is filed when an app with two tenant levels has a composite on the wider one only', () => {
      // Companies under organizations: a key on organization_id lets a row point at another company of it.
      const twoLevels = (key: TenancyFk) => {
        const c = withKeys(key)
        c.tables[0] = table('companies', ['id', 'owner_id', 'organization_id'])
        c.tables[1] = table('invoices', ['id', 'company_id', 'organization_id', 'number', 'customer_id'])
        c.tables[2] = table('customers', ['id', 'company_id', 'organization_id', 'email', 'account_id'])
        c.tables.push(table('organizations', ['id']))
        c.fks.push(fk('companies', 'organization_id', 'organizations'))
        expect(detectTenancyModel(c, null).model!.parent).toEqual({ column: 'organization_id', root: 'organizations' })
        return crossing(c)
      }
      const wider = composite({ columns: ['organization_id', 'customer_id'], refColumns: ['organization_id', 'id'], notNull: ['organization_id', 'customer_id'] })
      expect(twoLevels(wider)).toEqual(OLD)
      expect(twoLevels(composite())).toEqual([])
    })

    it('is filed when the catalog does not say (read before these fields existed)', () => {
      expect(crossing(withKeys(composite({ matchType: undefined, validated: undefined, notNull: undefined })))).toEqual(OLD)
    })
  })

  it('a key only the server writes (no client grant or write policy) is counted, not filed', () => {
    const cat = base()
    cat.fks.push(fk('invoices', 'customer_id', 'customers'))
    cat.tables[1] = { ...cat.tables[1]!, grants: { select: true, insert: false, update: false, delete: false } }
    const r = judge(cat)
    expect(r.findings.map((f) => f.ruleId)).not.toContain('tenant_fk_cross')
    expect(r.summary.facts.serverOnlyKeys).toBe(1)
  })

  it('on a shared database, login roles and functions are shown, not filed on this app', () => {
    const cat = base()
    cat.loginRoles.push({ name: 'powersync_role', bypassRls: true, super: false })
    cat.metadataFunctions = [{ schema: 'public', name: 'other_app_signup', keys: ['org_id'] }]
    const det = detectTenancyModel(cat, null)
    const r = evaluateTenancy(cat, det.model!, { ...CTX, shared: true })
    expect(r.findings).toEqual([])
    expect(r.summary.facts.sharedNotFiled).toEqual(['role powersync_role', 'function public.other_app_signup (org_id)'])
    expect(evaluateTenancy(cat, det.model!, CTX).findings.map((f) => f.ruleId).sort()).toEqual(['tenant_rls_bypass_role', 'tenant_user_metadata'])
  })

  it('an index on an expression over the tenant column, or on the column the policy filters on, counts', () => {
    const cat = base()
    cat.leading = cat.leading.map((l) => (l.table === 'notes' ? { table: 'notes', columns: ['id'] } : l))
    expect(judge(cat).findings.find((f) => f.ruleId === 'tenant_no_index')!.facts.targets).toEqual(['notes'])
    cat.leading = cat.leading.map((l) => (l.table === 'notes' ? { table: 'notes', columns: ['id', "COALESCE(company_id, '00000000-0000-0000-0000-000000000000'::uuid)"] } : l))
    expect(rules(cat)).toEqual([])
  })

  it('a tenant table with no key to the root is a finding, unless it is an audit log or hangs off a parent', () => {
    const cat = base()
    cat.tables.push(table('tags', ['id', 'company_id']))
    cat.fks.push(fk('tags', 'company_id', 'companies'))
    cat.leading.push({ table: 'tags', columns: ['company_id'] })
    cat.fks = cat.fks.filter((k) => k.table !== 'notes')
    expect(judge(cat).findings.find((f) => f.ruleId === 'tenant_no_root_fk')!.facts.targets).toEqual(['notes'])
    const audit = base()
    audit.tables.push(table('notes_audit_log', ['id', 'company_id']))
    audit.leading.push({ table: 'notes_audit_log', columns: ['company_id'] })
    expect(judge(audit).summary.facts.keptByDesign).toEqual(['notes_audit_log'])
    const child = base()
    // As yen-yen's budget lines: a trigger copies the tenant from the parent row.
    child.tables.push(table('invoice_lines', ['id', 'company_id', 'invoice_id'], { triggerColumns: ['company_id'] }))
    child.fks.push(fk('invoice_lines', 'invoice_id', 'invoices'))
    child.leading.push({ table: 'invoice_lines', columns: ['invoice_id'] })
    child.policies.push(pol('invoice_lines', 'via_invoice', 'SELECT', `(EXISTS (SELECT 1 FROM invoices i WHERE ((i.id = invoice_lines.invoice_id) AND ${MEMBER})))`))
    const r = judge(child)
    expect(r.findings).toEqual([])
    expect(r.summary.facts.reachedViaParent).toEqual(['invoice_lines'])
  })

  it('a login role of the app\'s own that bypasses row level security is a finding; Supabase\'s are not', () => {
    const cat = base()
    cat.loginRoles.push({ name: 'supabase_admin', bypassRls: true, super: true }, { name: 'prisma', bypassRls: true, super: false })
    const f = judge(cat).findings.find((x) => x.ruleId === 'tenant_rls_bypass_role')!
    expect(f.target.name).toBe('role:prisma')
    expect(f.severity).toBe('medium')
  })

  it('every finding is at most high and carries the model it was judged against', () => {
    const cat = base()
    cat.policies.push(pol('customers', 'any', 'ALL', "(auth.role() = 'authenticated'::text)"))
    for (const f of judge(cat).findings) {
      expect(['high', 'medium', 'low']).toContain(f.severity)
      expect(f.probe).toBeNull()
      expect(f.facts.model).toEqual({ column: 'company_id', root: 'companies' })
    }
  })
})

describe('expression helpers', () => {
  it('serviceRoleOnly and appMetadataOnly read only what they say', () => {
    expect(serviceRoleOnly("(( SELECT auth.role() AS role) = 'service_role'::text)")).toBe(true)
    expect(serviceRoleOnly("('service_role'::text = auth.role())")).toBe(true)
    expect(serviceRoleOnly("((auth.role() = 'service_role'::text) OR (auth.uid() IS NOT NULL))")).toBe(false)
    expect(appMetadataOnly("((auth.jwt() -> 'app_metadata'::text) ->> 'role'::text) = 'admin'::text")).toBe(true)
    expect(appMetadataOnly("((auth.jwt() -> 'user_metadata'::text) ->> 'role'::text) = 'admin'::text")).toBe(false)
    expect(ownCalls(`(company_id IN (SELECT private.my_companies() AS ids)) AND (auth.uid() IS NOT NULL) AND EXISTS (SELECT 1)`)).toEqual(['private.my_companies'])
  })
})

describe('parseOverrides keeps the tenancy choice', () => {
  it('for every writer of the overrides, and drops a malformed one', () => {
    expect(parseOverrides({ accepted: [], tenancy: { column: 'company_id', root: 'companies', confirmed: true, at: '2026-12-16' } }).tenancy).toEqual({ column: 'company_id', root: 'companies', confirmed: true, at: '2026-12-16' })
    expect(parseOverrides({ tenancy: { none: true } }).tenancy).toEqual({ none: true, at: null })
    expect(parseOverrides({ tenancy: { column: 'x; drop table', root: 'r', confirmed: true } }).tenancy).toBeUndefined()
    expect(parseOverrides({ tenancy: { column: 'company_id', root: 'companies' } }).tenancy).toBeUndefined()
  })
})

// ── Runner ───────────────────────────────────────────────────────────────────

const P = '2000000c-0000-4000-8000-000000000000'
const REF = 'tenancyreftenancyref'
const NOW = new Date('2026-12-16T05:00:00Z')

function writeUnboundCatalog(): TenancyCatalog {
  const cat = base()
  cat.tables[3] = table('notes', ['id', 'company_id', 'user_id', 'body'])
  cat.policies = cat.policies.filter((p) => p.table !== 'notes')
  cat.policies.push(pol('notes', 'own_insert', 'INSERT', null, `(user_id = ${UID})`), pol('notes', 'own_read', 'SELECT', `(user_id = ${UID})`))
  cat.leading = cat.leading.map((l) => (l.table === 'customers' ? { table: 'customers', columns: ['id'] } : l))
  return cat
}

function runDeps(cat: TenancyCatalog | null) {
  return {
    now: () => NOW,
    resolvePat: async () => 'sbp_test_token',
    mcpFor: () => ({
      async sql<T>(q: string) {
        if (q.includes(') as tenancy')) return (cat ? [{ tenancy: cat }] : null) as T[] | null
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
  }
}

function seedDb(overrides: Record<string, unknown> | null) {
  return makeFakeDb(
    {
      project_settings: [{ project_id: P, supabase_project_ref: REF, crawler_base_url: null }],
      security_check_settings: overrides ? [{ project_id: P, overrides, live_tests: false }] : [{ project_id: P, overrides: {}, live_tests: false }],
      security_check_runs: [],
      app_recipe_snapshots: [],
      site_watches: [],
      reports: [],
      projects: [{ id: P, name: 'pilot', organization_id: 'o1', created_at: '2026-01-01' }],
    } as never,
    { autoId: true },
  )
}

describe('runSecurityCheck with the tenancy check', () => {
  it('a detected model lists its findings as proposed and files none', async () => {
    const db = seedDb(null)
    const s = await run.runSecurityCheck(db as never, P, runDeps(writeUnboundCatalog()) as never, 'manual')
    expect(s.status).toBe('done')
    expect(s.tenancy).toMatchObject({ status: 'model', files: false })
    expect(s.findings.filter((f) => f.ruleId.startsWith('tenant_')).map((f) => f.state)).toEqual(['proposed', 'proposed'])
    expect(db.tables.reports).toEqual([])
    expect(s.sentence).toContain('wait for you to confirm the tenant column')
    expect(s.sentence).not.toContain('Nothing found')
  })

  it('a confirmed model files them: person only, except the plain index', async () => {
    const db = seedDb({ tenancy: { column: 'company_id', root: 'companies', confirmed: true } })
    const s = await run.runSecurityCheck(db as never, P, runDeps(writeUnboundCatalog()) as never, 'manual')
    expect(s.tenancy).toMatchObject({ status: 'model', files: true })
    const reports = db.tables.reports as Array<Record<string, unknown>>
    const byRule = new Map(reports.map((r) => [(r.environment as { securityCheck: { ruleId: string } }).securityCheck.ruleId, r]))
    expect([...byRule.keys()].sort()).toEqual(['tenant_no_index', 'tenant_write_unbound'])
    expect(byRule.get('tenant_write_unbound')!.custom_metadata).toEqual({ security_check: { person_only: true, person_why: 'tenancy' } })
    expect(byRule.get('tenant_no_index')!.custom_metadata ?? null).toBeNull()
  })

  it('a finding gone because the model changed is not closed; gone under the same model is', async () => {
    const db = seedDb({ tenancy: { column: 'company_id', root: 'companies', confirmed: true } })
    await run.runSecurityCheck(db as never, P, runDeps(writeUnboundCatalog()) as never, 'manual')
    // The same model, the write fixed: it closes as proven.
    const fixed = writeUnboundCatalog()
    fixed.policies = fixed.policies.map((p) => (p.name === 'own_insert' ? { ...p, withCheck: `((user_id = ${UID}) AND ${MEMBER})` } : p))
    await run.runSecurityCheck(db as never, P, runDeps(fixed) as never, 'manual')
    const statusOf = (rule: string) => (db.tables.reports as Array<Record<string, unknown>>).find((r) => (r.environment as { securityCheck: { ruleId: string } }).securityCheck.ruleId === rule)!.status
    expect(statusOf('tenant_write_unbound')).toBe('verified')
    // A person marks the app as having no tenants: the index finding is not "fixed", it stays.
    ;(db.tables.security_check_settings as Array<Record<string, unknown>>)[0]!.overrides = { tenancy: { none: true } }
    const s = await run.runSecurityCheck(db as never, P, runDeps(fixed) as never, 'manual')
    expect(s.tenancy).toMatchObject({ status: 'none', files: false })
    expect(statusOf('tenant_no_index')).toBe('classified')
  })

  it('an unreadable tenancy catalog is "not checked", never a pass', async () => {
    const db = seedDb(null)
    const s = await run.runSecurityCheck(db as never, P, runDeps(null) as never, 'manual')
    expect(s.tenancy).toMatchObject({ status: 'not_checked' })
    expect(s.notChecked.map((n) => n.check)).toContain('tenancy')
  })
})
