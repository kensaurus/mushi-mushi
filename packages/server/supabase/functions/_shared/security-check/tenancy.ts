/**
 * FILE: packages/server/supabase/functions/_shared/security-check/tenancy.ts
 * PURPOSE: The tenancy check (ADR 0095 amendment 2026-12-16): does one
 *          customer's data stay with that customer? Pure part: the
 *          read-only catalog SQL, the tenancy model (which column names the
 *          tenant, and its root table), and the detectors.
 *
 * Deterministic like the rest of the security check: catalog facts only, no
 * row contents, no model judgement, evidence (names) on every finding. A
 * catalog finding is at most "high" (decideSeverity in check.ts).
 *
 * Fails toward no finding: a policy the detector cannot judge (it calls a
 * function of the app's own) is counted as "not judged", never filed.
 *
 * Pure: no Deno globals, no I/O.
 */

import { baseFinding, qi, isTrueExpr, sensitiveColumns, type SecFinding, type SecRuleId, type SecSeverity, type TenancyChoice } from './check.ts'

export { parseTenancyChoice, type TenancyChoice } from './check.ts'

/** Column names that usually name the tenant a row belongs to. */
export const TENANT_COLUMNS = ['tenant_id', 'organization_id', 'org_id', 'account_id', 'workspace_id', 'team_id', 'household_id', 'project_id', 'company_id', 'business_id'] as const

const TENANT_COLUMN_SQL = TENANT_COLUMNS.map((c) => `'${c}'`).join(', ')

/** Tables that carry a tenant-looking column count as a tenant model only from this many up. */
export const MIN_TENANT_TABLES = 3

/**
 * The catalog the tenancy check reads, in one read-only SELECT through the
 * hosted Supabase MCP (read_only=true). Only tables that carry a
 * tenant-looking column, and the tables their foreign keys point at, so the
 * answer stays small on a database with hundreds of tables. Only permissive
 * policies that a client role (anon, authenticated, public) is named in:
 * a restrictive policy grants nothing, and service_role skips row level
 * security anyway.
 */
export const SQL_TENANCY_CATALOG = `
with cand as (
  select distinct c.oid
    from pg_class c
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
     and a.attname in (${TENANT_COLUMN_SQL})
), t as (
  select c.oid, c.relname as name from pg_class c where c.oid in (select oid from cand)
  union
  select rc.oid, rc.relname from pg_constraint k join pg_class rc on rc.oid = k.confrelid
   where k.contype = 'f' and k.conrelid in (select oid from cand) and rc.relnamespace = 'public'::regnamespace and rc.relkind in ('r', 'p')
)
select jsonb_build_object(
  'tables', coalesce((select jsonb_agg(jsonb_build_object(
      'name', t.name, 'rls', c.relrowsecurity, 'force', c.relforcerowsecurity, 'owner', pg_get_userbyid(c.relowner),
      'columns', coalesce((select jsonb_agg(a.attname order by a.attnum) from pg_attribute a where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped), '[]'::jsonb),
      'uuidColumns', coalesce((select jsonb_agg(a.attname order by a.attnum) from pg_attribute a where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped and a.atttypid = 'uuid'::regtype), '[]'::jsonb),
      'grants', jsonb_build_object(
        'select', has_table_privilege('anon', t.oid, 'SELECT') or has_table_privilege('authenticated', t.oid, 'SELECT'),
        'insert', has_table_privilege('anon', t.oid, 'INSERT') or has_table_privilege('authenticated', t.oid, 'INSERT'),
        'update', has_table_privilege('anon', t.oid, 'UPDATE') or has_table_privilege('authenticated', t.oid, 'UPDATE'),
        'delete', has_table_privilege('anon', t.oid, 'DELETE') or has_table_privilege('authenticated', t.oid, 'DELETE')),
      'writableTenantColumns', coalesce((select jsonb_agg(a.attname order by a.attnum) from pg_attribute a
         where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped and a.attname in (${TENANT_COLUMN_SQL})
           and (has_column_privilege('anon', t.oid, a.attnum, 'INSERT') or has_column_privilege('authenticated', t.oid, a.attnum, 'INSERT')
             or has_column_privilege('anon', t.oid, a.attnum, 'UPDATE') or has_column_privilege('authenticated', t.oid, a.attnum, 'UPDATE'))), '[]'::jsonb),
      'triggerColumns', coalesce((select jsonb_agg(distinct col) from pg_trigger tg join pg_proc pr on pr.oid = tg.tgfoid
         cross join unnest(array[${TENANT_COLUMN_SQL}]) col
         where tg.tgrelid = t.oid and not tg.tgisinternal and pr.prosrc ~ ('\\m' || col || '\\M')), '[]'::jsonb)
    ) order by t.name) from t join pg_class c on c.oid = t.oid), '[]'::jsonb),
  'fks', coalesce((select jsonb_agg(jsonb_build_object(
      'table', t.name,
      'columns', (select jsonb_agg(a.attname order by u.i) from unnest(k.conkey) with ordinality u(n, i) join pg_attribute a on a.attrelid = k.conrelid and a.attnum = u.n),
      'refSchema', rn.nspname, 'refTable', rc.relname,
      'refColumns', (select jsonb_agg(a.attname order by u.i) from unnest(k.confkey) with ordinality u(n, i) join pg_attribute a on a.attrelid = k.confrelid and a.attnum = u.n),
      'onDelete', k.confdeltype::text,
      'matchType', k.confmatchtype::text, 'validated', k.convalidated,
      'notNull', coalesce((select jsonb_agg(a.attname order by u.i) from unnest(k.conkey) with ordinality u(n, i) join pg_attribute a on a.attrelid = k.conrelid and a.attnum = u.n where a.attnotnull), '[]'::jsonb)
    ) order by t.name, k.conname) from pg_constraint k join t on t.oid = k.conrelid join pg_class rc on rc.oid = k.confrelid join pg_namespace rn on rn.oid = rc.relnamespace
     where k.contype = 'f'), '[]'::jsonb),
  'checks', coalesce((select jsonb_agg(jsonb_build_object('table', t.name, 'def', pg_get_constraintdef(k.oid), 'validated', k.convalidated) order by t.name, k.conname)
      from pg_constraint k join t on t.oid = k.conrelid
     where k.contype = 'c' and pg_get_constraintdef(k.oid) ~ 'IS NOT NULL'), '[]'::jsonb),
  'leading', coalesce((select jsonb_agg(jsonb_build_object('table', x.name, 'columns', x.cols) order by x.name) from (
      select t.name, jsonb_agg(distinct left(pg_get_indexdef(i.indexrelid, 1, true), 200)) as cols
        from pg_index i join t on t.oid = i.indrelid
       group by t.name) x), '[]'::jsonb),
  'uniques', coalesce((select jsonb_agg(jsonb_build_object(
      'table', t.name, 'name', ic.relname, 'partial', i.indpred is not null,
      'columns', (select jsonb_agg(coalesce(a.attname, '(expr)') order by u.i) from unnest(i.indkey[0:i.indnkeyatts - 1]) with ordinality u(n, i) left join pg_attribute a on a.attrelid = i.indrelid and a.attnum = u.n and u.n > 0),
      'types', (select jsonb_agg(coalesce(format_type(a.atttypid, null), '') order by u.i) from unnest(i.indkey[0:i.indnkeyatts - 1]) with ordinality u(n, i) left join pg_attribute a on a.attrelid = i.indrelid and a.attnum = u.n and u.n > 0),
      'generated', (select coalesce(bool_or(a.attidentity <> '' or a.attgenerated <> '' or coalesce(pg_get_expr(d.adbin, d.adrelid), '') ~* '(nextval|gen_random|uuid_generate)'), false)
                      from unnest(i.indkey[0:i.indnkeyatts - 1]) u(n) join pg_attribute a on a.attrelid = i.indrelid and a.attnum = u.n
                      left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum)
    ) order by t.name, ic.relname) from pg_index i join t on t.oid = i.indrelid join pg_class ic on ic.oid = i.indexrelid
     where i.indisunique and not i.indisprimary), '[]'::jsonb),
  'policies', coalesce((select jsonb_agg(jsonb_build_object(
      'table', p.tablename, 'name', p.policyname, 'roles', to_jsonb(p.roles::text[]), 'cmd', p.cmd,
      'qual', left(p.qual, 2000), 'withCheck', left(p.with_check, 2000)
    ) order by p.tablename, p.policyname) from pg_policies p
     where p.schemaname = 'public' and p.permissive = 'PERMISSIVE' and p.roles && array['anon', 'authenticated', 'public']::name[]
       and p.tablename in (select name from t)), '[]'::jsonb),
  'metadataPolicies', coalesce((select jsonb_agg(jsonb_build_object('table', p.tablename, 'name', p.policyname) order by p.tablename, p.policyname)
     from pg_policies p where p.schemaname = 'public' and (coalesce(p.qual, '') || ' ' || coalesce(p.with_check, '')) ~* '(raw_user_meta_data|user_metadata)'), '[]'::jsonb),
  'metadataFunctions', coalesce((select jsonb_agg(jsonb_build_object(
      'schema', n.nspname, 'name', f.proname,
      'keys', coalesce((select jsonb_agg(distinct m[1]) from regexp_matches(f.prosrc, '(?:raw_user_meta_data|user_metadata)\\s*->>?\\s*''([A-Za-z_]+)''', 'g') m), '[]'::jsonb)
    ) order by n.nspname, f.proname)
     from pg_proc f join pg_namespace n on n.oid = f.pronamespace
    where n.nspname not in ('pg_catalog', 'information_schema', 'auth', 'storage', 'realtime', 'extensions', 'graphql', 'graphql_public', 'vault', 'pgsodium', 'net', 'cron', 'supabase_functions', 'supabase_migrations', 'pgbouncer')
      and n.nspname !~ '^pg_' and f.prokind = 'f' and f.prosrc ~* '(raw_user_meta_data|user_metadata)'
      and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = f.oid and d.deptype = 'e')), '[]'::jsonb),
  'loginRoles', coalesce((select jsonb_agg(jsonb_build_object('name', r.rolname, 'bypassRls', r.rolbypassrls, 'super', r.rolsuper) order by r.rolname)
     from pg_roles r where r.rolcanlogin and r.rolname !~ '^pg_'), '[]'::jsonb)
) as tenancy
`.trim()

