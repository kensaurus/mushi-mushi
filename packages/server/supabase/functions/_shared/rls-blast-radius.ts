/**
 * FILE: packages/server/supabase/functions/_shared/rls-blast-radius.ts
 * PURPOSE: Which other tables' row level security policies read what a
 *          pull request's migration changes (ADR 0122 decision 8). A
 *          revoke, a grant, a policy, row level security, a function or a view changed in one table can break a
 *          policy on another table that reads it: on 2026-12-03 a column
 *          revoke on one table broke the policy of another that read it,
 *          and the app's screens failed for signed-in users.
 *
 *          Static only. The policies come from the app's last Security scan
 *          (security_check_runs.summary.policyRefs, read-only catalog). Mushi
 *          never switches roles or runs a probe on a customer's database.
 *
 *          sql-reader.ts gives the statements, also those a DO block runs. A
 *          statement that names its table only when it runs is Not checked
 *          when it can open or take away access (2026-12-26).
 *
 *          Pure: pr-check-db.ts reads the scan and calls these.
 */

import { alwaysRunsWith, alterTableActions, LOOK_AT, readSql, SQL_QUALIFIED, UNKNOWN_NAME, type SqlFile, type SqlStatement } from './sql-reader.ts'

/** One live policy that reads other relations or calls functions (functions end in "()"). */
export interface PolicyRef {
  table: string
  name: string
  refs: string[]
}

