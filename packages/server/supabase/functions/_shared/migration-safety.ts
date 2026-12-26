/**
 * FILE: packages/server/supabase/functions/_shared/migration-safety.ts
 * PURPOSE: The "Migrations" item of Mushi check (ADR 0127): rules for SQL a pull
 *          request adds to a migration file, in the spirit of Squawk
 *          (squawkhq.com). A migration that drops a policy, turns row level
 *          security off, drops a column or a table, adds a NOT NULL column
 *          with no default, changes a column's type or builds an index that
 *          blocks writes can break a live app the moment it is applied.
 *
 *          Static only: Mushi reads the added lines and never runs the SQL.
 *          sql-reader.ts gives the statements: a DO block's count like any
 *          other, a function's body when the same file calls it. Only statements the pull
 *          request changes count, so one it removes is never a hit.
 *
 *          Holds (HOLD_RULES) put the check on "Needs you"; notes (a missing
 *          lock_timeout, a plain CREATE INDEX) are shown and never hold. A
 *          revoke on something the same file creates, and a policy dropped
 *          and created again under the same name, are not hits.
 *
 *          A person can waive one rule for one statement with a comment
 *          just above it or on it: `-- mushi:allow <rule> <reason>`. A
 *          waiver with no reason is itself a hit.
 *
 *          A statement whose table is only known when it runs (EXECUTE with a
 *          built name) is "not checked", never "nothing risky" (2026-12-26).
 *
 *          Pure: pr-check.ts calls migrationSafetyItem.
 */

import { alwaysRunsWith, alterTableActions, LOOK_AT, readSql, SQL_NAME, SQL_QUALIFIED, UNKNOWN_NAME, type SqlFile, type SqlStatement } from './sql-reader.ts'

/** Squawk's names: ban-drop-column, ban-drop-table, adding-required-field, changing-column-type,
 * require-concurrent-index-creation, require-timeout-settings; the policy, RLS and revoke rules are Mushi's own.
 * @internal Exported for unit tests only. */
export type MigrationRuleId =
  | 'drop-policy'
  | 'alter-policy'
  | 'rls-disabled'
  | 'revoke'
  | 'drop-column'
  | 'drop-table'
  | 'add-not-null-without-default'
  | 'alter-column-type'
  | 'index-not-concurrent'
  | 'no-lock-timeout'
  | 'bare-waiver'
  | 'built-sql'

interface MigrationHit {
  rule: MigrationRuleId
  file: string
  /** 1-based line in the head file where the statement starts. */
  line: number
  /** The statement, cut to 160 characters. */
  text: string
  /** One plain sentence: what can break, and what to do. */
  message: string
}

/**
 * Rules that hold the pull request ("Needs you"). The others are notes: shown
 * with the item, never a hold. Measured on Mushi's own 673 migrations
 * (2026-12-05): a missing lock_timeout hit 297 files and a plain CREATE INDEX
 * 134, so as holds they would stop most migration pull requests for a risk
 * that rarely bites. Keep this list short: a hold must be a real decision.
 * @internal Exported for unit tests only.
 */
export const HOLD_RULES: ReadonlySet<MigrationRuleId> = new Set<MigrationRuleId>([
  'drop-policy',
  'alter-policy',
  'rls-disabled',
  'revoke',
  'drop-column',
  'drop-table',
  'add-not-null-without-default',
  'alter-column-type',
  'bare-waiver',
])

