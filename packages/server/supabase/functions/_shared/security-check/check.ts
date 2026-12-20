/**
 * FILE: packages/server/supabase/functions/_shared/security-check/check.ts
 * PURPOSE: The security check for Supabase apps (ADR 0095), pure part: the
 *          read-only SQL the check runs through the hosted Supabase MCP
 *          (read_only=true), the detectors over its rows, the one function
 *          that decides severity, the per-app overrides, and the migration a
 *          fix proposes.
 *
 * Rules live in security-rules.json (Mushi's own; no Semgrep registry rules,
 * no CodeQL). Each finding names its rule, its target and the facts that
 * made it a finding. Nothing here reads row contents: the SQL reads the
 * catalog only.
 *
 * Severity: a finding from the catalog alone is at most "high". Only a live
 * test that reproduced the problem (probe.ts) can make it "critical"
 * (decideSeverity). No AI judgement anywhere.
 *
 * Pure: no Deno globals, no I/O.
 */

import rulePack from './security-rules.json' with { type: 'json' }

export type SecSeverity = 'critical' | 'high' | 'medium' | 'low'
export const SEC_SEVERITIES: readonly SecSeverity[] = ['critical', 'high', 'medium', 'low']
const RANK: Record<SecSeverity, number> = { critical: 4, high: 3, medium: 2, low: 1 }

export type ProbeKind = 'anon_read' | 'cross_user_read' | 'anon_list' | 'served_bundle'

export const SEC_RULE_IDS = [
  'rls_off_exposed',
  'policy_public_read_user_data',
  'policy_signed_in_read_all',
  'policy_open_write',
  'view_bypasses_rls',
  'supabase_advisor',
  'secret_key_in_client',
  'bucket_public_listing',
  'live_only',
  'tenant_rls_off',
  'tenant_policy_unscoped',
  'tenant_write_unbound',
  'tenant_user_metadata',
  'tenant_unique_global',
  'tenant_fk_cross',
  'tenant_no_index',
  'tenant_no_root_fk',
  'tenant_rls_bypass_role',
] as const
export type SecRuleId = (typeof SEC_RULE_IDS)[number]

export interface SecRule {
  title: string
  check: string
  severity: SecSeverity
  provenSeverity: SecSeverity
  probe: ProbeKind | null
  why: string
  fix: string
  retest: string
}

export const SECURITY_RULES: Readonly<Record<SecRuleId, SecRule>> = rulePack.rules as Record<SecRuleId, SecRule>
export const SECURITY_RULES_VERSION: number = rulePack.version

// ── SQL (catalog only; read-only SELECTs through the hosted MCP, read_only=true) ──

/**
 * Every relation in the API schema with its row level security state, what
 * anon and authenticated may do with it, its columns, and the columns that
 * reference auth.users (the row's owner). has_any_column_privilege, not
 * has_table_privilege: a table read through column grants alone is still
 * readable (DELETE has no column grants).
 */
export const SQL_SECURITY_RELATIONS = `
select c.relname as name,
       case c.relkind when 'v' then 'view' when 'm' then 'matview' else 'table' end as kind,
       c.relrowsecurity as rls_enabled,
       coalesce(c.reloptions && array['security_invoker=true','security_invoker=on','security_invoker=1','security_invoker=yes'], false) as security_invoker,
       has_any_column_privilege('anon', c.oid, 'SELECT') as anon_select,
       has_any_column_privilege('anon', c.oid, 'INSERT') as anon_insert,
       has_any_column_privilege('anon', c.oid, 'UPDATE') as anon_update,
       has_table_privilege('anon', c.oid, 'DELETE') as anon_delete,
       has_any_column_privilege('authenticated', c.oid, 'SELECT') as auth_select,
       has_any_column_privilege('authenticated', c.oid, 'INSERT') as auth_insert,
       has_any_column_privilege('authenticated', c.oid, 'UPDATE') as auth_update,
       has_table_privilege('authenticated', c.oid, 'DELETE') as auth_delete,
       greatest(c.reltuples, 0)::bigint as row_estimate,
       coalesce((select array_agg(a.attname::text order by a.attnum)
                   from pg_attribute a
                  where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped), '{}') as columns,
       coalesce((select array_agg(a.attname::text order by a.attnum)
                   from pg_attribute a
                  where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
                    and has_column_privilege('anon', c.oid, a.attnum, 'SELECT')), '{}') as anon_columns,
       coalesce((select array_agg(a.attname::text order by a.attnum)
                   from pg_attribute a
                  where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
                    and has_column_privilege('authenticated', c.oid, a.attnum, 'SELECT')), '{}') as auth_columns,
       coalesce((select array_agg(distinct a.attname::text)
                   from pg_constraint k
                   join pg_attribute a on a.attrelid = k.conrelid and a.attnum = any (k.conkey)
                  where k.conrelid = c.oid and k.contype = 'f' and k.confrelid = to_regclass('auth.users')), '{}') as owner_columns,
       coalesce((select array_agg(distinct vn.nspname || '.' || v.relname)
                   from pg_depend d
                   join pg_rewrite rw on rw.oid = d.objid
                   join pg_class v on v.oid = rw.ev_class
                   join pg_namespace vn on vn.oid = v.relnamespace
                  where d.classid = 'pg_rewrite'::regclass and d.refclassid = 'pg_class'::regclass
                    and d.refobjid = c.oid and v.oid <> c.oid), '{}') as dependent_views
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public'
   and c.relkind in ('r', 'p', 'v', 'm')
 order by c.relname
`.trim()

/** Row level security policies of the API schema; expressions cut to 400 characters. */
export const SQL_SECURITY_POLICIES = `
select tablename as table,
       policyname as name,
       permissive = 'PERMISSIVE' as permissive,
       roles::text[] as roles,
       cmd,
       left(qual, 400) as qual,
       left(with_check, 400) as with_check
  from pg_policies
 where schemaname = 'public'
 order by tablename, policyname
`.trim()

/** Buckets and whether they are public. No object names. */
export const SQL_SECURITY_BUCKETS = `select id, name, public from storage.buckets order by id`

/** Policies on storage.objects, which decide who may list a bucket's files. */
export const SQL_SECURITY_STORAGE_POLICIES = `
select policyname as name,
       permissive = 'PERMISSIVE' as permissive,
       roles::text[] as roles,
       cmd,
       left(qual, 400) as qual
  from pg_policies
 where schemaname = 'storage' and tablename = 'objects'
 order by policyname
`.trim()

