/**
 * FILE: packages/server/supabase/functions/_shared/migration-safety.ts
 * PURPOSE: The "Migrations" item of Mushi check (release flag
 *          pr_check_migration_safety, ADR 0122): rules for SQL a pull
 *          request adds to a migration file, in the spirit of Squawk
 *          (squawkhq.com). A migration that drops a policy, turns row level
 *          security off, drops a column or a table, adds a NOT NULL column
 *          with no default, changes a column's type or builds an index that
 *          blocks writes can break a live app the moment it is applied.
 *
 *          Static only: Mushi reads the added lines and never runs the SQL.
 *          Comments are stripped, statements are joined across lines, and
 *          text inside $$ … $$ (a function body) is never read as a
 *          statement. Only statements with at least one added line count,
 *          so a line the pull request removes is never a hit.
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
 *          Pure and import-free: pr-check.ts calls migrationSafetyItem.
 */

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
}

const MIGRATION_FILE = /(^|\/)(migrations?|migrate)\/.*\.sql$|(^|\/)supabase\/[^/]+\.sql$/i

/** Is this path a migration file the rules read? @internal Exported for unit tests only. */
export function isMigrationFile(path: string): boolean {
  return MIGRATION_FILE.test(path)
}

interface Statement {
  /** Lower case, whitespace collapsed, comments and dollar-quoted bodies kept out of the text. */
  sql: string
  /** The statement as written (first 160 characters, whitespace collapsed). */
  raw: string
  line: number
  added: boolean
  /** Waiver comments in the statement or just above it: [rule, reason]. */
  waivers: Array<{ rule: string; reason: string; line: number }>
}

const WAIVER = /--\s*mushi:allow\s+([a-z-]+)\s*(.*)$/i

/**
 * The new side of the patch, hunk by hunk: [line number, text, added].
 * A file with no patch gives nothing (the caller reports it as not read).
 */
function newSideHunks(patch: string): Array<Array<{ n: number; text: string; added: boolean }>> {
  const hunks: Array<Array<{ n: number; text: string; added: boolean }>> = []
  let cur: Array<{ n: number; text: string; added: boolean }> | null = null
  let n = 0
  for (const raw of patch.split('\n')) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (h) {
      n = Number(h[1])
      cur = []
      hunks.push(cur)
      continue
    }
    if (!cur || raw.startsWith('\\') || raw.startsWith('-')) continue
    if (raw.startsWith('+')) cur.push({ n: n++, text: raw.slice(1), added: true })
    else cur.push({ n: n++, text: raw.startsWith(' ') ? raw.slice(1) : raw, added: false })
  }
  return hunks
}

/**
 * Split one hunk into statements. Line comments and block comments are
 * stripped (waiver comments are kept aside), text inside single quotes and
 * dollar quotes is kept whole and never split on ";", and each statement
 * remembers its first line and whether any of its lines were added.
 */