// ── Inputs ───────────────────────────────────────────────────────────────────

export interface TenancyTable {
  name: string
  rls: boolean
  force: boolean
  owner: string
  columns: string[]
  uuidColumns: string[]
  /** What anon or authenticated may do with the table (table grants). */
  grants: { select: boolean; insert: boolean; update: boolean; delete: boolean }
  /** Tenant-looking columns anon or authenticated may insert or update (column grants included). */
  writableTenantColumns?: string[]
  /** Tenant-looking columns a trigger function on the table reads or sets (it may copy or check them). */
  triggerColumns?: string[]
}

export interface TenancyFk {
  table: string
  columns: string[]
  refSchema: string
  refTable: string
  refColumns: string[]
  /** pg_constraint.confdeltype: a no action, r restrict, c cascade, n set null, d set default. */
  onDelete: string
  /** pg_constraint.confmatchtype: f MATCH FULL, s MATCH SIMPLE (the default), p MATCH PARTIAL. Absent on older catalogs. */
  matchType?: string
  /** pg_constraint.convalidated: false for a key added NOT VALID and not validated since (old rows unchecked). */
  validated?: boolean
  /** The key's own columns that are NOT NULL. */
  notNull?: string[]
}

/** A table's CHECK constraint, as pg_get_constraintdef prints it (only those that say IS NOT NULL). */
export interface TenancyCheck {
  table: string
  def: string
  validated: boolean
}

export interface TenancyUnique {
  table: string
  name: string
  partial: boolean
  columns: string[]
  /** format_type of each column ('' for an expression). */
  types?: string[]
  /** A column of the key is made by the database (identity, generated, a sequence or a random default). */
  generated?: boolean
}

export interface TenancyPolicy {
  table: string
  name: string
  roles: string[]
  cmd: string
  qual: string | null
  withCheck: string | null
}

export interface TenancyCatalog {
  tables: TenancyTable[]
  fks: TenancyFk[]
  /** Absent on catalogs read before it existed. */
  checks?: TenancyCheck[]
  /** Per table, the first key of each of its indexes: a column name, or an expression's text. */
  leading: Array<{ table: string; columns: string[] }>
  uniques: TenancyUnique[]
  policies: TenancyPolicy[]
  metadataPolicies: Array<{ table: string; name: string }>
  /** Functions that read user_metadata, with the keys they read (`raw_user_meta_data ->> 'key'`). */
  metadataFunctions: Array<{ schema: string; name: string; keys: string[] }>
  loginRoles: Array<{ name: string; bypassRls: boolean; super: boolean }>
}