const MESSAGE: Readonly<Record<MigrationRuleId, string>> = {
  'drop-policy': 'It drops a row level security policy: until a new one exists, the table may be closed to everyone or open to the wrong people. Check who can read and write it after this runs.',
  'alter-policy': 'It changes who a row level security policy applies to or what it allows. Check the table still works for signed-in and signed-out users.',
  'rls-disabled': 'It turns row level security off (or stops forcing it) on a table: every role with a grant can then read and write every row.',
  revoke: 'It takes a permission away: screens or functions that use it stop working for that role. Check every caller still has what it needs.',
  'drop-column': 'It drops a column: code still deployed that reads or writes it fails until the new code is live. Stop using the column first, then drop it in a later release.',
  'drop-table': 'It drops a table and its data. Make sure nothing reads it and the data is backed up or no longer needed.',
  'add-not-null-without-default': 'It adds a NOT NULL column with no default: the migration fails on a table that has rows, and old code that inserts rows without it fails.',
  'alter-column-type': 'It changes a column\'s type: Postgres rewrites the table under an exclusive lock, and code that expects the old type may break.',
  'index-not-concurrent': 'It builds an index without CONCURRENTLY: writes to the table wait until the index is built. On a large table, build it concurrently outside the migration\'s transaction.',
  'no-lock-timeout': 'It alters a table with no lock_timeout set earlier in the file: if the lock waits, every query on the table waits behind it. Add "set lock_timeout = \'5s\';" first.',
  'bare-waiver': 'A "mushi:allow" comment gives no reason. Say why the change is safe after the rule name.',
  'built-sql': LOOK_AT.text,
}

const MIGRATION_FILE = /(^|\/)(migrations?|migrate)\/.*\.sql$|(^|\/)supabase\/[^/]+\.sql$/i

/** Is this path a migration file the rules read? @internal Exported for unit tests only. */
export function isMigrationFile(path: string): boolean {
  return MIGRATION_FILE.test(path)
}

const IDENT = SQL_NAME
const QUALIFIED = SQL_QUALIFIED
const bare = (name: string) => name.replace(/"/g, '').split('.').pop()!.toLowerCase()

function createdTable(sql: string): string | null {
  const m = new RegExp(`^create (?:(?:temp|temporary|unlogged) )?table (?:if not exists )?(${QUALIFIED})`).exec(sql)
  return m ? bare(m[1]!) : null
}

/** A function, view or sequence this statement creates (a table: createdTable). */
function createdObject(sql: string): string | null {
  const m = new RegExp(`^create (?:or replace )?(?:function|procedure|(?:materialized )?view|sequence) (?:if not exists )?(${QUALIFIED})`).exec(sql)
  return m ? bare(m[1]!) : null
}

/** "name on table" of a policy a statement creates or drops. */
function policyKey(sql: string, verb: 'create' | 'drop'): string | null {
  const m = new RegExp(`^${verb} policy (?:if exists )?(${IDENT}) on (${QUALIFIED})`).exec(sql)
  return m ? `${m[1]!.replace(/"/g, '')} on ${bare(m[2]!)}` : null
}

/** The objects a REVOKE names (functions without their arguments), or null for a schema-wide one. */
function revokedObjects(sql: string): string[] | null {
  const m = /^revoke .*? on (.*?) from /.exec(sql)
  if (!m) return null
  const target = m[1]!.replace(/\([^)]*\)/g, '')
  if (/^all (?:tables|functions|sequences|routines|procedures) in schema\b|^schema\b/.test(target)) return null
  return target
    .replace(/^(?:table|function|procedure|routine|sequence|(?:materialized )?view) /, '')
    .split(',')
    .map((o) => bare(o.trim()))
    .filter(Boolean)
}

/** Does the statement name its object only when it runs? A policy or column with a built name on a table it names does not count. */
function objectUnknown(sql: string): boolean {
  const onTable = /^(?:create|alter|drop) policy .*? on (\S+)/.exec(sql) ?? /^create (?:unique )?index .*? on (?:only )?(\S+)/.exec(sql)
  if (onTable) return onTable[1]!.includes(UNKNOWN_NAME)
  const table = alteredTable(sql)
  if (table) return table.includes(UNKNOWN_NAME)
  if (/^revoke\b/.test(sql)) return (/ on (.*?) from /.exec(sql)?.[1] ?? UNKNOWN_NAME).includes(UNKNOWN_NAME)
  return sql.includes(UNKNOWN_NAME)
}