// ── Inputs ───────────────────────────────────────────────────────────────────

export interface RelationRow {
  name: string
  kind: 'table' | 'view' | 'matview'
  rls_enabled: boolean
  security_invoker: boolean
  anon_select: boolean
  anon_insert: boolean
  anon_update: boolean
  anon_delete: boolean
  auth_select: boolean
  auth_insert: boolean
  auth_update: boolean
  auth_delete: boolean
  row_estimate: number
  columns: string[]
  /** Columns the anon role may read (column grants included). */
  anon_columns?: string[]
  /** Columns the authenticated role may read (column grants included). */
  auth_columns?: string[]
  owner_columns: string[]
  /** Views (schema.name) whose query reads this relation. */
  dependent_views?: string[]
}

export interface PolicyRow {
  table: string
  name: string
  permissive: boolean
  roles: string[]
  cmd: 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE' | 'ALL' | string
  qual: string | null
  with_check: string | null
}

export interface BucketRow {
  id: string
  name: string
  public: boolean
}

export interface StoragePolicyRow {
  name: string
  permissive: boolean
  roles: string[]
  cmd: string
  qual: string | null
}

/** One lint from Supabase's security advisor (get_advisors type=security). */
export interface AdvisorLint {
  name: string
  title?: string | null
  level?: string | null
  detail?: string | null
  remediation?: string | null
  metadata?: { schema?: string | null; name?: string | null; type?: string | null; arguments?: string | null } | null
  cache_key?: string | null
}

/** A Supabase secret key seen in a served JavaScript file (probe.ts). The key itself is never kept. */
export interface ServedKeyHit {
  /** Path of the script on the site, e.g. /assets/index-abc.js. */
  path: string
  line: number
  kind: 'service_role key' | 'sb_secret key'
  /** sha256 of the key, first 16 hex: tells two keys apart, reveals nothing. */
  fingerprint: string
}

/** The project's public auth settings (GET /auth/v1/settings). */
export interface AuthSettings {
  /** Anyone can get a signed-in session without an email. */
  anonymousSignIns: boolean | null
  /** New accounts can be made at all. */
  signupOpen: boolean | null
}

const ANON_SIGN_IN_WHY = 'Anyone can get a signed-in session without an email on this app, so this is readable by anyone.'

/**
 * With anonymous sign-ins on (and sign-up not turned off), "any signed-in
 * user" is anyone: a signed-in-read-all finding is scored exactly like a
 * public read of user data (high with personal-looking columns, else medium)
 * and says why. Read from the auth settings, never guessed: unknown settings
 * change nothing.
 */
export function applyAuthSettings(findings: readonly SecFinding[], auth: AuthSettings | null): SecFinding[] {
  if (!auth || auth.anonymousSignIns !== true || auth.signupOpen === false) return [...findings]
  return findings.map((f) => {
    // Public by design (owner and personal columns not granted) stays low: anyone reading it is the intent.
    if (f.ruleId !== 'policy_signed_in_read_all' || f.facts.intendedPublic === true) return f
    // The same rule as evaluatePolicies' public read: personal-looking columns make it high.
    const sev: SecSeverity = Array.isArray(f.facts.sensitiveColumns) && f.facts.sensitiveColumns.length > 0 ? 'high' : 'medium'
    return {
    ...f,
    baseSeverity: sev,
    severity: sev,
    message: `${f.message} ${ANON_SIGN_IN_WHY}`,
    facts: { ...f.facts, anonymousSignIns: true },
    }
  })
}

export interface SecuritySnapshot {
  relations: RelationRow[] | null
  policies: PolicyRow[] | null
  buckets: BucketRow[] | null
  storagePolicies: StoragePolicyRow[] | null
  advisors: AdvisorLint[] | null
}

// ── Findings ─────────────────────────────────────────────────────────────────

/** What a live test saw. Never row contents: counts, column names and a hash of the response. */
export interface ProbeEvidence {
  kind: ProbeKind
  at: string
  /** true: the problem reproduced live. false: the test ran and it did not. null: the test could not decide. */
  reproduced: boolean | null
  status?: number | null
  count?: number | null
  columns?: string[]
  /** sha256 of the raw response, so a person can tell two runs saw the same thing. */
  evidenceHash?: string | null
  /** One plain sentence. */
  detail: string
}

export interface SecFinding {
  ruleId: SecRuleId
  /** One open report per key (reports.pattern_key). Advisors that say the same thing share it. */
  key: string
  target: { kind: 'table' | 'view' | 'bucket' | 'site' | 'advisor' | 'drift' | 'tenancy'; name: string }
  /** Before any override or live test. Never critical (decideSeverity). */
  baseSeverity: SecSeverity
  severity: SecSeverity
  title: string
  message: string
  /** Catalog facts behind it (names, flags, policy names). */
  facts: Record<string, unknown>
  /** The live test that can prove it, if any. */
  probe: ProbeKind | null
  evidence: ProbeEvidence | null
  /** For cross_user_read: the owner column the test filters on. */
  ownerColumn?: string | null
  /** A draft migration for the fix PR, or null when a person must write it. */
  migration: string | null
  /** Advisor lints that point at the same thing. */
  advisors: string[]
  /** Set when a per-app override accepted it: listed, never filed. `at` is the day it was accepted. */
  accepted?: { reason: string | null; at?: string | null } | null
}

/** The checks one run tried, for "what was not checked". */
export type SecCheckId = 'tables' | 'policies' | 'storage' | 'advisors' | 'served_keys' | 'anon_read' | 'cross_user_read' | 'anon_list' | 'drift' | 'tenancy'

export const SEC_CHECK_LABELS: Readonly<Record<SecCheckId, string>> = {
  tables: 'Tables and row level security',
  policies: 'Row level security policies',
  storage: 'Storage buckets',
  advisors: "Supabase's security advisor",
  served_keys: 'Secret keys in your live site',
  anon_read: 'Live test: read with the public key',
  cross_user_read: 'Live test: one user reads another',
  anon_list: 'Live test: list files with the public key',
  drift: 'Policies and functions made outside your migrations',
  tenancy: "Each tenant's data stays with that tenant",
}