/** The tenancy model: which column names the tenant, and the table it points at. */
export interface TenancyModel {
  column: string
  root: string
  /** The root's own tenant (projects.organization_id → organizations), when it has one. */
  parent: { column: string; root: string } | null
  /** The column of the root table that names its owner (companies.owner_id), when it has one. */
  rootOwner: string | null
  /** The column of the root its foreign keys point at (usually id). */
  rootKey: string
  /** Tables that carry the tenant column (the root itself excluded). */
  tables: string[]
  source: 'detected' | 'confirmed'
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Columns that name a row's owner when no foreign key says so (as check.ts). */
const OWNER_NAME = /^(user_id|owner_id|profile_id|author_id|created_by|member_id|uid|owner_user_id)$/i

/** Login roles Supabase itself makes and runs. */
const SUPABASE_ROLES = new Set(['postgres', 'authenticator', 'pgbouncer', 'dashboard_user', 'cli_login_postgres'])
function isSupabaseRole(name: string): boolean {
  return SUPABASE_ROLES.has(name) || name.startsWith('supabase_') || name.startsWith('pgsodium')
}

const CLIENT_ROLES = new Set(['anon', 'authenticated', 'public'])

/** Unique columns a person types, which two tenants may each want. */
const PERSON_TYPED = /^(slug|e?mail|email_address|username|user_name|handle|subdomain|domain|display_name|name|title|code)$|_(slug|email|handle|subdomain|domain)$/i
/** Keys built by the app to be unique, never typed: dedup keys, hashes, tokens. */
/** Tables that keep rows after their tenant is gone on purpose (audit trails, archives). */
const KEPT_BY_DESIGN = /(^|_)(audit|audits|archive|archives|history|histories|tombstone|tombstones)(_|$)|_log$|_logs$/i

const MADE_KEY = /(^|_)(dedup|dedupe|idempotency|hash|token|nonce|fingerprint|key)(_|$)/i
/** A user_metadata key that names a tenant or a role: reading it for access lets a user choose. */
const ACCESS_KEY = /(^|_)(role|roles|admin|is_admin|tenant|org|organization|company|workspace|team|account|household|project|business)(_id|_ids|_slug)?$/i

/** Per-tenant counters (invoice 1, 2, 3 …) when the column is a number. */
const COUNTER = /(^|_)(number|no|num|seq|sequence)$/i

/** `expr` names `col` as an identifier (not as part of a longer name). */
export function mentions(expr: string | null | undefined, col: string): boolean {
  if (!expr) return false
  return new RegExp(`(^|[^A-Za-z0-9_])${col.replace(/[^A-Za-z0-9_]/g, '')}($|[^A-Za-z0-9_])`).test(expr)
}

/**
 * Only the service role passes: `auth.role() = 'service_role'` and its spellings. No client
 * session has that role, so the policy grants a client nothing.
 */
export function serviceRoleOnly(expr: string | null | undefined): boolean {
  if (!expr) return false
  const e = expr.replace(/[\s()]/g, '').toLowerCase().replace(/::text/g, '')
  const who = "(?:selectauth\\.roleasrole|auth\\.role|selectauth\\.jwtasjwt->>'role'|auth\\.jwt->>'role'|current_user|current_setting'request\\.jwt\\.claim\\.role'(?:,true)?)"
  return new RegExp(`^(?:${who}='service_role'|'service_role'=${who})$`).test(e)
}

/** `false`, `(false)`: the policy grants nothing. */
export function isFalseExpr(expr: string | null | undefined): boolean {
  return expr != null && expr.replace(/[\s()]/g, '').toLowerCase() === 'false'
}

/**
 * The only thing the expression reads about the caller is a claim under app_metadata, which only
 * the app's server can set (`auth.jwt() -> 'app_metadata' ->> 'role' = 'super_admin'`).
 */
export function appMetadataOnly(expr: string): boolean {
  if (!/app_metadata/i.test(expr) || /user_metadata/i.test(expr)) return false
  const withoutClaim = expr.replace(/auth\s*\.\s*jwt\s*\(\s*\)(\s+AS\s+jwt)?\s*\)?\s*->>?\s*'app_metadata'(::text)?/gi, '')
  return !dependsOnCaller(withoutClaim)
}

