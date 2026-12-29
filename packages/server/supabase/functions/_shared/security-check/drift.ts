/**
 * FILE: packages/server/supabase/functions/_shared/security-check/drift.ts
 * PURPOSE: "Made outside your migrations" (ADR 0095 amendment 2026-12-04): row
 *          level security policies and security definer functions that exist
 *          in the live database but that no SQL file in the app's repo
 *          creates. Someone made them in the dashboard or by hand: a fresh
 *          database, a branch or a restore from migrations will not have them,
 *          and nobody reviewed them in a pull request.
 *
 * Pure: no I/O. run.ts reads the repo (drift-repo.ts) and the catalog.
 *
 * Grants are not compared: Supabase grants table and function access to its
 * roles by default, so a live grant cannot be told apart from one a migration
 * made. A definer's own EXECUTE grants are copied into its draft instead.
 */

import { DRIFT_DROP_OFF, DRIFT_KEEP_OFF, qi, type SecFinding } from './check.ts'

/** Repo paths read as SQL migrations or declared schemas. */
const MIGRATION_PATH = /(^|\/)(supabase\/.*|[^/]*migrations?\/.*|schemas?\/.*|[^/]*migration)\.sql$/i
const SKIP_PATH = /(^|\/)(node_modules|vendor|\.git|dist|build)\//i

/** The repo files to read, from a tree listing. */
export function migrationPaths(entries: ReadonlyArray<{ path: string }>): string[] {
  return entries.map((e) => e.path).filter((p) => MIGRATION_PATH.test(p) && !SKIP_PATH.test(p)).sort()
}

/** One SQL identifier as Postgres stores it: quoted keeps its case, bare folds to lower case. */
function ident(raw: string): string {
  const t = raw.trim()
  return t.startsWith('"') ? t.slice(1, -1).replace(/""/g, '"') : t.toLowerCase()
}