type Names = { has: (name: string) => boolean }

/** What the rest of the file says, so a statement is judged with its neighbours. */
interface FileContext {
  /** Tables the file creates. */
  tables: Names
  /** Tables, functions, views and sequences the file creates (or replaces). */
  objects: Names
  /** Policies the file creates further down, as "name on table". */
  policies: Names
}

function alteredTable(sql: string): string | null {
  const m = new RegExp(`^alter table (?:if exists )?(?:only )?(${QUALIFIED})`).exec(sql)
  return m ? bare(m[1]!) : null
}

/** Which rules one statement breaks. `lockTimeout` = set earlier in the file. */
function rulesOf(sql: string, ctx: FileContext, lockTimeout: boolean): MigrationRuleId[] {
  const hits: MigrationRuleId[] = []
  // A drop and a create of the same policy in one file is a replace (the usual idempotent pattern).
  const droppedPolicy = /^drop policy\b/.test(sql) ? policyKey(sql, 'drop') : null
  if (/^drop policy\b/.test(sql) && !(droppedPolicy && ctx.policies.has(droppedPolicy))) hits.push('drop-policy')
  if (/^alter policy\b/.test(sql) && !/\brename to\b/.test(sql)) hits.push('alter-policy')
  // Taking a permission off something this file creates is a hardening default, not a breakage.
  const revoked = /^revoke\b/.test(sql) ? revokedObjects(sql) : null
  if (/^revoke\b/.test(sql) && !(revoked && revoked.length > 0 && revoked.every((o) => ctx.objects.has(o)))) hits.push('revoke')
  const dropped = new RegExp(`^drop table (?:if exists )?(${QUALIFIED}(?:\\s*,\\s*${QUALIFIED})*)`).exec(sql)
  if (dropped && dropped[1]!.split(',').some((t) => !ctx.tables.has(bare(t.trim())))) hits.push('drop-table')
  const createdIndex = new RegExp(`^create (?:unique )?index (?!concurrently\\b)(?:if not exists )?(?:${IDENT} )?on (?:only )?(${QUALIFIED})`).exec(sql)
  if (createdIndex && !ctx.tables.has(bare(createdIndex[1]!))) hits.push('index-not-concurrent')
  const table = alteredTable(sql)
  if (table) {
    const fresh = ctx.tables.has(table)
    if (/\b(disable row level security|no force row level security)\b/.test(sql)) hits.push('rls-disabled')
    if (/\bdrop column\b/.test(sql)) hits.push('drop-column')
    if (!fresh) {
      // Each ADD COLUMN clause of the statement, up to the next comma at depth 0.
      for (const clause of alterTableActions(sql)) {
        if (/^add (?:column )?(?:if not exists )?/.test(clause) && !/^add (constraint|primary|unique|foreign|check)\b/.test(clause) && /\bnot null\b/.test(clause) && !/\bdefault\b/.test(clause) && !/\bgenerated\b/.test(clause)) {
          hits.push('add-not-null-without-default')
          break
        }
      }
      if (new RegExp(`\\balter (?:column )?${IDENT} (?:set data )?type\\b`).test(sql)) hits.push('alter-column-type')
      if (!lockTimeout) hits.push('no-lock-timeout')
    }
  }
  return hits
}

interface MigrationScan {
  hits: MigrationHit[]
  /** Statements a hold rule matches, or that say nothing about themselves, on a table only known when they run. */
  unknown: MigrationHit[]
  /** Migration files the rules read. */
  read: string[]
  /** Migration files with no diff, or one that could not be read to its end: never a pass. */
  unread: string[]
}

const UNKNOWN_MESSAGE = 'It names its table only when it runs, so Mushi Mushi can\'t tell which table it changes.'