function statementsOf(lines: ReadonlyArray<{ n: number; text: string; added: boolean }>): Statement[] {
  const out: Statement[] = []
  let buf = ''
  let raw = ''
  let start = 0
  let added = false
  let waivers: Statement['waivers'] = []
  let inBlock = false
  let dollar: string | null = null
  let inQuote = false
  const flush = () => {
    const sql = buf.replace(/\s+/g, ' ').trim().toLowerCase()
    if (sql) out.push({ sql, raw: raw.replace(/\s+/g, ' ').trim().slice(0, 160), line: start, added, waivers })
    buf = ''
    raw = ''
    start = 0
    added = false
    waivers = []
  }
  for (const l of lines) {
    const text = l.text
    let i = 0
    let lineHasCode = false
    while (i < text.length) {
      if (inBlock) {
        const end = text.indexOf('*/', i)
        if (end < 0) { i = text.length; break }
        inBlock = false
        i = end + 2
        continue
      }
      if (dollar) {
        const end = text.indexOf(dollar, i)
        const stop = end < 0 ? text.length : end + dollar.length
        // The body is not SQL this file runs as a statement: keep a placeholder, not its words.
        if (end >= 0) { buf += ' $body$ '; dollar = null }
        raw += text.slice(i, stop)
        i = stop
        lineHasCode = true
        continue
      }
      if (inQuote) {
        const end = text.indexOf("'", i)
        if (end < 0) { buf += text.slice(i); raw += text.slice(i); i = text.length; break }
        buf += text.slice(i, end + 1)
        raw += text.slice(i, end + 1)
        i = end + 1
        // '' is an escaped quote inside the string.
        if (text[i] === "'") { buf += "'"; raw += "'"; i++; continue }
        inQuote = false
        continue
      }
      const ch = text[i]!
      if (ch === '-' && text[i + 1] === '-') {
        const w = WAIVER.exec(text.slice(i))
        if (w) waivers.push({ rule: w[1]!.toLowerCase(), reason: w[2]!.trim(), line: l.n })
        break
      }
      if (ch === '/' && text[i + 1] === '*') { inBlock = true; i += 2; continue }
      if (ch === "'") { inQuote = true; buf += ch; raw += ch; i++; lineHasCode = true; continue }
      if (ch === '$') {
        const tag = /^\$[a-z_]*\$/i.exec(text.slice(i))
        if (tag) { dollar = tag[0]; raw += tag[0]; i += tag[0].length; lineHasCode = true; if (!start) { start = l.n } continue }
      }
      if (ch === ';') {
        if (lineHasCode || buf.trim()) { if (l.added) added = true }
        flush()
        i++
        lineHasCode = false
        continue
      }
      if (!/\s/.test(ch)) {
        if (!start) start = l.n
        lineHasCode = true
      }
      buf += ch
      raw += ch
      i++
    }
    if (lineHasCode && l.added) added = true
    buf += '\n'
    raw += ' '
  }
  // A statement cut off by the end of the hunk still counts (the rest is outside the diff).
  flush()
  return out
}

const IDENT = String.raw`(?:"[^"]+"|[a-z_][a-z0-9_$]*)`
const QUALIFIED = String.raw`(?:${IDENT}\.)?${IDENT}`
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