// ── Severity ─────────────────────────────────────────────────────────────────

export function severityRank(s: SecSeverity | null | undefined): number {
  return s ? RANK[s] ?? 0 : 0
}

function capAt(s: SecSeverity, max: SecSeverity): SecSeverity {
  return RANK[s] > RANK[max] ? max : s
}

/**
 * The one place severity is decided. A catalog finding is at most "high",
 * whatever the rule pack or an override says. "critical" needs live evidence:
 * the rule's own probe kind ran and reproduced the problem. A reproduced
 * finding goes up one step, never past the rule's provenSeverity, so only a
 * "high" finding (row level security off, personal data) can become
 * "critical"; a public leaderboard with a user column read live is "high".
 */
export function decideSeverity(
  rule: Pick<SecRule, 'provenSeverity' | 'probe'>,
  base: SecSeverity,
  evidence: ProbeEvidence | null,
  override?: { severity?: SecSeverity | null } | null,
): SecSeverity {
  const proven = Boolean(evidence && evidence.reproduced === true && rule.probe && evidence.kind === rule.probe)
  const chosen = capAt(override?.severity && SEC_SEVERITIES.includes(override.severity) ? override.severity : base, 'high')
  if (!proven || override?.severity) return chosen
  const up = SEC_SEVERITIES[Math.max(0, SEC_SEVERITIES.indexOf(chosen) - 1)]!
  return capAt(up, rule.provenSeverity)
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Quote an identifier for the draft migration. */
export function qi(s: string): string {
  return /^[a-z_][a-z0-9_]*$/.test(s) ? s : `"${s.replace(/"/g, '""')}"`
}

/** `true`, `(true)`, ` ( TRUE ) ` → true. */
export function isTrueExpr(expr: string | null | undefined): boolean {
  if (expr == null) return false
  return expr.replace(/[\s()]/g, '').toLowerCase() === 'true'
}

const ANON_ROLES = new Set(['anon', 'public'])
const SIGNED_IN_ROLES = new Set(['authenticated', 'public'])

function coversAnon(roles: readonly string[]): boolean {
  return roles.some((r) => ANON_ROLES.has(r))
}
function coversSignedIn(roles: readonly string[]): boolean {
  return roles.some((r) => SIGNED_IN_ROLES.has(r))
}

/** Column names that usually hold personal data or credentials. */
const SENSITIVE_COLUMN = /(^|_)(e?mail|phone|mobile|tel|password|passwd|pass_?hash|token|secret|api_?key|ssn|birth(day|date)?|dob|address|street|postcode|postal_code|zip|ip|ip_addr(ess)?|iban|card|stripe_customer(_id)?|push_token|fcm_token|device_token|first_name|last_name|full_name|lat|lng|latitude|longitude|geo|location)($|_)/i

/** Columns that name a row's owner when no foreign key says so. */
const OWNER_NAME = /^(user_id|owner_id|profile_id|author_id|created_by|account_id|member_id|uid)$/i

/**
 * What the anon read test selects: `*` when anon may read every column, else
 * the granted columns, because `select=*` is refused outright when one column
 * is not granted, which would hide a readable table.
 */
export function probeSelectOf(rel: Pick<RelationRow, 'columns' | 'anon_columns'>): string {
  const granted = (rel.anon_columns ?? []).filter((c) => /^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(c))
  if (!rel.anon_columns || granted.length === 0 || rel.anon_columns.length >= (rel.columns ?? []).length) return '*'
  return granted.slice(0, 60).join(',')
}

export function sensitiveColumns(columns: readonly string[]): string[] {
  return columns.filter((c) => SENSITIVE_COLUMN.test(c)).slice(0, 12)
}

/** The owner column: a foreign key to auth.users first, else a conventional name. */
export function ownerColumnOf(rel: Pick<RelationRow, 'columns' | 'owner_columns'>): string | null {
  const fk = [...(rel.owner_columns ?? [])].sort()
  if (fk.length) return fk.includes('user_id') ? 'user_id' : fk[0]!
  return (rel.columns ?? []).find((c) => OWNER_NAME.test(c)) ?? null
}

function ruleOf(id: SecRuleId): SecRule {
  return SECURITY_RULES[id]
}

function keyFor(ruleId: SecRuleId, target: string): string {
  // rls_off_exposed and the advisor's rls lints collapse here: one open report per table.
  return `security_check:${ruleId}:${target}`.slice(0, 300)
}

export function baseFinding(ruleId: SecRuleId, kind: SecFinding['target']['kind'], name: string, base: SecSeverity, message: string, facts: Record<string, unknown>, migration: string | null): SecFinding {
  const rule = ruleOf(ruleId)
  const sev = capAt(base, 'high')
  return {
    ruleId,
    key: keyFor(ruleId, `${kind}:${name}`),
    target: { kind, name },
    baseSeverity: sev,
    severity: sev,
    title: `${rule.title}: ${name}`,
    message,
    facts,
    probe: rule.probe,
    evidence: null,
    migration,
    advisors: [],
  }
}

/**
 * A read-all policy on a table whose owner column, and every personal-looking
 * column, is withheld from the role by column grants: public by design. Low,
 * with the reason, no live test (nothing to raise it) and no migration.
 */
function intendedPublic(ruleId: 'policy_public_read_user_data' | 'policy_signed_in_read_all', rel: RelationRow, p: PolicyRow, cmd: string, roles: readonly string[], owner: string, who: 'the public key' | 'signed-in users'): SecFinding {
  const f = baseFinding(
    ruleId, 'table', rel.name, 'low',
    `Policy "${p.name}" lets ${who === 'the public key' ? 'anyone with your public key' : 'every signed-in user'} read every row of public.${rel.name}, but the owner column ${owner} is not granted to ${who} and no granted column looks personal, so this reads as public by design.`,
    { policy: p.name, cmd, roles, ownerColumn: null, hiddenOwnerColumn: owner, sensitiveColumns: [], intendedPublic: true, rowEstimate: rel.row_estimate },
    null,
  )
  f.probe = null
  return f
}

// ── Draft migrations ─────────────────────────────────────────────────────────

function ownerPolicies(table: string, owner: string, cmds: ReadonlyArray<'select' | 'insert' | 'update' | 'delete'>): string[] {
  const t = `public.${qi(table)}`
  const o = qi(owner)
  const check = `(select auth.uid()) = ${o}`
  return cmds.map((cmd) => {
    const name = qi(`${table}_${cmd}_own`)
    if (cmd === 'select') return `create policy ${name} on ${t} for select to authenticated using (${check});`
    if (cmd === 'insert') return `create policy ${name} on ${t} for insert to authenticated with check (${check});`
    if (cmd === 'update') return `create policy ${name} on ${t} for update to authenticated using (${check}) with check (${check});`
    return `create policy ${name} on ${t} for delete to authenticated using (${check});`
  })
}

const NO_OWNER_NOTE = (table: string) =>
  `-- A person must write these policies: public.${qi(table)} has no column that links a row to auth.users.\n` +
  `-- Turning on row level security without a policy blocks every request from your app, so do both in one migration.`

/** The migration a fix proposes for a table with row level security off. */
export function migrationForRlsOff(rel: Pick<RelationRow, 'name' | 'columns' | 'owner_columns'>): string {
  const owner = ownerColumnOf(rel)
  const t = `public.${qi(rel.name)}`
  if (!owner) return `${NO_OWNER_NOTE(rel.name)}\n-- alter table ${t} enable row level security;\n-- create policy ... on ${t} for select to authenticated using (...);`
  return [`alter table ${t} enable row level security;`, ...ownerPolicies(rel.name, owner, ['select', 'insert', 'update', 'delete'])].join('\n')
}

function migrationForPolicy(rel: Pick<RelationRow, 'name' | 'columns' | 'owner_columns'>, policy: Pick<PolicyRow, 'name' | 'cmd'>): string {
  const owner = ownerColumnOf(rel)
  const drop = `drop policy if exists ${qi(policy.name)} on public.${qi(rel.name)};`
  const cmd = String(policy.cmd).toLowerCase()
  const cmds = (cmd === 'all' ? ['select', 'insert', 'update', 'delete'] : [cmd]).filter((c): c is 'select' | 'insert' | 'update' | 'delete' => ['select', 'insert', 'update', 'delete'].includes(c))
  if (!owner) return `${NO_OWNER_NOTE(rel.name)}\n-- ${drop}`
  return [drop, ...ownerPolicies(rel.name, owner, cmds)].join('\n')
}

/** `schema.name` → a quoted, qualified name; anything else → null. */
function qualified(name: string): string | null {
  const m = /^([^.]+)\.(.+)$/.exec(name)
  return m ? `${qi(m[1]!)}.${qi(m[2]!)}` : null
}

/**
 * Revoke a materialized view from the client roles. Views that read it as the
 * caller (security_invoker) stop working for those roles at the same moment,
 * so the draft names them and revokes them too, instead of leaving them broken.
 */
function migrationForMatview(name: string, dependentViews: readonly string[]): string {
  const lines = [`revoke select on public.${qi(name)} from anon, authenticated;`]
  const deps = dependentViews.map(qualified).filter((d): d is string => d !== null).slice(0, 20)
  if (deps.length) {
    lines.push(`-- These views read it. Anon and signed-in users lose them too, so revoke them as well, and read them from your server or a function that checks the caller:`)
    for (const d of deps) lines.push(`revoke select on ${d} from anon, authenticated;`)
  }
  lines.push('-- A materialized view has no row level security; serve it through a function that checks the caller.')
  return lines.join('\n')
}

// ── Detectors ────────────────────────────────────────────────────────────────

/** Tables with row level security off that a client role can reach. */
export function evaluateRlsOff(relations: readonly RelationRow[]): SecFinding[] {
  const out: SecFinding[] = []
  for (const r of relations) {
    if (r.kind !== 'table' || r.rls_enabled) continue
    const anon = r.anon_select || r.anon_insert || r.anon_update || r.anon_delete
    const signedIn = r.auth_select || r.auth_insert || r.auth_update || r.auth_delete
    if (!anon && !signedIn) continue
    const who = anon ? 'anyone with your public key' : 'any signed-in user'
    const can = [r.anon_select || r.auth_select ? 'read' : null, r.anon_insert || r.auth_insert || r.anon_update || r.auth_update || r.anon_delete || r.auth_delete ? 'change' : null].filter(Boolean).join(' and ')
    const f = baseFinding(
      'rls_off_exposed', 'table', r.name, ruleOf('rls_off_exposed').severity,
      `Row level security is off on public.${r.name}, so ${who} can ${can} every row.`,
      { rlsEnabled: false, anonSelect: r.anon_select, anonWrite: r.anon_insert || r.anon_update || r.anon_delete, signedInSelect: r.auth_select, rowEstimate: r.row_estimate, ownerColumn: ownerColumnOf(r), sensitiveColumns: sensitiveColumns(r.columns) },
      migrationForRlsOff(r),
    )
    // Only anon can be tested with the public key alone.
    if (!r.anon_select) f.probe = null
    out.push(f)
  }
  return out
}

/** Policies that say USING (true) / WITH CHECK (true) where that exposes other people's rows. */
export function evaluatePolicies(relations: readonly RelationRow[], policies: readonly PolicyRow[]): SecFinding[] {
  const byName = new Map(relations.map((r) => [r.name, r]))
  const out: SecFinding[] = []
  const seen = new Set<string>()
  const push = (f: SecFinding) => {
    if (seen.has(f.key)) return
    seen.add(f.key)
    out.push(f)
  }
  for (const p of policies) {
    if (!p.permissive) continue
    const rel = byName.get(p.table)
    if (!rel || rel.kind !== 'table' || !rel.rls_enabled) continue
    const roles = p.roles ?? []
    const cmd = String(p.cmd).toUpperCase()
    const owner = ownerColumnOf(rel)
    // Only what a role can actually SELECT counts: a column it is not granted is not exposed,
    // whether it holds personal data or names the row's owner.
    const anonColumns = rel.anon_columns ?? rel.columns
    const authColumns = rel.auth_columns ?? rel.columns
    const anonSensitive = sensitiveColumns(anonColumns)
    const authSensitive = sensitiveColumns(authColumns)
    const anonOwner = owner && anonColumns.includes(owner) ? owner : null
    const authOwner = owner && authColumns.includes(owner) ? owner : null
    const readsAll = (cmd === 'SELECT' || cmd === 'ALL') && isTrueExpr(p.qual)

    if (readsAll && coversAnon(roles) && rel.anon_select && (owner || anonSensitive.length)) {
      if (!anonOwner && !anonSensitive.length) push(intendedPublic('policy_public_read_user_data', rel, p, cmd, roles, owner!, 'the public key'))
      else push(baseFinding(
        'policy_public_read_user_data', 'table', rel.name, anonSensitive.length ? 'high' : 'medium',
        `Policy "${p.name}" lets anyone with your public key read every row of public.${rel.name}${anonSensitive.length ? `, including ${anonSensitive.slice(0, 4).join(', ')}` : ', and its rows belong to users'}.`,
        { policy: p.name, cmd, roles, ownerColumn: anonOwner, sensitiveColumns: anonSensitive, rowEstimate: rel.row_estimate },
        migrationForPolicy(rel, { name: p.name, cmd: 'SELECT' }),
      ))
    } else if (readsAll && coversSignedIn(roles) && rel.auth_select && owner && !authOwner && !authSensitive.length) {
      push(intendedPublic('policy_signed_in_read_all', rel, p, cmd, roles, owner, 'signed-in users'))
    } else if (readsAll && coversSignedIn(roles) && rel.auth_select && owner) {
      const f = baseFinding(
        'policy_signed_in_read_all', 'table', rel.name, ruleOf('policy_signed_in_read_all').severity,
        authOwner
          ? `Policy "${p.name}" lets every signed-in user read every row of public.${rel.name}, including other users' rows (owner column ${authOwner}).`
          : `Policy "${p.name}" lets every signed-in user read every row of public.${rel.name}, including ${authSensitive.slice(0, 4).join(', ')}.`,
        { policy: p.name, cmd, roles, ownerColumn: authOwner, sensitiveColumns: authSensitive },
        migrationForPolicy(rel, { name: p.name, cmd: 'SELECT' }),
      )
      f.ownerColumn = authOwner
      // The cross-user test filters by the owner column, which this role cannot read.
      if (!authOwner) f.probe = null
      push(f)
    }

    const writeCmd = cmd === 'INSERT' || cmd === 'UPDATE' || cmd === 'DELETE' || cmd === 'ALL'
    if (!writeCmd) continue
    const opensWrite = cmd === 'INSERT' ? isTrueExpr(p.with_check) : isTrueExpr(p.qual) || isTrueExpr(p.with_check)
    if (!opensWrite) continue
    const anonMay = coversAnon(roles) && (cmd === 'INSERT' ? rel.anon_insert : cmd === 'UPDATE' ? rel.anon_update : cmd === 'DELETE' ? rel.anon_delete : rel.anon_insert || rel.anon_update || rel.anon_delete)
    const signedInMay = coversSignedIn(roles) && (cmd === 'INSERT' ? rel.auth_insert : cmd === 'UPDATE' ? rel.auth_update : cmd === 'DELETE' ? rel.auth_delete : rel.auth_insert || rel.auth_update || rel.auth_delete)
    if (!anonMay && !signedInMay) continue
    // Adding rows (feedback, events) is often meant; changing or deleting anyone's row is not.
    const base: SecSeverity = cmd === 'INSERT' ? 'medium' : 'high'
    const who = anonMay ? 'anyone with your public key' : 'any signed-in user'
    const verb = cmd === 'INSERT' ? 'add rows to' : cmd === 'UPDATE' ? 'change any row of' : cmd === 'DELETE' ? 'delete any row of' : 'add, change and delete any row of'
    const f = baseFinding(
      'policy_open_write', 'table', `${rel.name}.${String(p.cmd).toLowerCase()}`, base,
      `Policy "${p.name}" lets ${who} ${verb} public.${rel.name}.`,
      { policy: p.name, cmd, roles, ownerColumn: owner, table: rel.name },
      migrationForPolicy(rel, { name: p.name, cmd: p.cmd }),
    )
    push(f)
  }
  return out
}

/** Views that run as their owner and that a client role can read. */
export function evaluateViews(relations: readonly RelationRow[]): SecFinding[] {
  const out: SecFinding[] = []
  for (const r of relations) {
    if (r.kind === 'table') continue
    if (r.kind === 'view' && r.security_invoker) continue
    if (!r.anon_select && !r.auth_select) continue
    const who = r.anon_select ? 'anyone with your public key' : 'any signed-in user'
    const fix = r.kind === 'view' ? `alter view public.${qi(r.name)} set (security_invoker = true);` : migrationForMatview(r.name, r.dependent_views ?? [])
    const f = baseFinding(
      'view_bypasses_rls', 'view', r.name, ruleOf('view_bypasses_rls').severity,
      r.kind === 'view'
        ? `View public.${r.name} runs with its owner's rights, so ${who} reads it without the tables' policies.`
        : `Materialized view public.${r.name} keeps a copy of its query's rows and has no row level security, so ${who} reads that copy without the tables' policies.`,
      { kind: r.kind, securityInvoker: r.security_invoker, anonSelect: r.anon_select, signedInSelect: r.auth_select, dependentViews: (r.dependent_views ?? []).slice(0, 20) },
      fix,
    )
    if (!r.anon_select) f.probe = null
    out.push(f)
  }
  return out
}

/** `(bucket_id = 'x'::text)` → 'x'; anything else → null. */
export function bucketOfExpr(expr: string | null | undefined): string | null {
  if (!expr) return null
  const m = expr.replace(/[\s()]/g, '').match(/^bucket_id='((?:[^']|'')+)'(?:::text)?$/i)
  return m ? m[1]!.replace(/''/g, "'") : null
}