const ID = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][\w$]*)`
const QUALIFIED = String.raw`(${ID})(?:\s*\.\s*(${ID}))?`
// The table may be a format() placeholder (`on public.%I`), so it is any token here.
const CREATE_POLICY = new RegExp(String.raw`create\s+policy\s+(?:if\s+not\s+exists\s+)?(${ID}|%[IsL])\s+on\s+([^\s(;]+)`, 'gi')
const RENAME_POLICY = new RegExp(String.raw`alter\s+policy\s+${ID}\s+on\s+${QUALIFIED}\s+rename\s+to\s+(${ID})`, 'gi')
const CREATE_FUNCTION = new RegExp(String.raw`create\s+(?:or\s+replace\s+)?function\s+${QUALIFIED}\s*\(`, 'gi')
const RENAME_FUNCTION = new RegExp(String.raw`alter\s+function\s+${QUALIFIED}\s*(?:\([^;]*?\)\s*)?rename\s+to\s+(${ID})`, 'gi')
const CREATE_TABLE = new RegExp(String.raw`create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?${QUALIFIED}`, 'gi')
const SINGLE_QUOTED = /'((?:[^']|'')*)'/g

/** SQL without comments, so a commented-out statement does not count. Strings are kept. */
export function stripSqlComments(sql: string): string {
  let out = ''
  let i = 0
  while (i < sql.length) {
    const c = sql[i]!
    const n = sql[i + 1]
    if (c === "'") {
      const end = sql.indexOf("'", i + 1)
      let j = end
      while (j !== -1 && sql[j + 1] === "'") j = sql.indexOf("'", j + 2)
      const stop = j === -1 ? sql.length : j + 1
      out += sql.slice(i, stop)
      i = stop
    } else if (c === '-' && n === '-') {
      const nl = sql.indexOf('\n', i)
      i = nl === -1 ? sql.length : nl
    } else if (c === '/' && n === '*') {
      const end = sql.indexOf('*/', i + 2)
      i = end === -1 ? sql.length : end + 2
      out += ' '
    } else {
      out += c
      i++
    }
  }
  return out
}

/** What the repo's SQL creates, by name. */
export interface Declared {
  /** `table.name` for each policy a file creates (or renames to). */
  policies: Set<string>
  /** Function names a file creates, or renames one of those to. */
  functions: Set<string>
  /** Every single-quoted string: a policy made by dynamic SQL (`format('create policy %I …', 'name')`) names itself there. */
  literals: Set<string>
  /** Policy names made for any table (`create policy name on public.%I`). */
  anyTable: Set<string>
  /** Policy name templates (`create policy "owner_select_%I" on %I`) as patterns. */
  templates: RegExp[]
  /** Tables a file creates (drift-owner.ts). */
  tables?: Set<string>
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function tableOf(token: string): string | null {
  const last = token.split('.').pop() ?? ''
  if (last.includes('%')) return null
  return /^(?:"(?:[^"]|"")+"|[A-Za-z_][\w$]*)$/.test(last) ? ident(last) : null
}

export function declaredIn(files: ReadonlyArray<{ text: string }>): Declared {
  const d: Declared = { policies: new Set(), functions: new Set(), literals: new Set(), anyTable: new Set(), templates: [], tables: new Set() }
  const seenTemplates = new Set<string>()
  const renames: Array<{ from: string; to: string }> = []
  for (const f of files) {
    const sql = stripSqlComments(f.text)
    for (const m of sql.matchAll(CREATE_POLICY)) {
      // `create policy %I …`: the name is a format() argument, found by the literal and concatenation rules.
      if (/^%[IsL]$/.test(m[1]!)) continue
      const name = ident(m[1]!)
      if (name.includes('%')) {
        const pattern = `^${name.split(/%[IsL]/).map(escapeRegex).join('.+')}$`
        if (!seenTemplates.has(pattern) && seenTemplates.size < 500) {
          seenTemplates.add(pattern)
          d.templates.push(new RegExp(pattern))
        }
        continue
      }
      const table = tableOf(m[2]!)
      if (table) d.policies.add(`${table}.${name}`)
      else d.anyTable.add(name)
    }
    for (const m of sql.matchAll(RENAME_POLICY)) d.policies.add(`${ident(m[2] ?? m[1]!)}.${ident(m[3]!)}`)
    for (const m of sql.matchAll(CREATE_FUNCTION)) d.functions.add(ident(m[2] ?? m[1]!))
    for (const m of sql.matchAll(RENAME_FUNCTION)) renames.push({ from: ident(m[2] ?? m[1]!), to: ident(m[3]!) })
    for (const m of sql.matchAll(CREATE_TABLE)) d.tables!.add(ident(m[2] ?? m[1]!))
    for (const m of sql.matchAll(SINGLE_QUOTED)) if (m[1]!.length <= 120) d.literals.add(m[1]!.replace(/''/g, "'"))
  }
  // A renamed function is in the migrations only when the one it was is: a hand-made one stays hand-made.
  for (const r of renames) if (d.functions.has(r.from)) d.functions.add(r.to)
  return d
}

export interface LivePolicyName {
  schema: string
  table: string
  name: string
}

export interface LiveDefinerName {
  schema: string
  name: string
  args: string
  oid: string
}

/**
 * True when the repo makes this policy: by name on its table, by name on any table (`on public.%I`),
 * as a quoted string (a format() argument), as a template (`"owner_select_%I"`), or as the table's
 * name joined to a quoted string (`t || '_member_select'`, `'owner_' || t`).
 */
function policyDeclared(p: LivePolicyName, d: Declared): boolean {
  if (d.policies.has(`${p.table}.${p.name}`) || d.anyTable.has(p.name) || d.literals.has(p.name)) return true
  if (d.templates.some((t) => t.test(p.name))) return true
  if (p.name.length > p.table.length) {
    if (p.name.startsWith(p.table) && d.literals.has(p.name.slice(p.table.length))) return true
    if (p.name.endsWith(p.table) && d.literals.has(p.name.slice(0, p.name.length - p.table.length))) return true
  }
  return false
}

/** Live objects no repo file creates. */
export function liveOnly(
  live: { policies: readonly LivePolicyName[]; definers: readonly LiveDefinerName[] },
  declared: Declared,
): { policies: LivePolicyName[]; definers: LiveDefinerName[] } {
  return {
    policies: live.policies.filter((p) => !policyDeclared(p, declared)),
    definers: live.definers.filter((f) => !declared.functions.has(f.name)),
  }
}

/** A live policy with its full definition, for the draft. */
export interface LivePolicyDef extends LivePolicyName {
  permissive: boolean
  roles: string[]
  cmd: string
  qual: string | null
  with_check: string | null
}

/** A live definer with its full definition and its EXECUTE grants (null: the default, PUBLIC). */
export interface LiveDefinerDef extends LiveDefinerName {
  def: string | null
  grantees: string[] | null
}

/** Objects named in one finding and copied into its draft. */
export const MAX_DRIFT_TARGETS = 500
const MAX_IN_DRAFT = 50
/** Longest function body copied into a draft. */
export const MAX_DEF_CHARS = 30_000
const ROLES_IN_REVOKE = ['public', 'anon', 'authenticated', 'service_role']

function role(r: string): string {
  return r === 'public' ? 'public' : qi(r)
}

export function policySql(p: LivePolicyDef): string {
  const on = `${qi(p.schema)}.${qi(p.table)}`
  const parts = [
    `create policy ${qi(p.name)} on ${on}`,
    `  as ${p.permissive ? 'permissive' : 'restrictive'}`,
    `  for ${String(p.cmd || 'ALL').toLowerCase()}`,
    `  to ${(p.roles.length ? p.roles : ['public']).map(role).join(', ')}`,
    p.qual ? `  using (${p.qual})` : null,
    p.with_check ? `  with check (${p.with_check})` : null,
  ].filter((l): l is string => l !== null)
  return `drop policy if exists ${qi(p.name)} on ${on};\n${parts.join('\n')};`
}

const BACKSLASH = String.fromCharCode(92)

/**
 * EXECUTE grantees as a list. The SQL runner can hand a Postgres array back in its text
 * form ("{postgres,service_role}"); read as a string, that granted to "{", "p", "o", ...
 * @internal Exported for tests.
 */
export function roleList(v: unknown): string[] | null {
  if (v == null) return null
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string')
  if (typeof v !== 'string') return null
  const t = v.trim()
  if (!t.startsWith('{') || !t.endsWith('}')) return t ? [t] : []
  const out: string[] = []
  let cur = ''
  let quoted = false
  let any = false
  for (let i = 1; i < t.length - 1; i++) {
    const c = t[i]!
    if (quoted) {
      if (c === BACKSLASH) cur += t[++i] ?? ''
      else if (c === '"') quoted = false
      else cur += c
    } else if (c === '"') {
      quoted = true
      any = true
    } else if (c === ',') {
      out.push(cur)
      cur = ''
      any = false
    } else {
      cur += c
      any = true
    }
  }
  if (any) out.push(cur)
  return out
}

export function definerSql(f: LiveDefinerDef): string | null {
  if (!f.def || f.def.length > MAX_DEF_CHARS) return null
  const sig = `${qi(f.schema)}.${qi(f.name)}(${f.args})`
  const lines = [f.def.trim().replace(/;?\s*$/, ';')]
  const grantees = roleList(f.grantees)
  if (grantees) {
    lines.push(`revoke all on function ${sig} from ${ROLES_IN_REVOKE.map(role).join(', ')};`)
    for (const g of grantees) lines.push(`grant execute on function ${sig} to ${role(g)};`)
  }
  return lines.join('\n')
}

// ── Keep or remove, per object ───────────────────────────────────────────────
// Each object has its own block in the draft, so a person can keep some (write them down as they
// are live) and remove others (drop them) on the Security page. The block's state is on its first
// line; the lines of the other choice stay in the block, commented out with a fixed prefix, so the
// choice can be flipped back without the live definitions.

const OBJECT_MARK = /^-- object: (.+) \| (keep|remove)$/
const KEEP_OFF = DRIFT_KEEP_OFF
const DROP_OFF = DRIFT_DROP_OFF

/**
 * One object's block, kept by default: its drop line (commented out), then its write-down lines.
 * The drop line comes first so a removed object's drop survives when a long draft is cut short
 * (the report text that the fix reads is capped; a function body can be 30,000 characters).
 */
export function driftBlock(target: string, keep: readonly string[], drop: string): string {
  return [`-- object: ${target} | keep`, `${DROP_OFF}${drop}`, ...keep].join('\n')
}

/** The draft with each named object removed (dropped) and every other one kept (written down). */
export function setDriftChoices(migration: string, remove: ReadonlySet<string>): string {
  let state: 'keep' | 'remove' | null = null
  let want: 'keep' | 'remove' = 'keep'
  return migration.split('\n').map((line) => {
    const m = OBJECT_MARK.exec(line)
    if (m) {
      state = m[2] as 'keep' | 'remove'
      want = remove.has(m[1]!) ? 'remove' : 'keep'
      return `-- object: ${m[1]} | ${want}`
    }
    if (state === null || line.trim() === '') return line
    const kind = line.startsWith(KEEP_OFF) ? 'keep' : line.startsWith(DROP_OFF) ? 'drop' : state === 'keep' ? 'keep' : 'drop'
    const text = line.startsWith(KEEP_OFF) ? line.slice(KEEP_OFF.length) : line.startsWith(DROP_OFF) ? line.slice(DROP_OFF.length) : line
    if ((kind === 'keep') === (want === 'keep')) return text
    return `${kind === 'keep' ? KEEP_OFF : DROP_OFF}${text}`
  }).join('\n')
}

/** The objects in a draft and the choice made for each, in order. */
export function driftChoices(migration: string): Array<{ target: string; choice: 'keep' | 'remove' }> {
  const out: Array<{ target: string; choice: 'keep' | 'remove' }> = []
  for (const line of migration.split('\n')) {
    const m = OBJECT_MARK.exec(line)
    if (m) out.push({ target: m[1]!, choice: m[2] as 'keep' | 'remove' })
  }
  return out
}

/** The objects a person chose to remove on this finding's report (custom_metadata.security_check.remove). */
export function driftRemoveOf(meta: Record<string, unknown> | null | undefined): string[] {
  const r = ((meta ?? {}) as { security_check?: { remove?: { objects?: unknown } } }).security_check?.remove
  return Array.isArray(r?.objects) ? (r!.objects as unknown[]).filter((o): o is string => typeof o === 'string').slice(0, MAX_DRIFT_TARGETS) : []
}

/** A report's text with its proposed migration replaced (the ```sql block reportForSecFinding writes). */
export function withDraft(description: string, migration: string): string {
  const open = description.indexOf('```sql\n')
  if (open < 0) return description
  const close = description.indexOf('\n```', open + 7)
  return (description.slice(0, open + 7) + migration + (close < 0 ? '' : description.slice(close))).slice(0, 8000)
}

function draft(repo: string, header: string, blocks: string[], notes: string[]): string {
  return [
    `-- ${header} exist in your live database, but no SQL file in ${repo} creates them.`,
    '-- Each one has a block below. "keep" writes it down exactly as it is live, so a fresh database,',
    '-- a branch or a restore gets it too, and it is reviewed like any other change: that changes',
    '-- nothing live. "remove" drops it. Choose on the page "Is it safe to ship?": tick the ones to remove.',
    ...notes.map((n) => `-- ${n}`),
    '',
    blocks.join('\n\n'),
  ].join('\n')
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * The finding for one run: ONE for every live-only policy and definer function, so a person decides
 * them on one row and one Fix it writes or drops them all in one pull request. Every object is kept.
 */
export function evaluateDrift(
  repo: string,
  policies: readonly LivePolicyDef[],
  definers: readonly LiveDefinerDef[],
  base: (message: string, facts: Record<string, unknown>, migration: string | null) => SecFinding,
): SecFinding[] {
  if (!policies.length && !definers.length) return []
  const policyNames = policies.map((p) => `${p.schema}.${p.table}.${p.name}`)
  const definerNames = definers.map((f) => `${f.schema}.${f.name}`)
  const names = [...policyNames, ...definerNames]
  const shownPolicies = policies.slice(0, MAX_IN_DRAFT)
  const shownDefiners = definers.slice(0, MAX_IN_DRAFT)
  const notes = [
    ...(policies.length > shownPolicies.length ? [`${policies.length - shownPolicies.length} more policies are listed on the finding; write them down or drop them the same way.`] : []),
    ...(definers.length > shownDefiners.length ? [`${definers.length - shownDefiners.length} more functions are listed on the finding; write them down or drop them the same way.`] : []),
  ]
  const blocks = [
    ...shownPolicies.map((p) => driftBlock(`${p.schema}.${p.table}.${p.name}`, policySql(p).split('\n'), `drop policy if exists ${qi(p.name)} on ${qi(p.schema)}.${qi(p.table)};`)),
    ...shownDefiners.map((f) => {
      const sql = definerSql(f)
      const keep = sql ? sql.split('\n') : [`-- Not copied here (longer than ${MAX_DEF_CHARS} characters): write it down from pg_get_functiondef.`]
      return driftBlock(`${f.schema}.${f.name}`, keep, `drop function if exists ${qi(f.schema)}.${qi(f.name)}(${f.args});`)
    }),
  ]
  const what = [
    policies.length ? plural(policies.length, 'row level security policy', 'row level security policies') : null,
    definers.length ? plural(definers.length, 'security definer function', 'security definer functions') : null,
  ].filter(Boolean).join(' and ')
  const one = names.length === 1
  return [base(
    `${what} in your live database ${one ? 'is' : 'are'} in no migration in ${repo}: ${names.slice(0, 5).join(', ')}${names.length > 5 ? `, and ${names.length - 5} more` : ''}. Someone made ${one ? 'it' : 'them'} in the dashboard or by hand, so a fresh database will not have ${one ? 'it' : 'them'} and nobody reviewed ${one ? 'it' : 'them'}.${definers.length ? ' A definer function runs with its owner\'s rights.' : ''}`,
    { repo, targets: names.slice(0, MAX_DRIFT_TARGETS), targetCount: names.length, policyCount: policies.length, functionCount: definers.length },
    draft(repo, one ? (policies.length ? 'This policy' : 'This function') : definers.length && policies.length ? 'These policies and functions' : policies.length ? 'These policies' : 'These functions', blocks, notes),
  )]
}

/**
 * Catalog SQL: the names of live policies (public, storage) and of public security definer functions.
 * Left out: functions an extension owns, and event trigger functions. Those run only on DDL, nobody can
 * call one through the API, and Supabase's own "auto-enable RLS for new tables" snippet
 * (public.rls_auto_enable) is one, usually pasted into the SQL editor rather than a migration.
 */
export const SQL_DRIFT_NAMES = `
select 'policy' as kind, schemaname as schema, tablename as table, policyname as name, null::text as args, null::text as oid
  from pg_policies
 where schemaname in ('public', 'storage')
union all
select 'function', n.nspname, null, p.proname, pg_get_function_identity_arguments(p.oid), p.oid::text
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.prosecdef and p.prokind = 'f'
   and p.prorettype <> 'event_trigger'::regtype
   and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
`.trim()

function lit(s: string): string {
  return `'${s.replace(/'/g, "''")}'`
}

/** Full definitions of the live-only policies (names come from the catalog, quoted as literals). */
export function sqlPolicyDefs(ps: readonly LivePolicyName[]): string {
  const rows = ps.map((p) => `(${lit(p.schema)}, ${lit(p.table)}, ${lit(p.name)})`).join(', ')
  return `select schemaname as schema, tablename as table, policyname as name, permissive = 'PERMISSIVE' as permissive, roles::text[] as roles, cmd, qual, with_check from pg_policies where (schemaname::text, tablename::text, policyname::text) in (values ${rows})`
}

/** Full definitions and EXECUTE grants of the live-only definers, by oid. */
export function sqlDefinerDefs(fs: readonly LiveDefinerName[]): string {
  const oids = fs.map((f) => f.oid).filter((o) => /^\d{1,10}$/.test(o))
  return `select p.oid::text as oid, left(pg_get_functiondef(p.oid), ${MAX_DEF_CHARS + 1}) as def,
       case when p.proacl is null then null else coalesce((select array_agg(distinct case when a.grantee = 0 then 'public' else pg_get_userbyid(a.grantee) end) from aclexplode(p.proacl) a where a.privilege_type = 'EXECUTE'), '{}') end as grantees
  from pg_proc p where p.oid = any('{${oids.join(',')}}'::oid[])`
}