/** The expression reads who the caller is (auth.*, the request's settings, the current user). */
function dependsOnCaller(expr: string): boolean {
  return /auth\s*\.\s*[a-z_]+\s*\(|current_setting\s*\(|current_user|session_user/i.test(expr)
}

/** The caller is named: auth.uid(), auth.jwt() or auth.email(). */
function namesCaller(expr: string): boolean {
  return /auth\s*\.\s*(uid|jwt|email)\s*\(/i.test(expr)
}

/** SQL words and built-ins that look like calls but run no code of the app's. */
const KNOWN_CALLS = new Set([
  'exists', 'in', 'any', 'all', 'some', 'select', 'array', 'row', 'cast', 'coalesce', 'nullif', 'greatest', 'least',
  'lower', 'upper', 'trim', 'btrim', 'length', 'now', 'current_setting', 'current_user', 'session_user', 'jsonb_array_elements_text',
  'json_array_elements_text', 'jsonb_extract_path_text', 'unnest', 'and', 'or', 'not', 'is', 'as', 'where', 'from', 'on', 'when',
  'then', 'else', 'case', 'values', 'uid', 'jwt', 'email', 'role', 'to_jsonb', 'array_append', 'array_position', 'date_trunc',
])

/** The functions of the app's own that an expression calls (auth.* and SQL built-ins left out). */
export function ownCalls(expr: string | null | undefined): string[] {
  if (!expr) return []
  const out = new Set<string>()
  for (const m of expr.matchAll(/([A-Za-z_][A-Za-z0-9_]*\s*\.\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
    const schema = (m[1] ?? '').replace(/[\s.]/g, '').toLowerCase()
    const name = m[2]!.toLowerCase()
    if (schema === 'auth' || schema === 'pg_catalog' || KNOWN_CALLS.has(name)) continue
    out.add(schema ? `${schema}.${name}` : name)
  }
  return [...out]
}

/**
 * Does composite key `o` hold every row that key `k` lets point at the same parent, so no row can point into
 * another tenant? Only when all of this is true (2026-12-17: a fix kept MATCH SIMPLE keys on a nullable
 * company_id, and 34 rows with company_id NULL went past them):
 * - same table and parent, and o maps each of k's columns to the same parent column;
 * - o maps the app's tenant column to the parent's same column (not to an id or an owner). In an app with
 *   two levels (projects under organizations) the wider one is not enough: (organization_id, parent_id)
 *   still lets a row point at another project of the same organization;
 * - o is validated: a key added NOT VALID never checked the rows already there;
 * - o is MATCH FULL, or none of its other columns can be NULL while k's are set: MATCH SIMPLE skips
 *   the check for a row with any NULL in the key. Each is NOT NULL, or a validated CHECK on the table
 *   says so (checkKeepsNotNull).
 * A catalog without these fields (older reads) never counts as covered. @internal Exported for unit tests.
 */
export function tenantKeyCovers(o: TenancyFk, k: TenancyFk, tenantColumn: string, parentColumns: readonly string[], checks: readonly TenancyCheck[] = []): boolean {
  if (o.table !== k.table || o.refSchema !== k.refSchema || o.refTable !== k.refTable) return false
  if (o.validated !== true) return false
  if (!k.columns.every((c, i) => { const j = o.columns.indexOf(c); return j >= 0 && o.refColumns[j] === k.refColumns[i] })) return false
  const at = o.columns.indexOf(tenantColumn)
  if (at < 0 || o.refColumns[at] !== tenantColumn || !parentColumns.includes(tenantColumn)) return false
  if (o.matchType === 'f') return true
  return o.columns.every((c) => k.columns.includes(c) || (o.notNull ?? []).includes(c) || checks.some((x) => x.table === k.table && checkKeepsNotNull(x, k.columns, c)))
}

const IDENT = '(?:"(?:[^"]|"")+"|[a-z_][a-z0-9_$]*)'
const NOT_NULL_WITH_REF = new RegExp(`^CHECK \\(\\(((?:\\(${IDENT} IS NULL\\) OR )+)\\((${IDENT}) IS NOT NULL\\)\\)\\)$`)
const unquoted = (name: string) => (name.startsWith('"') ? name.slice(1, -1).replace(/""/g, '"') : name)

/**
 * Does this CHECK keep `column` set on every row whose `refColumns` are all set? Only a validated one of
 * exactly this shape, as Postgres prints it: CHECK (((ref IS NULL) OR (column IS NOT NULL))), with one
 * IS NULL per reference column. Any other expression is not judged, so it never counts.
 * @internal Exported for unit tests.
 */
export function checkKeepsNotNull(check: TenancyCheck, refColumns: readonly string[], column: string): boolean {
  if (check.validated !== true) return false
  const m = NOT_NULL_WITH_REF.exec(check.def)
  if (!m || unquoted(m[2]!) !== column) return false
  const refs = [...m[1]!.matchAll(new RegExp(`\\((${IDENT}) IS NULL\\) OR `, 'g'))].map((x) => unquoted(x[1]!))
  return refs.length === refColumns.length && refColumns.every((c) => refs.includes(c))
}

/** Owner columns of a table: foreign keys to auth.users, then conventional names. */
function ownerColumns(t: TenancyTable, fks: readonly TenancyFk[]): string[] {
  const viaFk = fks.filter((k) => k.table === t.name && k.refSchema === 'auth' && k.refTable === 'users' && k.columns.length === 1).map((k) => k.columns[0]!)
  return [...new Set([...viaFk, ...t.columns.filter((c) => OWNER_NAME.test(c))])]
}

/** The expression a policy uses for reading rows, and for writing them. */
function readExpr(p: TenancyPolicy): string | null {
  return p.cmd === 'INSERT' ? null : p.qual
}
function writeExpr(p: TenancyPolicy): string | null {
  if (p.cmd === 'INSERT') return p.withCheck
  if (p.cmd === 'UPDATE' || p.cmd === 'ALL') return p.withCheck ?? p.qual
  return null
}

function grantFor(t: TenancyTable, cmd: string): boolean {
  if (cmd === 'SELECT') return t.grants.select
  if (cmd === 'INSERT') return t.grants.insert
  if (cmd === 'UPDATE') return t.grants.update
  if (cmd === 'DELETE') return t.grants.delete
  return t.grants.select || t.grants.insert || t.grants.update || t.grants.delete
}

/**
 * How the page names one tenant: the root table's name without the prefix every tenant table
 * shares (yen_yen_workspaces → workspace), in the singular.
 */
export function tenantNoun(model: Pick<TenancyModel, 'root' | 'tables'>): string {
  const names = [model.root, ...model.tables]
  let prefix = names[0] ?? ''
  for (const n of names) while (prefix && !n.startsWith(prefix)) prefix = prefix.slice(0, -1)
  prefix = prefix.slice(0, prefix.lastIndexOf('_') + 1)
  const bare = prefix && model.root.length > prefix.length ? model.root.slice(prefix.length) : model.root
  return singular(bare).replace(/_/g, ' ')
}

/** companies → company, workspaces → workspace. */
export function singular(table: string): string {
  if (/ies$/.test(table)) return table.replace(/ies$/, 'y')
  if (/(ss|sh|ch|x)es$/.test(table)) return table.replace(/es$/, '')
  if (/s$/.test(table) && !/ss$/.test(table)) return table.replace(/s$/, '')
  return table
}

function list(xs: readonly string[], n = 5): string {
  return `${xs.slice(0, n).join(', ')}${xs.length > n ? `, and ${xs.length - n} more` : ''}`
}

// ── The model ────────────────────────────────────────────────────────────────

export interface TenancyDetection {
  model: TenancyModel | null
  /** Why there is no model, in plain words, when there is none. */
  reason: string | null
  /** Every candidate seen: column, root, and how many tables point a foreign key at it. */
  candidates: Array<{ column: string; root: string; tables: number }>
}

/**
 * The tenancy model of one app. A confirmed choice wins. Otherwise the tenant
 * column is the tenant-looking column that the most tables point at one root
 * table with (at least MIN_TENANT_TABLES); a tie is no model. `scope`, when
 * given, limits the tables to this app's own (a database shared by several
 * apps).
 */
export function detectTenancyModel(cat: TenancyCatalog, choice: TenancyChoice | null, scope?: ReadonlySet<string> | null): TenancyDetection {
  const inScope = (name: string) => !scope || scope.has(name)
  const tables = cat.tables.filter((t) => inScope(t.name))
  const tally = new Map<string, { column: string; root: string; tables: Set<string>; key: string }>()
  for (const k of cat.fks) {
    if (k.columns.length !== 1 || k.refSchema !== 'public' || k.refTable === k.table || !inScope(k.table)) continue
    const col = k.columns[0]!
    if (!(TENANT_COLUMNS as readonly string[]).includes(col)) continue
    const id = `${col}→${k.refTable}`
    const e = tally.get(id) ?? { column: col, root: k.refTable, tables: new Set<string>(), key: k.refColumns[0] ?? 'id' }
    e.tables.add(k.table)
    tally.set(id, e)
  }
  const candidates = [...tally.values()].map((e) => ({ column: e.column, root: e.root, tables: e.tables.size })).sort((a, b) => b.tables - a.tables || a.column.localeCompare(b.column))

  const build = (column: string, root: string, source: TenancyModel['source']): TenancyModel | null => {
    const rootTable = cat.tables.find((t) => t.name === root)
    if (!rootTable) return null
    const parentFk = cat.fks.find((k) => k.table === root && k.columns.length === 1 && k.refSchema === 'public' && k.refTable !== root && (TENANT_COLUMNS as readonly string[]).includes(k.columns[0]!))
    const rootOwners = ownerColumns(rootTable, cat.fks)
    const keyFk = cat.fks.find((k) => k.columns.length === 1 && k.columns[0] === column && k.refTable === root)
    return {
      column,
      root,
      parent: parentFk ? { column: parentFk.columns[0]!, root: parentFk.refTable } : null,
      rootOwner: rootOwners[0] ?? null,
      rootKey: keyFk?.refColumns[0] ?? 'id',
      tables: tables.filter((t) => t.name !== root && t.columns.includes(column)).map((t) => t.name).sort(),
      source,
    }
  }

  if (choice && 'none' in choice) return { model: null, reason: 'Marked as an app with no tenants: each row belongs to one user.', candidates }
  if (choice && 'confirmed' in choice) {
    const m = build(choice.column, choice.root, 'confirmed')
    return m ? { model: m, reason: null, candidates } : { model: null, reason: `The confirmed tenant table public.${choice.root} is not in this database.`, candidates }
  }
  const best = candidates[0]
  if (!best || best.tables < MIN_TENANT_TABLES) return { model: null, reason: 'No column names a tenant on enough tables: this reads as an app where each row belongs to one user.', candidates }
  const tie = candidates.find((c) => c !== best && c.tables === best.tables)
  if (tie) return { model: null, reason: `Two columns could name the tenant (${best.column} and ${tie.column}). Confirm which one on the page "Is it safe to ship?".`, candidates }
  return { model: build(best.column, best.root, 'detected'), reason: null, candidates }
}

// ── Detectors ────────────────────────────────────────────────────────────────

/** One page mark per rule: how many tables pass and how many do not. */
export interface TenancyMark {
  ruleId: SecRuleId
  /** How many fail. */
  bad: number
  /** Out of how many tenant tables, for a rule judged per table; null for one judged on the app as a whole. */
  of: number | null
}

export interface TenancySummary {
  model: Pick<TenancyModel, 'column' | 'root' | 'parent' | 'source'> & { tables: number }
  marks: TenancyMark[]
  /** Facts shown, never filed. */
  facts: {
    /** Tenant tables whose rows stay when the tenant row is deleted (no cascade). */
    keptOnDelete: number
    /** Policies that call a function of the app's own, so the check could not judge them. */
    notJudged: string[]
    /** Client policies only a role your server sets (app_metadata) passes: an operator's way in. */
    roleGated: string[]
    /** Client policies that show every caller the same rows (visibility = 'public'): meant to be public. */
    publicSlices: string[]
    /** Audit, archive and history tables with no foreign key to the tenant: rows kept on purpose. */
    keptByDesign: string[]
    /** Tables with no foreign key to the tenant whose rows are deleted with a parent tenant row. */
    reachedViaParent: string[]
    /** Tables with a trigger that reads or sets the tenant column: not judged by the write and key rules. */
    triggerGuarded: string[]
    /** Foreign keys that could cross tenants but only your server writes: counted, not filed. */
    serverOnlyKeys: number
    /** On a shared database: login roles and functions that are database-wide, shown, not filed. */
    sharedNotFiled: string[]
  }
}

export interface TenancyContext {
  /** Lint names Supabase's advisor returned this run (null: the advisor was not read). */
  advisorLints: ReadonlySet<string> | null
  /** Keys of findings the other rules made this run, so one problem is filed once. */
  existingKeys: ReadonlySet<string>
  /**
   * Other apps use this database too. Login roles and functions belong to the whole database, so on a
   * shared one they are shown, never filed on this app (the drift check's lesson: one place per object).
   */
  shared?: boolean
}

const TENANCY_KIND = 'tenancy' as const

function grouped(ruleId: SecRuleId, name: string, base: SecSeverity, message: string, targets: string[], facts: Record<string, unknown>, migration: string | null): SecFinding {
  const f = baseFinding(ruleId, TENANCY_KIND, name, base, message, { ...facts, targets: targets.slice(0, 500), targetCount: targets.length }, migration)
  f.probe = null
  return f
}

/**
 * Every tenancy detector over one catalog and model. Findings carry the model
 * they were judged against (facts.model), so a later change of the model never
 * reads as a fix.
 */
export function evaluateTenancy(cat: TenancyCatalog, model: TenancyModel, ctx: TenancyContext): { findings: SecFinding[]; summary: TenancySummary } {
  const byName = new Map(cat.tables.map((t) => [t.name, t]))
  const tenantTables = model.tables.map((n) => byName.get(n)).filter((t): t is TenancyTable => Boolean(t))
  const tenantSet = new Set(model.tables)
  const tenantCols = [model.column, ...(model.parent ? [model.parent.column] : [])]
  const modelFacts = { column: model.column, root: model.root }
  const one = tenantNoun(model)
  const findings: SecFinding[] = []
  const marks: TenancyMark[] = []
  const notJudged: string[] = []
  const policiesOf = new Map<string, TenancyPolicy[]>()
  for (const p of cat.policies) policiesOf.set(p.table, [...(policiesOf.get(p.table) ?? []), p])
  // A trigger that reads or sets the tenant column may copy it from the parent row or check it.
  // The catalog cannot tell which, so such a table is not judged by the write and key rules.
  const guarded = (t: TenancyTable | undefined) => Boolean(t && (t.triggerColumns ?? []).some((c) => tenantCols.includes(c)))
  const triggerGuarded = tenantTables.filter(guarded).map((t) => t.name)
  const mark = (ruleId: SecRuleId, bad: number, perTable = true) => marks.push({ ruleId, bad, of: perTable ? tenantTables.length : null })

  // ── Row level security on every tenant table ──
  // A table a client role can reach is the rls_off_exposed rule's; this one is the rest.
  const rlsOff = tenantTables.filter((t) => !t.rls)
  const rlsOffHidden = rlsOff.filter((t) => !(t.grants.select || t.grants.insert || t.grants.update || t.grants.delete))
  mark('tenant_rls_off', rlsOff.length)
  if (rlsOffHidden.length) {
    findings.push(grouped(
      'tenant_rls_off', 'rls_off', 'medium',
      `Row level security is off on ${rlsOffHidden.length} table${rlsOffHidden.length === 1 ? '' : 's'} that hold${rlsOffHidden.length === 1 ? 's' : ''} ${model.column} (${list(rlsOffHidden.map((t) => t.name))}). Nothing in the database keeps one ${one}'s rows from another's if a grant or a role changes.`,
      rlsOffHidden.map((t) => t.name), { model: modelFacts },
      rlsOffHidden.slice(0, 50).map((t) => `alter table public.${qi(t.name)} enable row level security;\n-- Add policies on ${qi(model.column)} in the same migration if anything other than service_role reads public.${qi(t.name)}.`).join('\n'),
    ))
  }

  // ── Policies that name neither the tenant nor the row's owner ──
  const unscopedTables: string[] = []
  const publicSlices: string[] = []
  const roleGated: string[] = []
  const RANK = { ok: 0, unjudged: 1, role: 2, slice: 3, loose: 4, open: 5 } as const
  type Verdict = keyof typeof RANK
  for (const t of tenantTables) {
    if (!t.rls) continue
    const owners = ownerColumns(t, cat.fks)
    const loose: Array<{ policy: string; cmd: string; anon: boolean }> = []
    for (const p of policiesOf.get(t.name) ?? []) {
      if (!p.roles.some((r) => CLIENT_ROLES.has(r)) || !grantFor(t, p.cmd)) continue
      let verdict: Verdict = 'ok'
      for (const expr of p.cmd === 'ALL' ? [p.qual, writeExpr(p)] : [readExpr(p) ?? writeExpr(p)]) {
        const e = expr ?? 'true'
        // Only the service role passes it: no client session does.
        const v: Verdict = serviceRoleOnly(e) || isFalseExpr(e) ? 'ok'
          : isTrueExpr(e) ? 'open'
          : tenantCols.some((c) => mentions(e, c)) || (owners.some((c) => mentions(e, c)) && namesCaller(e)) ? 'ok'
          : ownCalls(e).length ? 'unjudged'
          // A role only your server can set (app_metadata): an operator's way in, shown, never filed.
          : appMetadataOnly(e) ? 'role'
          // The same rows for every caller (visibility = 'public'): a public slice, shown, never filed.
          : !dependsOnCaller(e) ? 'slice'
          : 'loose'
        if (RANK[v] > RANK[verdict]) verdict = v
      }
      if (verdict === 'unjudged') notJudged.push(`${t.name}.${p.name}`)
      else if (verdict === 'role') roleGated.push(`${t.name}.${p.name}`)
      else if (verdict === 'slice') publicSlices.push(`${t.name}.${p.name}`)
      else if (verdict === 'open') {
        // USING (true) on a table with an owner column is the policy_* rules' finding already.
        const taken = ['policy_public_read_user_data', 'policy_signed_in_read_all'].some((r) => ctx.existingKeys.has(`security_check:${r}:table:${t.name}`))
          || ctx.existingKeys.has(`security_check:policy_open_write:table:${t.name}.${p.cmd.toLowerCase()}`)
        if (!taken) loose.push({ policy: p.name, cmd: p.cmd, anon: p.roles.some((r) => r === 'anon' || r === 'public') })
      } else if (verdict === 'loose') loose.push({ policy: p.name, cmd: p.cmd, anon: p.roles.some((r) => r === 'anon' || r === 'public') })
    }
    if (!loose.length) continue
    unscopedTables.push(t.name)
    const reads = loose.some((l) => l.cmd === 'SELECT' || l.cmd === 'ALL')
    const changes = loose.some((l) => l.cmd === 'UPDATE' || l.cmd === 'DELETE' || l.cmd === 'ALL')
    const personal = sensitiveColumns(t.columns)
    // As the policy_* rules score a read of every row: personal-looking columns make it high.
    const sev: SecSeverity = changes || (reads && personal.length > 0) ? 'high' : 'medium'
    const who = loose.some((l) => l.anon) ? 'anyone with your public key' : 'any signed-in user'
    const f = baseFinding(
      'tenant_policy_unscoped', 'table', t.name, sev,
      `Polic${loose.length === 1 ? 'y' : 'ies'} ${list(loose.map((l) => `"${l.policy}" (${l.cmd})`), 4)} on public.${t.name} check${loose.length === 1 ? 's' : ''} neither ${list(tenantCols, 2)} nor the row's owner, so ${who} reaches the rows of every ${one}${personal.length ? `, including ${personal.slice(0, 4).join(', ')}` : ''}.`,
      { model: modelFacts, policies: loose.slice(0, 20).map(({ policy, cmd }) => ({ policy, cmd })), table: t.name, sensitiveColumns: personal },
      `-- A person writes this: scope each policy to the caller's ${one}, for example\n-- using (${qi(model.column)} in (select ${qi(model.rootKey)} from public.${qi(model.root)} where <the caller belongs to it>))\n${loose.slice(0, 20).map((l) => `-- policy "${l.policy}" (${l.cmd})`).join('\n')}`,
    )
    f.probe = null
    findings.push(f)
  }
  mark('tenant_policy_unscoped', unscopedTables.length)

  // ── Writes that bind the owner but not the tenant ──
  const unbound: string[] = []
  for (const t of tenantTables) {
    // The client must be able to set the tenant column itself (a column grant can withhold it).
    if (!t.rls || !(t.grants.insert || t.grants.update) || !(t.writableTenantColumns ?? [model.column]).includes(model.column) || guarded(t)) continue
    const owners = ownerColumns(t, cat.fks)
    const writes = (policiesOf.get(t.name) ?? []).filter((p) => p.roles.some((r) => CLIENT_ROLES.has(r)) && (p.cmd === 'INSERT' || p.cmd === 'UPDATE' || p.cmd === 'ALL') && grantFor(t, p.cmd))
    const bad = writes.some((p) => {
      const e = writeExpr(p)
      return Boolean(e) && !isTrueExpr(e) && owners.some((c) => mentions(e, c)) && namesCaller(e!) && !tenantCols.some((c) => mentions(e, c)) && ownCalls(e).length === 0
    })
    if (bad) unbound.push(t.name)
  }
  mark('tenant_write_unbound', unbound.length)
  if (unbound.length) {
    const draft = model.rootOwner
      ? [
          `-- Each block adds a restrictive policy: a row may name only a ${one} the caller owns (public.${qi(model.root)}.${qi(model.rootOwner)}).`,
          `-- If people other than the owner may write into a ${one} (members, shared access), widen the subquery before applying.`,
          ...unbound.slice(0, 50).flatMap((n) => {
            const check = `(${qi(model.column)} is null or ${qi(model.column)} in (select ${qi(model.rootKey)} from public.${qi(model.root)} where ${qi(model.rootOwner!)} = (select auth.uid())))`
            return [
              `create policy ${qi(`${n}_${model.column}_own_insert`.slice(0, 63))} on public.${qi(n)} as restrictive for insert to authenticated with check ${check};`,
              `create policy ${qi(`${n}_${model.column}_own_update`.slice(0, 63))} on public.${qi(n)} as restrictive for update to authenticated using (true) with check ${check};`,
            ]
          }),
        ].join('\n')
      : null
    findings.push(grouped(
      'tenant_write_unbound', 'write_unbound', 'medium',
      `On ${unbound.length} table${unbound.length === 1 ? '' : 's'} (${list(unbound)}) a signed-in user may write a row with any ${model.column}: the write policies check the row's owner but not that the ${one} is theirs. Anything that later reads by ${model.column} (your server, a report, an export) then shows that row inside another ${one}.`,
      unbound, { model: modelFacts }, draft,
    ))
  }

  // ── Authorization read from user_metadata (the user can edit it) ──
  // A policy that reads it (unless Supabase's advisor already said so), a policy that calls a
  // function that reads it, or a function that reads a tenant- or role-named key from it
  // (raw_user_meta_data ->> 'org_id'). Reading a name or a sign-up source is not access.
  // On a shared database only this app's own tables count, and functions (database-wide) are shown, not filed.
  const mine = (table: string) => !ctx.shared || tenantSet.has(table) || table === model.root
  const metaPolicies = ctx.advisorLints?.has('rls_references_user_metadata') ? [] : cat.metadataPolicies.filter((p) => mine(p.table)).map((p) => `${p.table}.${p.name}`)
  const fnNames = new Set(cat.metadataFunctions.map((f) => f.name.toLowerCase()))
  const callers = cat.policies.filter((p) => mine(p.table) && [...ownCalls(p.qual), ...ownCalls(p.withCheck)].some((c) => fnNames.has(c.split('.').pop()!))).map((p) => `${p.table}.${p.name}`)
  const accessFns = cat.metadataFunctions.filter((f) => (f.keys ?? []).some((k) => ACCESS_KEY.test(k))).map((f) => `function ${f.schema}.${f.name} (${f.keys.filter((k) => ACCESS_KEY.test(k)).join(', ')})`)
  const metaFns = ctx.shared ? [] : accessFns
  const meta = [...new Set([...metaPolicies, ...callers, ...metaFns])]
  mark('tenant_user_metadata', meta.length, false)
  if (meta.length) {
    findings.push(grouped(
      'tenant_user_metadata', 'user_metadata', 'high',
      `${list(meta)} read${meta.length === 1 ? 's' : ''} user_metadata to decide access or the ${one}. Any user can change their own user_metadata, so they can pick another ${one} or role.`,
      meta, { model: modelFacts }, null,
    ))
  }

  // ── Unique keys that are unique across all tenants ──
  const fkCols = new Map<string, Set<string>>()
  for (const k of cat.fks) for (const c of k.columns) fkCols.set(k.table, new Set([...(fkCols.get(k.table) ?? []), c]))
  const globalUniques: string[] = []
  for (const u of cat.uniques) {
    const t = byName.get(u.table)
    if (!t || !tenantSet.has(u.table)) continue
    const cols = u.columns.filter((c) => c !== '(expr)')
    if (!cols.length) continue
    const owners = ownerColumns(t, cat.fks)
    if (cols.some((c) => tenantCols.includes(c) || owners.includes(c))) continue
    // A key on a foreign key (one row per parent row) or on ids made by the database or another
    // system is unique everywhere by nature; a token or hash is meant to be.
    if (cols.some((c) => fkCols.get(u.table)?.has(c))) continue
    if (cols.every((c) => t.uuidColumns.includes(c)) || u.generated) continue
    // Only keys a person types (a slug, an email, a name, a code), or a per-tenant counter (an integer
    // number). A text "number" the app builds is often unique by construction (RB-<date>-<uuid part>),
    // which the catalog cannot tell from a typed one, so it is not judged.
    const types = u.types ?? []
    if (cols.some((c) => MADE_KEY.test(c))) continue
    // A table anyone may read through a policy names things in public (a published app's URL slug):
    // its key is meant to be unique everywhere.
    if (t.grants.select && (policiesOf.get(u.table) ?? []).some((p) => p.roles.some((r) => r === 'anon' || r === 'public') && (p.cmd === 'SELECT' || p.cmd === 'ALL'))) continue
    const typed = cols.some((c) => PERSON_TYPED.test(c))
    const counter = cols.some((c, i) => COUNTER.test(c) && /^(integer|bigint|smallint|numeric)/.test(types[i] ?? ''))
    if (!typed && !counter) continue
    globalUniques.push(`${u.table} (${cols.join(', ')})`)
  }
  mark('tenant_unique_global', globalUniques.length, false)
  if (globalUniques.length) {
    findings.push(grouped(
      'tenant_unique_global', 'unique_global', 'low',
      `${globalUniques.length} unique key${globalUniques.length === 1 ? '' : 's'} on tenant tables leave${globalUniques.length === 1 ? 's' : ''} out ${model.column} (${list(globalUniques)}). Two ${one}s cannot both use the same value, and the error a second one gets tells them the first one has it.`,
      globalUniques, { model: modelFacts },
      `-- A person picks the new key for each (usually ${qi(model.column)} first):\n${globalUniques.slice(0, 50).map((g) => `-- ${g} -> unique (${qi(model.column)}, ...)`).join('\n')}`,
    ))
  }

  // ── Foreign keys that can point into another tenant ──
  const crossing: string[] = []
  let serverOnlyKeys = 0
  const clientWrites = (t: TenancyTable | undefined) => Boolean(t && (t.grants.insert || t.grants.update)
    && (policiesOf.get(t.name) ?? []).some((p) => (p.cmd === 'INSERT' || p.cmd === 'UPDATE' || p.cmd === 'ALL') && !serviceRoleOnly(writeExpr(p)) && !isFalseExpr(writeExpr(p))))
  for (const k of cat.fks) {
    if (!tenantSet.has(k.table) || k.refSchema !== 'public' || k.refTable === model.root) continue
    if (!tenantSet.has(k.refTable) || guarded(byName.get(k.table))) continue
    if (k.columns.some((c) => tenantCols.includes(c))) continue
    // A second key on the same table that adds the tenant (company_id, parent_id → parent (company_id, id))
    // already keeps this one in: an old single-column key kept beside it is not judged on its own.
    if (cat.fks.some((o) => o !== k && tenantKeyCovers(o, k, model.column, byName.get(o.refTable)?.columns ?? [], cat.checks ?? []))) continue
    // A client write policy that checks the key's own column (account_id in (select … where workspace_id …))
    // keeps the client from pointing it elsewhere: not judged.
    const checkedByPolicy = (policiesOf.get(k.table) ?? []).some((p) => (p.cmd === 'INSERT' || p.cmd === 'UPDATE' || p.cmd === 'ALL') && k.columns.every((c) => mentions(writeExpr(p), c)))
    if (checkedByPolicy) continue
    // Only a key a client can write is filed: one only your server writes is counted, not filed.
    if (!clientWrites(byName.get(k.table))) {
      serverOnlyKeys++
      continue
    }
    crossing.push(`${k.table}.${k.columns.join('+')} → ${k.refTable}`)
  }
  mark('tenant_fk_cross', crossing.length, false)
  if (crossing.length) {
    findings.push(grouped(
      'tenant_fk_cross', 'fk_cross', 'low',
      `${crossing.length} foreign key${crossing.length === 1 ? '' : 's'} between tenant tables leave${crossing.length === 1 ? 's' : ''} out ${model.column} (${list(crossing)}), so a row can point at a row of another ${one}.`,
      crossing, { model: modelFacts },
      `-- A person changes each to include the tenant, for example:\n-- alter table public.child add foreign key (${qi(model.column)}, parent_id) references public.parent (${qi(model.column)}, id);\n-- (the parent needs unique (${qi(model.column)}, id) first)`,
    ))
  }

  // ── An index that starts with the tenant (or the owner the policies filter on) ──
  // The first key of an index: a column, or an expression over one (coalesce(project_id, …)).
  const leading = new Map(cat.leading.map((l) => [l.table, l.columns]))
  // Also the columns the table's own client policies filter on: a policy that reaches the tenant
  // through a parent row (budget_id → budgets.workspace_id) is served by an index on budget_id.
  const noIndex = tenantTables.filter((t) => {
    const lead = leading.get(t.name) ?? []
    const filtered = t.columns.filter((c) => (policiesOf.get(t.name) ?? []).some((p) => !serviceRoleOnly(p.qual) && (mentions(p.qual, c) || mentions(p.withCheck, c))))
    return ![...tenantCols, ...ownerColumns(t, cat.fks), ...filtered].some((c) => lead.some((k) => k === c || k === `"${c}"` || mentions(k, c)))
  }).map((t) => t.name)
  mark('tenant_no_index', noIndex.length)
  if (noIndex.length) {
    findings.push(grouped(
      'tenant_no_index', 'no_index', 'low',
      `${noIndex.length} tenant table${noIndex.length === 1 ? ' has' : 's have'} no index that starts with ${model.column} or the owner column (${list(noIndex)}). Every policy check and every per-${one} query reads the whole table.`,
      noIndex, { model: modelFacts },
      noIndex.slice(0, 50).map((n) => `create index if not exists ${qi(`${n}_${model.column}_idx`.slice(0, 63))} on public.${qi(n)} (${qi(model.column)});`).join('\n'),
    ))
  }

  // ── Offboarding: every tenant table points a foreign key at the root ──
  const rootFk = (t: TenancyTable) => cat.fks.find((k) => k.table === t.name && k.columns.length === 1 && k.columns[0] === model.column && k.refSchema === 'public' && k.refTable === model.root)
  // A table whose rows hang off a parent tenant row (budget_lines.budget_id → budgets, which points at
  // the root) is found and deleted through that parent: reached, not orphaned.
  const viaParent = (t: TenancyTable) => cat.fks.some((k) => k.table === t.name && k.refSchema === 'public' && k.refTable !== t.name && tenantSet.has(k.refTable) && k.onDelete === 'c' && rootFk(byName.get(k.refTable)!))
  // Audit, archive and history tables keep rows after a tenant leaves on purpose: a fact, not a finding.
  const keptByDesign = tenantTables.filter((t) => !rootFk(t) && KEPT_BY_DESIGN.test(t.name)).map((t) => t.name)
  const reachedViaParent = tenantTables.filter((t) => !rootFk(t) && !KEPT_BY_DESIGN.test(t.name) && viaParent(t)).map((t) => t.name)
  const noRootFk = tenantTables.filter((t) => !rootFk(t) && !KEPT_BY_DESIGN.test(t.name) && !viaParent(t)).map((t) => t.name)
  const keptOnDelete = tenantTables.filter((t) => {
    const k = rootFk(t)
    return k && k.onDelete !== 'c'
  }).length
  mark('tenant_no_root_fk', noRootFk.length)
  if (noRootFk.length) {
    findings.push(grouped(
      'tenant_no_root_fk', 'no_root_fk', 'low',
      `${noRootFk.length} table${noRootFk.length === 1 ? ' holds' : 's hold'} ${model.column} with no foreign key to public.${model.root} (${list(noRootFk)}). When a ${one} leaves, nothing finds or deletes these rows, and a row can name a ${one} that does not exist.`,
      noRootFk, { model: modelFacts },
      noRootFk.slice(0, 50).map((n) => `-- Check first that no row of public.${qi(n)} names a missing ${one}, then:\nalter table public.${qi(n)} add constraint ${qi(`${n}_${model.column}_fkey`.slice(0, 63))} foreign key (${qi(model.column)}) references public.${qi(model.root)} (${qi(model.rootKey)}) on delete cascade not valid;\nalter table public.${qi(n)} validate constraint ${qi(`${n}_${model.column}_fkey`.slice(0, 63))};`).join('\n'),
    ))
  }

  // ── Login roles that row level security does not apply to ──
  const tenantOwners = new Set(tenantTables.filter((t) => !t.force).map((t) => t.owner))
  const bypassAll = cat.loginRoles.filter((r) => !isSupabaseRole(r.name) && (r.bypassRls || r.super || tenantOwners.has(r.name)))
  // A login role belongs to the whole database: on a shared one it is shown, never filed on one app.
  const bypass = ctx.shared ? [] : bypassAll
  mark('tenant_rls_bypass_role', bypass.length, false)
  for (const r of bypass) {
    const why = r.super ? 'is a superuser' : r.bypassRls ? 'has BYPASSRLS' : 'owns tenant tables that do not force row level security'
    const f = grouped(
      'tenant_rls_bypass_role', `role:${r.name}`, 'medium',
      `The login role ${r.name} ${why}, so row level security never applies to it: every query it runs sees every ${one}'s rows, and keeping them apart rests on your code alone.`,
      [r.name], { model: modelFacts, role: r.name, bypassRls: r.bypassRls, super: r.super },
      `-- A person decides this. Either give the server a role without BYPASSRLS that sets the tenant per request:\n--   create role app_server login password '...' noinherit;  -- grant only the tables it needs\n--   and in each transaction: select set_config('app.${model.column}', '<id>', true);\n-- or keep ${qi(r.name)} and accept this finding: your code is then the only tenant check.`,
    )
    findings.push(f)
  }

  return {
    findings,
    summary: {
      model: { column: model.column, root: model.root, parent: model.parent, source: model.source, tables: tenantTables.length },
      marks,
      facts: { keptOnDelete, notJudged: notJudged.slice(0, 50), roleGated: roleGated.slice(0, 50), publicSlices: publicSlices.slice(0, 50), keptByDesign: keptByDesign.slice(0, 50), reachedViaParent: reachedViaParent.slice(0, 50), triggerGuarded: triggerGuarded.slice(0, 100), serverOnlyKeys, sharedNotFiled: ctx.shared ? [...bypassAll.map((r) => `role ${r.name}`), ...accessFns].slice(0, 50) : [] },
    },
  }
}