/** Public buckets whose files anyone can list. */
export function evaluateBuckets(buckets: readonly BucketRow[], storagePolicies: readonly StoragePolicyRow[]): SecFinding[] {
  const out: SecFinding[] = []
  const listers = storagePolicies.filter((p) => p.permissive && coversAnon(p.roles ?? []) && (String(p.cmd).toUpperCase() === 'SELECT' || String(p.cmd).toUpperCase() === 'ALL'))
  for (const b of buckets) {
    if (!b.public) continue
    const pol = listers.find((p) => isTrueExpr(p.qual) || bucketOfExpr(p.qual) === b.id)
    if (!pol) continue
    out.push(baseFinding(
      'bucket_public_listing', 'bucket', b.id, ruleOf('bucket_public_listing').severity,
      `Bucket "${b.id}" is public and policy "${pol.name}" lets anyone list its files.`,
      { bucket: b.id, policy: pol.name },
      `drop policy if exists ${qi(pol.name)} on storage.objects;\n-- Public file URLs keep working; only listing stops.`,
    ))
  }
  return out
}

/** Advisor lints that are the same problem as one of Mushi's own rules. */
const ADVISOR_TO_RULE: Readonly<Record<string, SecRuleId>> = {
  rls_disabled_in_public: 'rls_off_exposed',
  policy_exists_rls_disabled: 'rls_off_exposed',
  security_definer_view: 'view_bypasses_rls',
  public_bucket_allows_listing: 'bucket_public_listing',
}