/** Every rule hit in the pull request's migration files. @internal Exported for unit tests only. */
export function migrationSafetyHits(files: ReadonlyArray<SqlFile>): MigrationScan {
  const hits: MigrationHit[] = []
  const unknown: MigrationHit[] = []
  const read: string[] = []
  const unread: string[] = []
  for (const f of files) {
    if (!isMigrationFile(f.filename) || f.status === 'removed') continue
    const { statements: stmts, whole } = readSql(f)
    if (f.patch === null || !whole) unread.push(f.filename)
    if (f.patch === null) continue
    read.push(f.filename)
    const known = (name: string | null): name is string => name !== null && !name.includes(UNKNOWN_NAME)
    type Made = Map<string, Array<{ s: SqlStatement; at: number }>>
    const tables: Made = new Map()
    const objects: Made = new Map()
    const policies: Made = new Map()
    const note = (map: Made, name: string | null, s: SqlStatement, at: number) => {
      if (!known(name)) return
      const list = map.get(name)
      if (list) list.push({ s, at })
      else map.set(name, [{ s, at }])
    }
    for (const [at, s] of stmts.entries()) {
      const table = createdTable(s.sql)
      note(tables, table, s, at)
      note(objects, table ?? createdObject(s.sql), s, at)
      // "Only if none of that name exists", after a drop of that name, is always: that one condition does not count.
      note(policies, policyKey(s.sql, 'create'), s.onlyIfMissing ? { ...s, branches: s.branches.slice(0, -1) } : s, at)
    }
    // What the file creates whenever `s` runs. A create under a condition `s` does not share excuses nothing.
    const contextOf = (s: SqlStatement, at: number): FileContext => {
      const has = (map: Made, after = -1) => ({ has: (name: string) => (map.get(name) ?? []).some((m) => m.at > after && alwaysRunsWith(m.s, s)) })
      return { tables: has(tables), objects: has(objects), policies: has(policies, at) }
    }
    let lockTimeout = false
    let lockNoted = false
    // A loop runs one line for many tables: that is one thing to look at.
    const seen = new Map<string, { hit: MigrationHit; texts: Set<string> }>()
    const add = (list: MigrationHit[], hit: MigrationHit, ran = false) => {
      const key = `${hit.rule} ${hit.line} ${list === unknown} ${ran ? '' : hit.text}`
      const before = seen.get(key)
      if (before) { before.texts.add(hit.text); return }
      seen.set(key, { hit, texts: new Set([hit.text]) })
      list.push(hit)
    }
    for (const [at, s] of stmts.entries()) {
      if (/^set (?:local )?lock_timeout\b/.test(s.sql)) lockTimeout = true
      if (!s.added) continue
      const waived = new Set<string>()
      for (const w of s.waivers) {
        if (w.reason.length < 3) add(hits, { rule: 'bare-waiver', file: f.filename, line: w.line, text: `-- mushi:allow ${w.rule}`, message: MESSAGE['bare-waiver'] })
        else waived.add(w.rule)
      }
      if (s.opaque) {
        if (!waived.has('built-sql')) add(unknown, { rule: 'built-sql', file: f.filename, line: s.line, text: s.raw, message: LOOK_AT[s.opaque] })
        continue
      }
      const ctx = contextOf(s, at)
      for (const rule of rulesOf(s.sql, ctx, lockTimeout)) {
        if (waived.has(rule)) continue
        // One lock_timeout note per file is enough: the fix is one line at the top.
        if (rule === 'no-lock-timeout') { if (lockNoted) continue; lockNoted = true }
        const blind = s.ran && HOLD_RULES.has(rule) && objectUnknown(s.sql)
        const hit: MigrationHit = { rule, file: f.filename, line: s.line, text: s.raw, message: blind ? `${MESSAGE[rule]} ${UNKNOWN_MESSAGE}` : MESSAGE[rule] }
        add(blind ? unknown : hits, hit, s.ran)
      }
    }
    for (const { hit, texts } of seen.values()) if (texts.size > 1) hit.text = `${hit.text} (and ${texts.size - 1} more from this line)`
  }
  return { hits, unknown, read, unread }
}