/** What the rest of the file says, so a statement is judged with its neighbours. */
interface FileContext {
  /** Tables the file creates. */
  tables: ReadonlySet<string>
  /** Tables, functions, views and sequences the file creates (or replaces). */
  objects: ReadonlySet<string>
  /** Policies the file creates, as "name on table". */
  policies: ReadonlySet<string>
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
      for (const clause of clausesOf(sql)) {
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

/** The comma-separated clauses after "alter table <name>", split at depth 0. */
function clausesOf(sql: string): string[] {
  const body = sql.replace(new RegExp(`^alter table (?:if exists )?(?:only )?${QUALIFIED}\\s*`), '')
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of body) {
    if (ch === '(') depth++
    if (ch === ')') depth = Math.max(0, depth - 1)
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue }
    cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

interface MigrationScan {
  hits: MigrationHit[]
  /** Migration files the rules read. */
  read: string[]
  /** Migration files GitHub sent no diff for: not checked, never a pass. */
  unread: string[]
}

/** Every rule hit in the pull request's migration files. @internal Exported for unit tests only. */
export function migrationSafetyHits(files: ReadonlyArray<{ filename: string; patch: string | null; status?: string }>): MigrationScan {
  const hits: MigrationHit[] = []
  const read: string[] = []
  const unread: string[] = []
  for (const f of files) {
    if (!isMigrationFile(f.filename) || f.status === 'removed') continue
    if (f.patch === null) { unread.push(f.filename); continue }
    read.push(f.filename)
    const stmts = newSideHunks(f.patch).flatMap(statementsOf)
    const tables = new Set(stmts.map((s) => createdTable(s.sql)).filter((t): t is string => t !== null))
    const ctx: FileContext = {
      tables,
      objects: new Set([...tables, ...stmts.map((s) => createdObject(s.sql)).filter((t): t is string => t !== null)]),
      policies: new Set(stmts.map((s) => policyKey(s.sql, 'create')).filter((t): t is string => t !== null)),
    }
    let lockTimeout = false
    let lockNoted = false
    for (const s of stmts) {
      if (/^set (?:local )?lock_timeout\b/.test(s.sql)) lockTimeout = true
      if (!s.added) continue
      const waived = new Set<string>()
      for (const w of s.waivers) {
        if (w.reason.length < 3) hits.push({ rule: 'bare-waiver', file: f.filename, line: w.line, text: `-- mushi:allow ${w.rule}`, message: MESSAGE['bare-waiver'] })
        else waived.add(w.rule)
      }
      for (const rule of rulesOf(s.sql, ctx, lockTimeout)) {
        if (waived.has(rule)) continue
        // One lock_timeout note per file is enough: the fix is one line at the top.
        if (rule === 'no-lock-timeout') { if (lockNoted) continue; lockNoted = true }
        hits.push({ rule, file: f.filename, line: s.line, text: s.raw, message: MESSAGE[rule] })
      }
    }
  }
  return { hits, read, unread }
}

/** The Mushi check item (status words: OK, Needs you, Not checked). Notes never hold. */
export function migrationSafetyItem(files: ReadonlyArray<{ filename: string; patch: string | null; status?: string }>): {
  status: 'pass' | 'fail' | 'not_checked' | 'not_needed'
  label: string
  detail: string
  hits?: MigrationHit[]
  /** Notes (never a hold): kept out of `hits`, which GitHub and the console list as problems. */
  evidence?: { notes: MigrationHit[] }
} {
  const scan = migrationSafetyHits(files)
  if (scan.read.length === 0 && scan.unread.length === 0) {
    return { status: 'not_needed', label: 'Migrations: none changed', detail: 'No migration file changed.' }
  }
  const holds = scan.hits.filter((h) => HOLD_RULES.has(h.rule))
  const notes = scan.hits.filter((h) => !HOLD_RULES.has(h.rule))
  const noteWords = notes.length > 0 ? ` ${notes.length === 1 ? 'One note' : `${notes.length} notes`}, not a hold: ${notes[0]!.message} (${notes[0]!.file}:${notes[0]!.line})` : ''
  if (holds.length > 0) {
    const first = holds[0]!
    const rules = [...new Set(holds.map((h) => h.rule))]
    return {
      status: 'fail',
      label: `Migrations: ${holds.length} risky ${holds.length === 1 ? 'statement' : 'statements'}`,
      detail: `${first.message} (${first.file}:${first.line})${holds.length > 1 ? ` And ${holds.length - 1} more (${rules.join(', ')}).` : ''} If it is safe, add "-- mushi:allow ${first.rule} <why>" above it.`,
      hits: holds.slice(0, 40),
      ...(notes.length > 0 ? { evidence: { notes: notes.slice(0, 40) } } : {}),
    }
  }
  if (scan.unread.length > 0) {
    return {
      status: 'not_checked',
      label: `Migrations: ${scan.unread.length} of ${scan.read.length + scan.unread.length} ${scan.read.length + scan.unread.length === 1 ? 'file' : 'files'} not checked`,
      detail: `GitHub sent no diff for ${scan.unread.length} migration ${scan.unread.length === 1 ? 'file' : 'files'} (${scan.unread.slice(0, 3).join(', ')}), so ${scan.unread.length === 1 ? 'it was' : 'they were'} not checked.${noteWords}`,
      ...(notes.length > 0 ? { evidence: { notes: notes.slice(0, 40) } } : {}),
    }
  }
  return {
    status: 'pass',
    label: notes.length > 0 ? `Migrations: nothing risky, ${notes.length} ${notes.length === 1 ? 'note' : 'notes'}` : 'Migrations: nothing risky',
    detail: `No migration drops a policy, a column or a table, turns row level security off, takes a permission away, adds a NOT NULL column with no default or changes a column type.${noteWords}`,
    ...(notes.length > 0 ? { evidence: { notes: notes.slice(0, 40) } } : {}),
  }
}