function advisorSeverity(level: string | null | undefined): SecSeverity {
  const l = String(level ?? '').toUpperCase()
  return l === 'ERROR' ? 'high' : l === 'WARN' ? 'medium' : 'low'
}

/**
 * Targets an advisor lint may name, and an acceptance may cover (`only`, at
 * most 500). A lint with more targets than this can never be accepted whole.
 */
const MAX_ADVISOR_TARGETS = 500

/** Supabase's own page for a lint, when the advisor gave one on supabase.com. */
export function advisorRemediationUrl(url: unknown): string | null {
  if (typeof url !== 'string' || url.length > 300) return null
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && (u.hostname === 'supabase.com' || u.hostname.endsWith('.supabase.com')) ? u.toString() : null
  } catch {
    return null
  }
}

/** One object an advisor lint names, as the advisor gave it. */
interface AdvisorTarget {
  schema: string
  name: string
  /** For a function: its argument list (`p_token text`), so a draft names the one signature. */
  args?: string | null
}

/** Argument lists come from the customer's catalog: only plain type text goes into a draft. */
const SAFE_ARGS = /^[A-Za-z0-9_ ,."()]{0,400}$/

function targetSql(t: AdvisorTarget, fn: boolean): string {
  const base = `${qi(t.schema)}.${qi(t.name)}`
  return fn && typeof t.args === 'string' && SAFE_ARGS.test(t.args) ? `${base}(${t.args})` : base
}

/**
 * A draft migration for the advisor lints whose fix is mechanical. The rest
 * (which functions signed-in users may call, a table with no policy on
 * purpose) need a person's choice, so they get none.
 */
function migrationForAdvisor(lint: string, targets: readonly AdvisorTarget[]): string | null {
  const isFn = lint === 'function_search_path_mutable' || lint.endsWith('_security_definer_function_executable')
  const names = targets.filter((t) => t.schema && t.name).slice(0, 50).map((t) => targetSql(t, isFn))
  if (lint === 'function_search_path_mutable' && names.length) {
    return [
      "-- With an empty search_path, write every table and function inside the body with its schema (public.x).",
      '-- A function named without its arguments has one signature; add them if it has more.',
      ...names.map((n) => `alter function ${n} set search_path = '';`),
    ].join('\n')
  }
  if (lint === 'extension_in_public' && targets.length) {
    const exts = targets.map((t) => t.name).filter((n) => /^[A-Za-z0-9_-]{1,63}$/.test(n)).slice(0, 50)
    const movable = exts.filter((e) => e !== 'pg_net')
    const out: string[] = []
    if (movable.length) {
      // Many extensions cannot change schema (Postgres refuses SET SCHEMA): try each, and leave
      // the ones that refuse where they are, so the migration never fails on them.
      out.push(
        '-- Moves each extension out of public. One that cannot change schema stays where it is (a notice says so);',
        '-- accept the finding for that one.',
        'create schema if not exists extensions;',
        'do $$',
        'declare ext text;',
        'begin',
        `  foreach ext in array array[${movable.map((e) => `'${e}'`).join(', ')}] loop`,
        "    if exists (select 1 from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname = ext and n.nspname = 'public') then",
        '      begin',
        "        execute format('alter extension %I set schema extensions', ext);",
        '      exception when feature_not_supported or object_not_in_prerequisite_state then',
        "        raise notice 'left extension % in public: %', ext, sqlerrm;",
        '      end;',
        '    end if;',
        '  end loop;',
        'end $$;',
      )
    }
    // Supabase pins pg_net to the schema it was made in, and all of its objects live in `net`, so
    // nothing of it sits in public. Moving it means re-creating it, which clears its request queue
    // and response log and restarts its request ids: a person's choice, so commented out.
    if (exts.includes('pg_net')) {
      out.push('-- pg_net cannot change schema, and its functions and tables all live in the net schema, so\n-- nothing of it is in public. Most apps accept this finding. To move it anyway (this clears its\n-- request queue and response log, and restarts its request ids):\n-- drop extension if exists pg_net;\n-- create extension pg_net with schema extensions;')
    }
    return out.length ? out.join('\n') : null
  }
  if ((lint === 'pg_graphql_anon_table_exposed' || lint === 'pg_graphql_authenticated_table_exposed') && names.length) {
    return [
      '-- These tables show up in the GraphQL schema for that role. If your app does not use',
      "-- Supabase's GraphQL API (/graphql/v1), turn it off. Row level security still applies either way.",
      '-- drop extension if exists pg_graphql;',
      '-- If it does use GraphQL, revoke select from the role on the tables it does not need instead.',
    ].join('\n')
  }
  if ((lint === 'authenticated_security_definer_function_executable' || lint === 'anon_security_definer_function_executable') && names.length) {
    const role = lint.startsWith('anon') ? 'anon' : 'authenticated'
    return [
      `-- Keep EXECUTE only on the functions your app calls as ${role === 'anon' ? 'a signed-out user' : 'a signed-in user'}, or that your policies use.`,
      '-- For the rest (called from your server with the service key), revoke it:',
      ...names.map((n) => `-- revoke execute on function ${n} from public, ${role};`),
    ].join('\n')
  }
  return null
}

/**
 * Advisor lints become findings. A lint that names a table, view or bucket
 * Mushi's own rule already flagged joins that finding (one report). The rest
 * are one finding per lint name, listing what it names.
 */
export function mergeAdvisors(findings: SecFinding[], advisors: readonly AdvisorLint[]): SecFinding[] {
  const out = [...findings]
  const byKey = new Map(out.map((f) => [f.key, f]))
  const grouped = new Map<string, { lint: AdvisorLint; targets: string[]; qualified: AdvisorTarget[]; seen: Set<string> }>()
  for (const a of advisors) {
    if (!a?.name) continue
    const rule = ADVISOR_TO_RULE[a.name]
    const target = a.metadata?.name ?? null
    if (rule && target) {
      const kind = rule === 'bucket_public_listing' ? 'bucket' : rule === 'view_bypasses_rls' ? 'view' : 'table'
      const existing = byKey.get(keyFor(rule, `${kind}:${target}`))
      if (existing) {
        if (!existing.advisors.includes(a.name)) existing.advisors.push(a.name)
        continue
      }
    }
    const g = grouped.get(a.name) ?? { lint: a, targets: [], qualified: [], seen: new Set<string>() }
    if (target && !g.seen.has(target)) {
      g.seen.add(target)
      // Up to what an acceptance can name, so a lint with more than a page of targets can still be accepted.
      if (g.targets.length < MAX_ADVISOR_TARGETS) {
        g.targets.push(target)
        g.qualified.push({ schema: a.metadata?.schema ?? 'public', name: target, args: a.metadata?.arguments ?? null })
      }
    }
    grouped.set(a.name, g)
  }
  for (const [name, g] of grouped) {
    const where = g.targets.length ? ` (${g.targets.slice(0, 5).join(', ')}${g.seen.size > 5 ? `, and ${g.seen.size - 5} more` : ''})` : ''
    const f = baseFinding(
      'supabase_advisor', 'advisor', name, advisorSeverity(g.lint.level),
      `${String(g.lint.title ?? name.replace(/_/g, ' ')).slice(0, 160)}${where}.`,
      { lint: name, level: g.lint.level ?? null, targets: g.targets, targetCount: g.seen.size, remediation: advisorRemediationUrl(g.lint.remediation) },
      migrationForAdvisor(name, g.qualified),
    )
    f.title = `Supabase advisor: ${String(g.lint.title ?? name.replace(/_/g, ' ')).slice(0, 120)}`
    f.advisors = [name]
    out.push(f)
  }
  return out
}

/** Secret keys in the live site's JavaScript. Seeing it served is the live evidence. */
export function evaluateServedKeys(hits: readonly ServedKeyHit[], site: string, at: string): SecFinding[] {
  const byFp = new Map<string, ServedKeyHit[]>()
  for (const h of hits) byFp.set(h.fingerprint, [...(byFp.get(h.fingerprint) ?? []), h])
  const out: SecFinding[] = []
  for (const [fp, hs] of byFp) {
    const first = hs[0]!
    const f = baseFinding(
      'secret_key_in_client', 'site', `${first.kind}:${fp}`, ruleOf('secret_key_in_client').severity,
      `Your live site serves a Supabase ${first.kind} in ${first.path}:${first.line}. Anyone who opens the site can copy it.`,
      { site, files: hs.slice(0, 5).map((h) => `${h.path}:${h.line}`), kind: first.kind, fingerprint: fp },
      null,
    )
    f.evidence = { kind: 'served_bundle', at, reproduced: true, detail: `Seen in ${hs.length} served file${hs.length === 1 ? '' : 's'} (key fingerprint ${fp}).` }
    out.push(f)
  }
  return out
}

/** Every catalog detector over one snapshot. Missing inputs are reported by the caller as "not checked". */
export function evaluateSnapshot(s: SecuritySnapshot): SecFinding[] {
  const rel = s.relations ?? []
  const own = [
    ...(s.relations ? evaluateRlsOff(rel) : []),
    ...(s.relations && s.policies ? evaluatePolicies(rel, s.policies) : []),
    ...(s.relations ? evaluateViews(rel) : []),
    ...(s.buckets && s.storagePolicies ? evaluateBuckets(s.buckets, s.storagePolicies) : []),
  ]
  return s.advisors ? mergeAdvisors(own, s.advisors) : own
}

// ── Per-app overrides ────────────────────────────────────────────────────────

/** A person's choice, stored in security_check_settings.overrides.tenancy (console only, audited). */
export type TenancyChoice =
  | { column: string; root: string; confirmed: true; at?: string | null }
  | { none: true; at?: string | null }

/** Parse an untrusted stored choice; anything malformed is no choice. */
export function parseTenancyChoice(raw: unknown): TenancyChoice | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const at = typeof r.at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.at) ? r.at : null
  if (r.none === true) return { none: true, at }
  const ident = /^[a-z_][a-z0-9_]{0,62}$/
  if (r.confirmed === true && typeof r.column === 'string' && ident.test(r.column) && typeof r.root === 'string' && ident.test(r.root)) {
    return { column: r.column, root: r.root, confirmed: true, at }
  }
  return null
}