/** The Mushi check item (status words: OK, Needs you, Not checked). Notes never hold. */
export function migrationSafetyItem(files: ReadonlyArray<SqlFile>): {
  status: 'pass' | 'fail' | 'not_checked' | 'not_needed'
  label: string
  detail: string
  hits?: MigrationHit[]
  /** Notes (never a hold): kept out of `hits`, which GitHub and the console list as problems. */
  evidence?: { notes?: MigrationHit[]; unread?: string[] }
} {
  const scan = migrationSafetyHits(files)
  const total = new Set([...scan.read, ...scan.unread]).size
  if (total === 0) {
    return { status: 'not_needed', label: 'Migrations: none changed', detail: 'No migration file changed.' }
  }
  const holds = scan.hits.filter((h) => HOLD_RULES.has(h.rule))
  const notes = scan.hits.filter((h) => !HOLD_RULES.has(h.rule))
  const noteWords = notes.length > 0 ? ` ${notes.length === 1 ? 'One note' : `${notes.length} notes`}, not a hold: ${notes[0]!.message} (${notes[0]!.file}:${notes[0]!.line})` : ''
  const unread = scan.unread.length
  const unreadWords = unread > 0
    ? `Mushi Mushi could not read ${unread === 1 ? 'one migration file' : `${unread} migration files`} to the end (${scan.unread.slice(0, 3).join(', ')}${unread > 3 ? ', …' : ''}): look at ${unread === 1 ? 'it' : 'them'} yourself.`
    : ''
  const blind = scan.unknown[0]
  const blindWords = blind
    ? `${blind.message} (${blind.file}:${blind.line})${scan.unknown.length > 1 ? ` And ${scan.unknown.length - 1} more like it.` : ''} If it is safe, add "-- mushi:allow ${blind.rule} <why>" above it.`
    : ''
  const evidence = notes.length > 0 || unread > 0
    ? { evidence: { ...(notes.length > 0 ? { notes: notes.slice(0, 40) } : {}), ...(unread > 0 ? { unread: scan.unread.slice(0, 40) } : {}) } }
    : {}
  if (holds.length > 0) {
    const first = holds[0]!
    const rules = [...new Set(holds.map((h) => h.rule))]
    return {
      status: 'fail',
      label: `Migrations: ${holds.length} risky ${holds.length === 1 ? 'statement' : 'statements'}`,
      detail: [`${first.message} (${first.file}:${first.line})${holds.length > 1 ? ` And ${holds.length - 1} more (${rules.join(', ')}).` : ''} If it is safe, add "-- mushi:allow ${first.rule} <why>" above it.`, unreadWords, blindWords].filter(Boolean).join(' '),
      hits: [...holds, ...scan.unknown].slice(0, 40),
      ...evidence,
    }
  }
  if (unread > 0 || blind) {
    return {
      status: 'not_checked',
      label: unread > 0
        ? `Migrations: ${unread} of ${total} ${total === 1 ? 'file' : 'files'} not all read`
        : `Migrations: ${scan.unknown.length} ${scan.unknown.length === 1 ? 'statement' : 'statements'} not checked`,
      detail: `${[unreadWords, blindWords].filter(Boolean).join(' ')}${noteWords}`,
      ...(blind ? { hits: scan.unknown.slice(0, 40) } : {}),
      ...evidence,
    }
  }
  return {
    status: 'pass',
    label: notes.length > 0 ? `Migrations: nothing risky, ${notes.length} ${notes.length === 1 ? 'note' : 'notes'}` : 'Migrations: nothing risky',
    detail: `No migration drops a policy, a column or a table, turns row level security off, takes a permission away, adds a NOT NULL column with no default or changes a column type.${noteWords}`,
    ...(notes.length > 0 ? { evidence: { notes: notes.slice(0, 40) } } : {}),
  }
}
