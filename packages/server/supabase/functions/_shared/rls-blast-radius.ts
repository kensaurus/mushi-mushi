/**
 * FILE: packages/server/supabase/functions/_shared/rls-blast-radius.ts
 * PURPOSE: Which other tables' row level security policies read what a
 *          pull request's migration changes (ADR 0122, release flag
 *          rls_blast_radius). A revoke, a grant, a policy, row level
 *          security, a function or a view changed in one table can break a
 *          policy on another table that reads it: on 2026-12-03 a column
 *          revoke on one table broke the policy of another that read it,
 *          and the app's screens failed for signed-in users.
 *
 *          Static only. The policies come from the app's last Security scan
 *          (security_check_runs.summary.policyRefs, read-only catalog). Mushi
 *          never switches roles or runs a probe on a customer's database.
 *
 *          Pure: pr-check-db.ts reads the scan and calls these.
 */

/** One live policy that reads other relations or calls functions (functions end in "()"). */
export interface PolicyRef {
  table: string
  name: string
  refs: string[]
}

/** What a migration in the pull request changes, by object. */
interface PrivilegeChange {
  /** A public table or view name, or a function as "name()". "*" = every table in the schema. */
  object: string
  kind: 'grant' | 'revoke' | 'policy' | 'rls' | 'function' | 'view' | 'column' | 'table'
  /** Columns named by a column grant or revoke, or a dropped or renamed column. */
  columns: string[]
  file: string
}

interface DependentPolicy {
  table: string
  policy: string
  /** The changed objects this policy reads. */
  reads: string[]
}

const MIGRATION_FILE = /(^|\/)migrations?\/[^/]+\.sql$|(^|\/)supabase\/[^/]+\.sql$|\.sql$/i
/** Expressions call these; a migration that changes them is not a privilege change of the app's own. */
const BUILTIN_FUNCTIONS = new Set([
  'exists', 'coalesce', 'nullif', 'any', 'all', 'array', 'lower', 'upper', 'now', 'current_setting', 'current_user', 'session_user',
  'auth.uid', 'auth.jwt', 'auth.role', 'auth.email', 'in', 'not', 'and', 'or', 'select', 'case', 'when', 'cast', 'row', 'jsonb_build_object',
  'array_agg', 'count', 'length', 'char_length', 'trim', 'split_part', 'date_trunc', 'extract', 'greatest', 'least', 'abs', 'round', 'to_char',
  'storage.foldername', 'storage.filename', 'storage.extension',
  // SQL words a deparsed expression puts before a parenthesis.
  'where', 'from', 'on', 'then', 'else', 'is', 'as', 'using', 'with', 'join', 'values', 'filter', 'over', 'by', 'distinct',
  'end', 'like', 'ilike', 'between', 'limit', 'offset', 'union', 'except', 'intersect', 'having', 'group', 'order',
])

/** An identifier without quotes, lower case, without the public schema. */
function bare(name: string): string {
  const n = name.replace(/"/g, '').toLowerCase()
  return n.startsWith('public.') ? n.slice('public.'.length) : n
}

const IDENT = '"?[A-Za-z_][\\w$]*"?(?:\\."?[A-Za-z_][\\w$]*"?)?'

/**
 * From the live catalog: each policy whose expressions name another public
 * relation or call a function, with what it names. Policies that read only
 * their own table are left out (nothing elsewhere can break them this way).
 */
export function policyRefsOf(
  policies: ReadonlyArray<{ table: string; name: string; qual: string | null; with_check: string | null }>,
  relations: ReadonlyArray<{ name: string }>,
): PolicyRef[] {
  const known = new Set(relations.map((r) => bare(r.name)))
  const out: PolicyRef[] = []
  for (const p of policies) {
    const own = bare(p.table)
    const text = `${p.qual ?? ''} ${p.with_check ?? ''}`
    const refs = new Set<string>()
    for (const m of text.matchAll(new RegExp(IDENT, 'g'))) {
      const n = bare(m[0])
      // "profiles" or "public.profiles", and "profiles.id" (a column of it).
      for (const name of [n, n.split('.')[0]!]) if (name !== own && known.has(name)) refs.add(name)
    }
    for (const m of text.matchAll(new RegExp(`(${IDENT})\\s*\\(`, 'g'))) {
      const n = bare(m[1]!)
      if (!BUILTIN_FUNCTIONS.has(n) && !known.has(n)) refs.add(`${n}()`)
    }
    if (refs.size) out.push({ table: own, name: p.name, refs: [...refs].sort() })
  }
  return out
}

/** The added lines of a unified diff. */
function addedText(patch: string): string {
  return patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1)).join('\n')
}