/** One app's choices, set by a person in the console (audited). */
export interface SecurityOverrides {
  rules?: Partial<Record<SecRuleId, { enabled?: boolean; severity?: SecSeverity; reason?: string | null }>>
  /** Targets a person accepted as meant to be this way: "table:x", "bucket:y", "advisor:z". */
  /**
   * `only`: for an advisor lint, the exact targets (functions, tables) that were
   * accepted. A target that shows up later is not covered, so the finding opens again.
   */
  accepted?: Array<{ target: string; reason?: string | null; at?: string | null; only?: string[] | null }>
  /** The tenancy model a person confirmed, or that the app has no tenants (tenancy.ts). */
  tenancy?: TenancyChoice | null
}

/** Parse untrusted JSON into overrides; unknown rules and "critical" are dropped. */
export function parseOverrides(raw: unknown): SecurityOverrides {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const out: SecurityOverrides = { rules: {}, accepted: [] }
  const rules = (o.rules && typeof o.rules === 'object' ? o.rules : {}) as Record<string, unknown>
  for (const id of SEC_RULE_IDS) {
    const r = rules[id] as Record<string, unknown> | undefined
    if (!r || typeof r !== 'object') continue
    const sev = typeof r.severity === 'string' && (['high', 'medium', 'low'] as string[]).includes(r.severity) ? (r.severity as SecSeverity) : undefined
    out.rules![id] = {
      ...(typeof r.enabled === 'boolean' ? { enabled: r.enabled } : {}),
      ...(sev ? { severity: sev } : {}),
      reason: typeof r.reason === 'string' ? r.reason.slice(0, 300) : null,
    }
  }
  for (const a of Array.isArray(o.accepted) ? o.accepted.slice(0, 200) : []) {
    const t = (a as Record<string, unknown>)?.target
    const at = (a as Record<string, unknown>)?.at
    if (typeof t === 'string' && /^(table|view|bucket|site|advisor|drift|tenancy):.{1,200}$/.test(t)) {
      out.accepted!.push({
        target: t,
        reason: typeof (a as Record<string, unknown>).reason === 'string' ? String((a as Record<string, unknown>).reason).slice(0, 300) : null,
        // The day a person accepted it (YYYY-MM-DD), so the console can show how old the choice is.
        at: typeof at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(at) ? at : null,
        only: Array.isArray((a as Record<string, unknown>).only)
          ? ((a as Record<string, unknown>).only as unknown[]).filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 200).slice(0, 500)
          : null,
      })
    }
  }
  // Every writer of the overrides goes through here, so the tenancy choice is kept with them.
  const tenancy = parseTenancyChoice(o.tenancy)
  if (tenancy) out.tenancy = tenancy
  return out
}