/** What a migration in the pull request changes, by object. */
interface PrivilegeChange {
  /** A public table or view name, or a function as "name()". "*" = every table in the schema, "*()" = every function. */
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

const NAME = '(?:"[^"]+"|[A-Za-z_][\\w$]*)'
const IDENT = `${NAME}(?:\\.${NAME})?`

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

function columnsOf(list: string | undefined): string[] {
  return (list ?? '').split(',').map((c) => bare(c.trim())).filter(Boolean)
}

/** A list of names as the statement writes it ("a, b"), without brackets around arguments. */
function namesIn(list: string): string[] {
  return list.replace(/\([^()]*\)/g, '').split(',').map((n) => n.trim()).filter(Boolean)
}

/** Later objects get a grant whose schema, right or role is only known at run time. A revoke there takes nothing from an object that exists. */
function blindDefaults(stmt: string): boolean {
  const grant = /^alter default privileges\b.*?\s(grant .*)$/.exec(stmt)
  return grant !== null && stmt.includes(UNKNOWN_NAME) && !serviceRoleGrant(grant[1]!)
}

/** What one statement changes; empty when it changes no permission, policy, function, view, column or table. */
function changeOf(stmt: string, file: string): PrivilegeChange[] {
  const id = SQL_QUALIFIED
  const change = (object: string, kind: PrivilegeChange['kind'], columns: string[] = []): PrivilegeChange => ({ object, kind, columns, file })
  const grant = /^(grant|revoke)\b(.*?)\bon\s+(.*?)(?:\s(?:to|from)\s.*)?$/.exec(stmt)
  if (grant) {
    const kind = grant[1] as 'grant' | 'revoke'
    const target = grant[3]!.trim()
    const every = /^all (tables|functions|routines) in schema (.+)$/.exec(target)
    if (every) {
      const object = every[1] === 'tables' ? '*' : '*()'
      return namesIn(every[2]!).filter((n) => bare(n) === 'public' || n.includes(UNKNOWN_NAME)).map((n) => change(n.includes(UNKNOWN_NAME) ? UNKNOWN_NAME : object, kind))
    }
    if (target.includes(UNKNOWN_NAME) && !/^(?:table|function|procedure|routine)\s|^[^ ]+$/.test(target)) return [change(UNKNOWN_NAME, kind)]
    // Schemas, sequences, types and the like hold no rows a policy reads.
    if (/^(schema|sequence|all tables|all sequences|all procedures|type|domain|language|database|tablespace|foreign|large object|parameter)\b/.test(target)) return []
    if (/^(function|procedure|routine)\s/.test(target)) {
      return namesIn(target.replace(/^\w+\s+/, '')).map((n) => change(`${bare(n)}()`, kind))
    }
    const cols = columnsOf(/\b(?:select|insert|update|references)\s*\(([^)]*)\)/.exec(grant[2] ?? '')?.[1])
    return namesIn(target.replace(/^table\s+/, '')).map((n) => change(bare(n), kind, cols))
  }
  const policy = new RegExp(`^(?:create|alter|drop) policy (?:if exists )?(?:"[^"]+"|\\S+) on (${id})`).exec(stmt)
  if (policy) return [change(bare(policy[1]!), 'policy')]
  const table = new RegExp(`^alter table (?:if exists )?(?:only )?(${id})`).exec(stmt)
  if (table) {
    const name = bare(table[1]!)
    const out: PrivilegeChange[] = []
    for (const action of alterTableActions(stmt)) {
      if (/^(?:enable|disable|force|no force) row level security\b/.test(action)) out.push(change(name, 'rls'))
      const column = new RegExp(`^(?:drop|rename) column (?:if exists )?(${id})`).exec(action)
      if (column) out.push(change(name, 'column', [bare(column[1]!)]))
      // The action itself is only known when it runs.
      if (action.startsWith(UNKNOWN_NAME)) out.push(change(UNKNOWN_NAME, 'table'))
    }
    return out
  }
  const fn = new RegExp(`^(?:create (?:or replace )?|alter |drop )(?:function|procedure|routine) (?:if exists )?(${id})`).exec(stmt)
  if (fn) {
    const list = stmt.startsWith('drop') ? namesIn(stmt.replace(/^drop \w+ (?:if exists )?/, '').replace(/ (?:cascade|restrict)$/, '')) : [fn[1]!]
    return list.map((n) => change(`${bare(n)}()`, 'function'))
  }
  const dropped = /^drop ((?:materialized )?view|table) (?:if exists )?(.+?)(?: cascade| restrict)?$/.exec(stmt)
  if (dropped) return namesIn(dropped[2]!).map((n) => change(bare(n), dropped[1] === 'table' ? 'table' : 'view'))
  const view = new RegExp(`^(?:create (?:or replace )?|alter )(?:recursive )?(?:materialized )?view (?:if (?:not )?exists )?(${id})`).exec(stmt)
  if (view) return [change(bare(view[1]!), 'view')]
  // "drop %s %I", "create or replace %s": what it is about is only known when it runs.
  if (new RegExp(`^(?:create|alter|drop) (?:or replace )?(?:(?:role|user|group) )?${UNKNOWN_NAME}`).test(stmt) || blindDefaults(stmt) || (/^(?:grant|revoke)\b/.test(stmt) && stmt.includes(UNKNOWN_NAME))) return [change(UNKNOWN_NAME, 'table')]
  return []
}

/** A permission change that is on no table, view or function of the public schema, so the policy scan does not cover it. */
const ELSEWHERE = /^(?:grant|revoke)\b|^(?:create|alter|drop) (?:role|group|user(?! mapping))\b/