/** SQL statements, comments dropped, one line each, lower case. */
function statements(sql: string): string[] {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .map((l) => l.replace(/--.*$/, ''))
    .join(' ')
    .split(';')
    .map((s) => s.replace(/\s+/g, ' ').trim().toLowerCase())
    .filter(Boolean)
}

function columnsOf(list: string | undefined): string[] {
  return (list ?? '').split(',').map((c) => bare(c.trim())).filter(Boolean)
}

/** What one statement changes, or null. */
function changeOf(stmt: string, file: string): PrivilegeChange[] {
  const out: PrivilegeChange[] = []
  const id = IDENT.toLowerCase()
  const grant = /^(grant|revoke)\b(.*?)\bon\s+(.*?)(?:\s(?:to|from)\s.*)?$/.exec(stmt)
  if (grant) {
    const kind = grant[1] as 'grant' | 'revoke'
    const target = grant[3]!.trim()
    if (/^all tables in schema public\b/.test(target)) return [{ object: '*', kind, columns: [], file }]
    // Schemas, sequences, types and the like hold no rows a policy reads.
    if (/^(schema|sequence|all sequences|all functions|all procedures|all routines|type|domain|language|database|tablespace|foreign|large object)\b/.test(target)) return out
    if (/^(function|procedure|routine)\s/.test(target)) {
      for (const m of target.matchAll(new RegExp(`(${id})\\s*\\(`, 'g'))) out.push({ object: `${bare(m[1]!)}()`, kind, columns: [], file })
      return out
    }
    const cols = columnsOf(/\b(?:select|insert|update|references)\s*\(([^)]*)\)/.exec(grant[2] ?? '')?.[1])
    for (const t of target.replace(/^table\s+/, '').split(',')) {
      const name = bare(t.trim())
      if (name) out.push({ object: name, kind, columns: cols, file })
    }
    return out
  }
  const policy = new RegExp(`^(?:create|alter|drop) policy (?:if exists )?(?:"[^"]+"|\\S+) on (${id})`).exec(stmt)
  if (policy) return [{ object: bare(policy[1]!), kind: 'policy', columns: [], file }]
  const rls = new RegExp(`^alter table (?:if exists )?(?:only )?(${id}) (?:enable|disable|force|no force) row level security`).exec(stmt)
  if (rls) return [{ object: bare(rls[1]!), kind: 'rls', columns: [], file }]
  const col = new RegExp(`^alter table (?:if exists )?(?:only )?(${id}) .*\\b(?:drop|rename) column (?:if exists )?("?[a-z_][\\w$]*"?)`).exec(stmt)
  if (col) return [{ object: bare(col[1]!), kind: 'column', columns: [bare(col[2]!)], file }]
  const fn = new RegExp(`^(?:create (?:or replace )?|alter |drop )function (?:if exists )?(${id})\\s*\\(`).exec(stmt)
  if (fn) return [{ object: `${bare(fn[1]!)}()`, kind: 'function', columns: [], file }]
  const view = new RegExp(`^(?:create (?:or replace )?view|alter view|drop view (?:if exists )?) ?(${id})`).exec(stmt)
  if (view) return [{ object: bare(view[1]!), kind: 'view', columns: [], file }]
  const drop = new RegExp(`^drop table (?:if exists )?(${id})`).exec(stmt)
  if (drop) return [{ object: bare(drop[1]!), kind: 'table', columns: [], file }]
  return out
}