/**
 * Apply severity (with live evidence) and the app's overrides. A turned-off
 * rule or an accepted target keeps its finding in the list, marked accepted:
 * it is shown, never filed, and never closes a report.
 */
export function finalizeFindings(findings: readonly SecFinding[], overrides: SecurityOverrides): SecFinding[] {
  return findings.map((f) => {
    const rule = ruleOf(f.ruleId)
    const ov = overrides.rules?.[f.ruleId] ?? null
    const severity = decideSeverity(rule, f.baseSeverity, f.evidence, ov)
    const tableOf = f.ruleId === 'policy_open_write' ? `table:${String(f.facts.table ?? f.target.name)}` : null
    const acc = overrides.accepted?.find((a) => a.target === `${f.target.kind}:${f.target.name}` || (tableOf && a.target === tableOf))
    let accepted = ov?.enabled === false ? { reason: ov.reason ?? 'Rule turned off for this app.' } : acc ? { reason: acc.reason ?? 'Accepted for this app.', at: acc.at ?? null } : null
    let message = f.message
    let facts = f.facts
    // An advisor lint (or a list of live-only objects) accepted for named targets covers those targets only.
    if (accepted && ov?.enabled !== false && acc?.only && (f.target.kind === 'advisor' || f.target.kind === 'drift' || f.target.kind === 'tenancy')) {
      const targets = Array.isArray(f.facts.targets) ? (f.facts.targets as string[]) : []
      const count = typeof f.facts.targetCount === 'number' ? f.facts.targetCount : targets.length
      const added = targets.filter((t) => !acc.only!.includes(t))
      if (added.length > 0 || count > targets.length) {
        accepted = null
        facts = { ...f.facts, newSinceAccepted: added.slice(0, 20), acceptanceLapsed: true }
        message = `${f.message} Accepted on ${acc.at ?? 'an earlier day'} for ${acc.only.length}; new since then: ${added.length ? added.slice(0, 5).join(', ') : `${count - targets.length} more`}.`
      }
    }
    return { ...f, severity, accepted, message, facts }
  }).sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || a.key.localeCompare(b.key))
}