/** Does it give something only to the service role, which bypasses row level security already? */
function onlyServiceRole(list: string): boolean {
  const names = list.split(',').map((g) => g.trim().replace(/"/g, ''))
  return names.length > 0 && names.every((g) => g === 'service_role')
}

const MEMBER = /\b(?:anon|authenticated|public)\b/

/**
 * A change outside the public schema's tables that can open data to visitors or signed-in people whatever
 * the policies say: a role that skips row level security, membership of a role, or more than USAGE on a
 * schema or a sequence for anon or everyone. The rest of ELSEWHERE is only named.
 */
function opensElsewhere(stmt: string): boolean {
  if (/^(?:create|alter) (?:role|user|group)\b/.test(stmt)) {
    const members = /\b(?:add user|role|user|admin)\s+(.+)$/.exec(stmt.replace(/^\w+ \w+ \S+/, ''))
    return /\b(?:bypassrls|superuser)\b/.test(stmt) || (members !== null && MEMBER.test(members[1]!))
  }
  const grant = /^grant (.+?) (?:on (.+?) )?to (.+?)(?: with .*| granted by .*)?$/.exec(stmt)
  if (!grant) return false
  const [, rights, on, to] = grant
  if (!on) return MEMBER.test(to!)
  if (!/^(?:schema|sequence|all sequences in schema)\b/.test(on) || !/\b(?:anon|public)\b/.test(to!)) return false
  return rights!.split(',').some((r) => r.trim() !== 'usage')
}

function serviceRoleGrant(stmt: string): boolean {
  const m = /^grant\b.*\bto\s+(.+?)(?:\s+with\s+grant\s+option)?$/.exec(stmt)
  return m !== null && onlyServiceRole(m[1]!)
}

/**
 * A statement on an unknown object that can neither open nor take away access: a grant or a new
 * policy for the service role alone, row level security turned on, or a function's search_path set.
 * Anything else is looked at.
 */
function closesNothingAndOpensNothing(stmt: string): boolean {
  if (serviceRoleGrant(stmt)) return true
  const policy = /^create policy .*? to (.+?)(?: using\b.*| with check\b.*)?$/.exec(stmt)
  if (policy) return onlyServiceRole(policy[1]!)
  if (/^alter (?:function|procedure|routine) .* set search_path (?:=|to) [^()]*$/.test(stmt)) return !/\bsecurity (?:definer|invoker)\b/.test(stmt)
  if (!stmt.startsWith('alter table ')) return false
  const actions = alterTableActions(stmt)
  return actions.length > 0 && actions.every((a) => /^(?:enable|force) row level security$/.test(a))
}

/** Objects the pull request creates new (`create table x`, not `or replace` or `if not exists`), with the statements that do. */
function createdObjects(stmts: ReadonlyArray<{ s: SqlStatement; file: string }>): Map<string, Array<{ s: SqlStatement; file: string }>> {
  const id = SQL_QUALIFIED
  const out = new Map<string, Array<{ s: SqlStatement; file: string }>>()
  for (const x of stmts) {
    const st = x.s.sql
    const add = (name: string) => { if (!name.includes(UNKNOWN_NAME)) out.set(name, [...(out.get(name) ?? []), x]) }
    const t = new RegExp(`^create (?:unlogged )?table (${id})`).exec(st)
    if (t && !/^create (?:unlogged )?table if not exists/.test(st)) add(bare(t[1]!))
    const fn = new RegExp(`^create (?:function|procedure) (${id})\\s*\\(`).exec(st)
    if (fn) add(`${bare(fn[1]!)}()`)
    const v = new RegExp(`^create (?:materialized )?view (${id})`).exec(st)
    if (v && !/ view if not exists/.test(st)) add(bare(v[1]!))
  }
  return out
}

/** A statement for a person to look at: its object is only known when it runs, or `look` says what to look at. */
interface UnknownStatement {
  text: string
  look?: string
  file: string
  line: number
}

interface PrivilegeReview {
  changes: PrivilegeChange[]
  /** Statements that need no scan: see privilegeReview. */
  excused: number
  /** On an object only known when it runs, and able to open or take away access. */
  unknown: UnknownStatement[]
  /** Outside the scan, and able to open data whatever the policies say: see opensElsewhere. */
  opens: UnknownStatement[]
  /** On an object only known when it runs, and harmless whichever it is. */
  notes: UnknownStatement[]
  /** SQL files with no diff, or one that could not be read to its end. */
  unread: string[]
  /** Changes to who may use a schema, a sequence, a type, a role or another schema's tables: see ELSEWHERE. */
  elsewhere: number
  /** Policies it creates, and how many of them only if no policy of that name exists. */
  created: { policies: number; ifMissing: number }
}

/**
 * What the pull request's SQL files change in permissions, policies, functions and views, and how
 * many statements need no scan (sieve S-r8-4): a grant only to the service role, what objects made
 * later get, and any change to an object the same pull request creates new, which no existing policy
 * can read yet. A revoke from a signed-in role still counts: that is the 2026-12-03 incident this
 * item exists for.
 */
export function privilegeReview(files: ReadonlyArray<SqlFile>): PrivilegeReview {
  const out: PrivilegeReview = { changes: [], excused: 0, unknown: [], opens: [], notes: [], unread: [], elsewhere: 0, created: { policies: 0, ifMissing: 0 } }
  const stmts: Array<{ s: SqlStatement; file: string }> = []
  for (const f of files) {
    if (!MIGRATION_FILE.test(f.filename) || f.status === 'removed') continue
    const { statements, whole } = readSql(f)
    if (!whole) out.unread.push(f.filename)
    for (const s of statements) if (s.added) stmts.push({ s, file: f.filename })
  }
  const fresh = createdObjects(stmts)
  const seen = new Set<string>()
  for (const { s, file } of stmts) {
    const at = { text: s.raw, file, line: s.line }
    // One line of a loop is one thing to look at.
    const once = (list: UnknownStatement[], look?: string) => {
      const key = `${file} ${s.line} ${s.raw}`
      if (!seen.has(key)) list.push(look ? { ...at, look } : at)
      seen.add(key)
    }
    if (s.opaque) { once(out.unknown, LOOK_AT[s.opaque]); continue }
    if (/^alter default privileges\b/.test(s.sql) && !blindDefaults(s.sql)) { out.excused++; continue }
    const found = changeOf(s.sql, file)
    if (found.length === 0) {
      if (opensElsewhere(s.sql)) once(out.opens)
      else if (ELSEWHERE.test(s.sql) && !serviceRoleGrant(s.sql)) out.elsewhere++
      else if (serviceRoleGrant(s.sql)) out.excused++
      continue
    }
    if (s.sql.startsWith('create policy ')) {
      out.created.policies++
      if (s.onlyIfMissing) out.created.ifMissing++
    }
    if (found.some((c) => c.object.includes(UNKNOWN_NAME))) {
      if (closesNothingAndOpensNothing(s.sql)) once(out.notes)
      else once(out.unknown, s.remade ? LOOK_AT.which : undefined)
      out.changes.push(...found.filter((c) => !c.object.includes(UNKNOWN_NAME)))
      continue
    }
    if (serviceRoleGrant(s.sql)) { out.excused++; continue }
    // A create under a condition is new only for what stands under that condition too; ids are per file.
    const isNew = (object: string) => (fresh.get(object) ?? []).some((made) => made.s.branches.length === 0 || (made.file === file && alwaysRunsWith(made.s, s)))
    const kept = found.filter((c) => !isNew(c.object))
    if (kept.length < found.length) out.excused++
    out.changes.push(...kept)
  }
  return out
}

/** What the pull request's SQL files change in permissions, policies, functions and views. */
export function privilegeChanges(files: ReadonlyArray<SqlFile>): PrivilegeChange[] {
  return privilegeReview(files).changes
}

/**
 * The policies on other tables that read a changed object. A change to every
 * table ("*") reaches every policy that reads another table, one to every
 * function ("*()") every policy that calls one.
 * @internal Exported for tests.
 */
export function dependentPolicies(changes: readonly PrivilegeChange[], refs: readonly PolicyRef[]): DependentPolicy[] {
  const objects = new Set(changes.map((c) => c.object))
  const everyTable = objects.has('*')
  const everyFunction = objects.has('*()')
  const out: DependentPolicy[] = []
  for (const p of refs) {
    if (objects.has(p.table)) continue
    const reads = p.refs.filter((r) => objects.has(r) || (r.endsWith('()') ? everyFunction : everyTable))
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
  /** `gap: 'scan'`: Not checked only because there is no usable Security scan, which is a setup step. */
  | { status: 'not_checked' | 'pass' | 'fail'; label: string; detail: string; evidence: Record<string, unknown>; gap?: 'scan' }

function describe(c: PrivilegeChange): string {
  if (c.object === '*') return 'every table'
  if (c.object === '*()') return 'every function'
  const cols = c.columns.length ? ` (${c.columns.slice(0, 3).join(', ')}${c.columns.length > 3 ? ', …' : ''})` : ''
  return `${c.object}${cols}`
}

/** The Mushi check item for the pull request's permission changes. */
export function blastRadiusItem(
  files: ReadonlyArray<SqlFile>,
  scan: PolicyScan | null,
  now: Date,
  opts: { scanWithoutRefsAt?: string | null } = {},
): BlastRadiusItem {
  const { changes, excused, unknown, opens, notes, unread, elsewhere, created } = privilegeReview(files)
  const names = [...new Set(changes.map(describe))]
  const what = names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`
  // What the reader could not see, and what a person needs to know to judge the rest.
  const gaps: string[] = []
  if (unread.length > 0) gaps.push(`Mushi Mushi could not read ${unread.length === 1 ? 'one SQL file' : `${unread.length} SQL files`} to the end (${unread.slice(0, 3).join(', ')}${unread.length > 3 ? ', …' : ''}), so it may change more. Look at ${unread.length === 1 ? 'it' : 'them'} yourself.`)
  // Each kind says what to look at. The rest only name their table when they run.
  for (const look of new Set(unknown.map((u) => u.look))) {
    if (!look) continue
    const of = unknown.filter((u) => u.look === look)
    gaps.push(`${look} It is ${of[0]!.text} (${of[0]!.file}:${of[0]!.line})${of.length > 1 ? `, and ${of.length - 1} more like it` : ''}. Then override with what you checked.`)
  }
  if (opens.length > 0) {
    gaps.push(`${opens.length === 1 ? 'One statement lets a role past the policies, or gives' : `${opens.length} statements let a role past the policies, or give`} visitors or signed-in people a role or more than USAGE on a schema or a sequence: ${opens[0]!.text} (${opens[0]!.file}:${opens[0]!.line}). The Security scan does not cover that. Check who can read and write after it, then override with what you checked.`)
  }
  const blind = unknown.filter((u) => !u.look)
  if (blind.length > 0) {
    const first = blind[0]!
    gaps.push(`${blind.length === 1 ? 'One statement names' : `${blind.length} statements name`} what ${blind.length === 1 ? 'it changes' : 'they change'} only when ${blind.length === 1 ? 'it runs' : 'they run'}, so Mushi Mushi can't tell which table that is: ${first.text} (${first.file}:${first.line}). Check who can read and write after it, then override with what you checked.`)
  }
  const extra: string[] = []
  if (created.ifMissing > 0) {
    extra.push(created.ifMissing === created.policies
      ? `${created.policies === 1 ? 'Its new policy is' : `Its ${created.policies} new policies are`} created only if no policy of that name exists.`
      : `${created.ifMissing} of its ${created.policies} new policies are created only if no policy of that name exists.`)
  }
  if (notes.length > 0) extra.push(`${notes.length === 1 ? 'One statement names its table' : `${notes.length} statements name their table`} only when ${notes.length === 1 ? 'it runs' : 'they run'}, and none of that can open a table or take access away.`)
  if (elsewhere > 0) extra.push(`${elsewhere === 1 ? 'One statement changes' : `${elsewhere} statements change`} who may use a schema, a sequence, a type, a role or tables outside the public schema. The Security scan does not cover those: look at ${elsewhere === 1 ? 'it' : 'them'} yourself.`)
  const say = (...parts: string[]) => parts.filter(Boolean).join(' ')
  const evidence: Record<string, unknown> = {
    ...(changes.length > 0 ? { changes: changes.slice(0, 30) } : {}),
    ...(excused > 0 && changes.length === 0 ? { excused } : {}),
    ...(elsewhere > 0 ? { elsewhere } : {}),
    ...(unknown.length > 0 ? { unknown: unknown.slice(0, 30) } : {}),
    ...(opens.length > 0 ? { opens: opens.slice(0, 30) } : {}),
    ...(notes.length > 0 ? { notes: notes.slice(0, 30) } : {}),
    ...(unread.length > 0 ? { unread: unread.slice(0, 30) } : {}),
  }

  const fresh = scan && now.getTime() - Date.parse(scan.scannedAt) <= POLICY_SCAN_MAX_AGE_DAYS * 24 * 3600_000
  const deps = fresh ? dependentPolicies(changes, scan.refs) : []
  if (scan && deps.length > 0) {
    const first = deps[0]!
    const tables = [...new Set(deps.map((d) => d.table))]
    return {
      status: 'fail',
      label: `Policies: ${tables.length} other table${tables.length === 1 ? '' : 's'} read what changed`,
      detail: say(`It changes permissions on ${what}, and the policy "${first.policy}" on ${first.table} reads ${first.reads.join(', ')}${deps.length > 1 ? ` (${deps.length - 1} more polic${deps.length === 2 ? 'y' : 'ies'})` : ''}. Check those tables still work for signed-in and signed-out users, then override with what you checked.`, ...extra, ...gaps),
      evidence: { ...evidence, scannedAt: scan.scannedAt, dependents: deps.slice(0, 20), total: deps.length },
    }
  }
  if (gaps.length > 0) {
    return {
      status: 'not_checked',
      label: unread.length > 0
        ? `Policies: ${unread.length} SQL ${unread.length === 1 ? 'file' : 'files'} not all read`
        : `Policies: ${unknown.length + opens.length} ${unknown.length + opens.length === 1 ? 'statement' : 'statements'} not checked`,
      detail: say(...gaps, ...extra),
      evidence: { ...evidence, scannedAt: scan?.scannedAt ?? null },
    }
  }
  if (changes.length === 0 && (excused > 0 || notes.length > 0 || elsewhere > 0)) {
    return {
      status: 'pass',
      label: 'Policies: nothing an existing policy reads',
      detail: say(excused > 0 ? 'Its permission changes are grants to the service role, set what later objects get, or touch objects this pull request creates, so no existing policy can read them.' : '', ...extra),
      evidence,
    }
  }
  if (changes.length === 0) {
    return { status: 'not_needed', label: 'Policies: no permission change', detail: 'No SQL file grants, revokes or changes a policy, row level security, a function or a view.' }
  }
  // A scan from before policy references were recorded is a scan, not a missing one (sieve S-r8-5).
  const withoutRefs = !scan && opts.scanWithoutRefsAt && now.getTime() - Date.parse(opts.scanWithoutRefsAt) <= POLICY_SCAN_MAX_AGE_DAYS * 24 * 3600_000
  if (withoutRefs) {
    return {
      status: 'not_checked',
      gap: 'scan',
      label: 'Policies: not checked',
      detail: say(`It changes permissions on ${what}. The last Security scan of your database (${opts.scanWithoutRefsAt!.slice(0, 10)}) was made before Mushi Mushi recorded which tables each policy reads. Run the Supabase data check again (Scan now on "Is it safe to ship?", with Supabase connected), then Check again.`, ...extra),
      evidence: { ...evidence, scannedAt: null, scanWithoutRefsAt: opts.scanWithoutRefsAt },
    }
  }
  if (!scan || !fresh) {
    return {
      status: 'not_checked',
      gap: 'scan',
      label: 'Policies: not checked',
      detail: say(`It changes permissions on ${what}, but Mushi Mushi has no Security scan of your database from the last ${POLICY_SCAN_MAX_AGE_DAYS} days to see which other tables read them. Run Scan now on "Is it safe to ship?", then Check again.`, ...extra),
      evidence: { ...evidence, scannedAt: scan?.scannedAt ?? null },
    }
  }
  return {
    status: 'pass',
    label: 'Policies: nothing else reads what changed',
    detail: say(`It changes permissions on ${what}; no policy on another table reads them (Security scan of ${scan.scannedAt.slice(0, 10)}).`, ...extra),
    evidence: { ...evidence, scannedAt: scan.scannedAt, dependents: [] },
  }
}