/** A grant whose every grantee is the service role: it bypasses row level security already. */
function serviceRoleGrant(stmt: string): boolean {
  const m = /^grant\b.*\bto\s+(.+?)(?:\s+with\s+grant\s+option)?$/.exec(stmt)
  if (!m) return false
  const grantees = m[1]!.split(',').map((g) => g.trim().replace(/"/g, ''))
  return grantees.length > 0 && grantees.every((g) => g === 'service_role')
}

/** Objects the pull request creates new (`create table x`, not `or replace` or `if not exists`). */
function createdObjects(stmts: readonly string[]): Set<string> {
  const id = IDENT.toLowerCase()
  const out = new Set<string>()
  for (const st of stmts) {
    const t = new RegExp(`^create (?:unlogged )?table (${id})\\b`).exec(st)
    if (t && !/^create (?:unlogged )?table if not exists/.test(st)) out.add(bare(t[1]!))
    const fn = new RegExp(`^create function (${id})\\s*\\(`).exec(st)
    if (fn) out.add(`${bare(fn[1]!)}()`)
    const v = new RegExp(`^create (?:materialized )?view (${id})\\b`).exec(st)
    if (v) out.add(bare(v[1]!))
  }
  return out
}

/**
 * What the pull request's SQL files change in permissions, policies, functions and views, and how
 * many statements need no scan (sieve S-r8-4): a grant only to the service role, and any change to
 * an object the same pull request creates new, which no existing policy can read yet. A revoke from
 * a signed-in role still counts: that is the 2026-12-03 incident this item exists for.
 */
export function privilegeReview(files: ReadonlyArray<{ filename: string; patch: string | null }>): { changes: PrivilegeChange[]; excused: number } {
  const changes: PrivilegeChange[] = []
  let excused = 0
  const stmts: Array<{ s: string; file: string }> = []
  for (const f of files) {
    if (!MIGRATION_FILE.test(f.filename) || !f.patch) continue
    for (const s of statements(addedText(f.patch))) stmts.push({ s, file: f.filename })
  }
  const fresh = createdObjects(stmts.map((x) => x.s))
  for (const { s, file } of stmts) {
    const found = changeOf(s, file)
    if (found.length === 0) continue
    if (serviceRoleGrant(s)) { excused++; continue }
    const kept = found.filter((c) => !fresh.has(c.object))
    if (kept.length < found.length) excused++
    changes.push(...kept)
  }
  return { changes, excused }
}

/** What the pull request's SQL files change in permissions, policies, functions and views. */
export function privilegeChanges(files: ReadonlyArray<{ filename: string; patch: string | null }>): PrivilegeChange[] {
  return privilegeReview(files).changes
}

/**
 * The policies on other tables that read a changed object. A change to every
 * table ("*") reaches every policy that reads another table.
 * @internal Exported for tests.
 */
export function dependentPolicies(changes: readonly PrivilegeChange[], refs: readonly PolicyRef[]): DependentPolicy[] {
  const objects = new Set(changes.map((c) => c.object))
  const everyTable = objects.has('*')
  const out: DependentPolicy[] = []
  for (const p of refs) {
    if (objects.has(p.table)) continue
    const reads = p.refs.filter((r) => objects.has(r) || (everyTable && !r.endsWith('()')))
    if (reads.length) out.push({ table: p.table, policy: p.name, reads })
  }
  return out.sort((a, b) => a.table.localeCompare(b.table) || a.policy.localeCompare(b.policy))
}

/** The scan a check reads: its policy references and when it finished. Null = no usable scan. */
export interface PolicyScan {
  refs: PolicyRef[]
  scannedAt: string
}

/**
 * A scan older than this does not stand for the live policies.
 * @internal Exported for tests.
 */
export const POLICY_SCAN_MAX_AGE_DAYS = 14

type BlastRadiusItem =
  | { status: 'not_needed'; label: string; detail: string }
  | { status: 'not_checked' | 'pass' | 'fail'; label: string; detail: string; evidence: Record<string, unknown> }

function describe(c: PrivilegeChange): string {
  if (c.object === '*') return 'every table'
  const cols = c.columns.length ? ` (${c.columns.slice(0, 3).join(', ')}${c.columns.length > 3 ? ', …' : ''})` : ''
  return `${c.object}${cols}`
}

/** The Mushi check item for the pull request's permission changes. */
export function blastRadiusItem(
  files: ReadonlyArray<{ filename: string; patch: string | null }>,
  scan: PolicyScan | null,
  now: Date,
  opts: { scanWithoutRefsAt?: string | null } = {},
): BlastRadiusItem {
  const { changes, excused } = privilegeReview(files)
  if (changes.length === 0 && excused > 0) {
    return {
      status: 'pass',
      label: 'Policies: nothing an existing policy reads',
      detail: 'Its permission changes are grants to the service role or touch objects this pull request creates, so no existing policy can read them.',
      evidence: { excused },
    }
  }
  if (changes.length === 0) {
    return { status: 'not_needed', label: 'Policies: no permission change', detail: 'No SQL file grants, revokes or changes a policy, row level security, a function or a view.' }
  }
  const names = [...new Set(changes.map(describe))]
  const what = names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`
  const evidence: Record<string, unknown> = { changes: changes.slice(0, 30) }
  const fresh = scan && now.getTime() - Date.parse(scan.scannedAt) <= POLICY_SCAN_MAX_AGE_DAYS * 24 * 3600_000
  // A scan from before policy references were recorded is a scan, not a missing one (sieve S-r8-5).
  const withoutRefs = !scan && opts.scanWithoutRefsAt && now.getTime() - Date.parse(opts.scanWithoutRefsAt) <= POLICY_SCAN_MAX_AGE_DAYS * 24 * 3600_000
  if (withoutRefs) {
    return {
      status: 'not_checked',
      label: 'Policies: not checked',
      detail: `It changes permissions on ${what}. The last Security scan of your database (${opts.scanWithoutRefsAt!.slice(0, 10)}) was made before Mushi Mushi recorded which tables each policy reads. Run the Supabase data check again (Security › Scan now, with Supabase connected), then Check again.`,
      evidence: { ...evidence, scannedAt: null, scanWithoutRefsAt: opts.scanWithoutRefsAt },
    }
  }
  if (!scan || !fresh) {
    return {
      status: 'not_checked',
      label: 'Policies: not checked',
      detail: `It changes permissions on ${what}, but Mushi Mushi has no Security scan of your database from the last ${POLICY_SCAN_MAX_AGE_DAYS} days to see which other tables read them. Run Security › Scan now, then Check again.`,
      evidence: { ...evidence, scannedAt: scan?.scannedAt ?? null },
    }
  }
  const deps = dependentPolicies(changes, scan.refs)
  if (deps.length === 0) {
    return {
      status: 'pass',
      label: 'Policies: nothing else reads what changed',
      detail: `It changes permissions on ${what}; no policy on another table reads them (Security scan of ${scan.scannedAt.slice(0, 10)}).`,
      evidence: { ...evidence, scannedAt: scan.scannedAt, dependents: [] },
    }
  }
  const first = deps[0]!
  const tables = [...new Set(deps.map((d) => d.table))]
  return {
    status: 'fail',
    label: `Policies: ${tables.length} other table${tables.length === 1 ? '' : 's'} read what changed`,
    detail: `It changes permissions on ${what}, and the policy "${first.policy}" on ${first.table} reads ${first.reads.join(', ')}${deps.length > 1 ? ` (${deps.length - 1} more polic${deps.length === 2 ? 'y' : 'ies'})` : ''}. Check those tables still work for signed-in and signed-out users, then override with what you checked.`,
    evidence: { ...evidence, scannedAt: scan.scannedAt, dependents: deps.slice(0, 20), total: deps.length },
  }
}