// ── Report text ──────────────────────────────────────────────────────────────

/** A "made outside your migrations" draft keeps each object's other choice behind these prefixes (drift.ts). */
export const DRIFT_KEEP_OFF = '-- keep| '
export const DRIFT_DROP_OFF = '-- drop| '

/**
 * The draft as the fix reads it: only each object's chosen lines. The report text the fix agent reads
 * is capped, so the commented-out other choice stays only in the full draft (environment, the page).
 */
export function compactDriftDraft(migration: string): string {
  return migration.split('\n').filter((l) => !l.startsWith(DRIFT_KEEP_OFF) && !l.startsWith(DRIFT_DROP_OFF)).join('\n')
}

/** The report a finding files. Fixed text from the rule pack and the catalog; no row data, no model. */
export function reportForSecFinding(f: SecFinding): { summary: string; description: string; severity: SecSeverity; pattern_key: string; component: string; environment: Record<string, unknown> } {
  const rule = ruleOf(f.ruleId)
  const lines = [
    f.message,
    '',
    `Why it matters: ${rule.why}`,
    '',
    f.evidence
      ? `Live test (${f.evidence.at}): ${f.evidence.detail}`
      : f.probe
        ? 'Live test: not run yet. This finding comes from your database settings only.'
        : f.ruleId === 'supabase_advisor'
          ? "Live test: none for this kind of finding. It comes from Supabase's security advisor."
          : 'Live test: none for this rule. This finding comes from your settings only.',
    f.advisors.length ? `Supabase's advisor says the same: ${f.advisors.join(', ')}.` : null,
    '',
    `How to fix: ${rule.fix}`,
    // The advisor rule's fix points at Supabase's own page for the lint; give it.
    typeof f.facts.remediation === 'string' ? `Supabase's steps: ${f.facts.remediation}` : null,
    f.migration ? `\nProposed migration (add it as a migration file in your repo, then apply it with your normal migration step):\n\`\`\`sql\n${f.ruleId === 'live_only' ? compactDriftDraft(f.migration) : f.migration}\n\`\`\`` : null,
    '',
    `How Mushi Mushi re-tests it: ${rule.retest}`,
  ].filter((l): l is string => l !== null)
  return {
    summary: f.title.slice(0, 200),
    description: lines.join('\n').slice(0, 8000),
    severity: f.severity,
    pattern_key: f.key,
    component: f.target.kind === 'site' ? 'client bundle' : f.target.kind === 'bucket' ? 'storage' : 'database',
    environment: {
      securityCheck: {
        ruleId: f.ruleId,
        rulesVersion: SECURITY_RULES_VERSION,
        target: f.target,
        facts: f.facts,
        probe: f.probe,
        evidence: f.evidence,
        advisors: f.advisors,
        migration: f.migration,
      },
    },
  }
}

/** What an empty result says. Never "secure": nothing found means only that. */
export function emptyResultSentence(notRun: ReadonlyArray<{ check: SecCheckId; reason: string }>): string {
  if (notRun.length === 0) return 'Nothing found in the checks that ran.'
  return `Nothing found in the checks that ran. Not checked: ${notRun.map((n) => SEC_CHECK_LABELS[n.check]).join(', ')}.`
}
