/**
 * FILE: packages/server/supabase/functions/_shared/sql-reader.ts
 * PURPOSE: The SQL statements a pull request's file runs, for the Policies and Migrations items of the
 *          Mushi check (rls-blast-radius.ts, migration-safety.ts). One reader, so both see the same.
 *
 *          - A DO block runs at once: the statements inside it count like any other, also after IF,
 *            in a loop and in EXECUTE. A function's body does not run when the file does: it is a
 *            placeholder (`$body$`), unless the same file calls the function. Then its body is read at
 *            the call, like a DO block. A trigger's function counts as called when the file writes to
 *            the trigger's table further down, an event trigger's when it changes an object.
 *          - EXECUTE of a text it can put together (a string, format(), `||`, a variable with one
 *            constant value, a loop over a list written in the block) is read as that text. A part it
 *            cannot know reads as UNKNOWN_NAME. Nothing is guessed.
 *          - `whole: false` when the diff is missing or shorter than GitHub's own line count, or when
 *            the text ends inside a string, a comment or a block. The caller then says "not all read".
 *
 *          Pure and import-free. The work per file is bounded (MAX_WORK, MAX_DEPTH): a text past it is
 *          "not all read" too.
 */

/** Stands in a statement for a name or a piece of SQL that is only known when it runs. */
export const UNKNOWN_NAME = 'built_at_run_time'

export interface SqlStatement {
  /** Lower case, one space between words, no comments; strings are '' and a function's body is $body$. */
  sql: string
  /** As written (or as built), one line, at most 160 characters; a part built at run time shows as "…". */
  raw: string
  /** 1-based line in the head file. */
  line: number
  /** The pull request changes at least one of its lines. */
  added: boolean
  /** `-- mushi:allow <rule> <reason>` in the statement or just above it (above a DO block: for all of it). */
  waivers: Array<{ rule: string; reason: string; line: number }>
  /** Run by EXECUTE. */
  ran: boolean
  /** What it runs is not in the file, so nothing is known about it (LOOK_AT says why). */
  opaque: Opaque | null
  /** Makes a function again from its live text, with changes the file writes out. */
  remade: boolean
  /** Inside IF NOT EXISTS (… pg_policies … 'its own name' …): created only if no policy of that name exists. */
  onlyIfMissing: boolean
  /** The conditions it runs under (an IF branch, a loop that may run no time, an exception handler …), as ids. Empty: always. */
  branches: number[]
}

/** 'text': EXECUTE of a text the block does not show. 'live': of a function's live text, changed. 'body': a call of a function with a body that cannot be read here. */
export type Opaque = 'text' | 'live' | 'body'

/** What to tell the person who looks at an opaque statement. */
export const LOOK_AT: Readonly<Record<Opaque | 'which', string>> = {
  text: "It runs SQL that it builds itself, so Mushi Mushi can't tell what that SQL does.",
  live: "It changes a function from its live text, and the new text isn't in this file. Compare the function before and after.",
  which: 'It changes functions from their live text, and which ones is only known when it runs. Compare those functions before and after.',
  body: "It calls a function that this file makes, and Mushi Mushi can't read what that function does. Read the function's body.",
}

/** Has `made` run whenever `s` runs? Every condition `made` stands under, `s` stands under too. */
export function alwaysRunsWith(made: SqlStatement, s: SqlStatement): boolean {
  return made.branches.every((b) => s.branches.includes(b))
}

export interface SqlRead {
  statements: SqlStatement[]
  whole: boolean
}

export interface SqlFile {
  filename: string
  patch: string | null
  status?: string
  /** Lines added plus removed, as GitHub counts them. */
  changes?: number | null
  /** The whole file at the pull request's head, when it was read. */
  head?: string | null
}

/** The new side of a unified diff, hunk by hunk, and which of its lines changed. */
function newSide(patch: string): { hunks: Array<{ first: number; lines: string[] }>; added: Set<number>; cutBefore: Set<number>; marked: number } {
  const hunks: Array<{ first: number; lines: string[] }> = []
  const added = new Set<number>()
  const cutBefore = new Set<number>()
  let cur: { first: number; lines: string[] } | null = null
  let marked = 0
  for (const raw of patch.split('\n')) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (h) {
      cur = { first: Number(h[1]), lines: [] }
      hunks.push(cur)
      continue
    }
    if (!cur || raw.startsWith('\\')) continue
    const n = cur.first + cur.lines.length
    if (raw.startsWith('-')) { cutBefore.add(n); marked++; continue }
    if (raw.startsWith('+')) { added.add(n); marked++ }
    cur.lines.push(/^[+ ]/.test(raw) ? raw.slice(1) : raw)
  }
  return { hunks, added, cutBefore, marked }
}

/** GitHub sent a diff, and it has every line GitHub counted. A file that only moved has no lines to send. */
export function diffIsWhole(f: { patch: string | null; status?: string; changes?: number | null }): boolean {
  if (f.status === 'removed' || (f.status === 'renamed' && f.changes === 0)) return true
  if (f.patch === null) return false
  return typeof f.changes !== 'number' || newSide(f.patch).marked >= f.changes
}

// ── Words, strings and comments ──────────────────────────────────────────────

interface Token {
  /** word or number, "quoted name", 'string', $tag$ body $tag$, punctuation, waiver comment */
  kind: 'word' | 'name' | 'string' | 'dollar' | 'punct' | 'waiver'
  /** As written. */
  text: string
  /** The value of a string or a dollar body; a word in lower case. */
  value: string
  line: number
  endLine: number
  /** Whitespace or a comment before it. */
  gap: boolean
}

const WAIVER = /^--\s*mushi:allow\s+([a-z-]+)\s*(.*)$/i
const WORD = /[A-Za-z0-9_\u0080-\uffff][\w$\u0080-\uffff]*/y
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/y
const PAIRS = new Set(['||', ':=', '::', '<<', '>>'])

function countLines(text: string, from: number, to: number): number {
  // The part alone: a search for the next line break could run to the end of a one-line file, for every word.
  return text.slice(from, to).split('\n').length - 1
}

/** The end (just after the closing quote) of a quoted run opened at `i`, or -1 when it never closes. */
function closingQuote(text: string, i: number, quote: string, backslash: boolean): number {
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j]
    if (backslash && c === '\\') { j++; continue }
    if (c !== quote) continue
    if (text[j + 1] === quote) { j++; continue }
    return j + 1
  }
  return -1
}

/** The tokens of a text. `open`: it ends inside a string, a comment or a dollar body. */
function tokensOf(text: string, firstLine: number): { tokens: Token[]; open: boolean } {
  const tokens: Token[] = []
  let open = false
  let line = firstLine
  let gap = true
  let i = 0
  /** The first word of the statement, and whether it reads its data from the lines below (COPY … FROM stdin). */
  let copy: 'start' | 'copy' | 'stdin' | 'other' = 'start'
  const push = (kind: Token['kind'], end: number, value: string) => {
    const endLine = line + countLines(text, i, end)
    tokens.push({ kind, text: text.slice(i, end), value, line, endLine, gap })
    line = endLine
    gap = false
    i = end
  }
  while (i < text.length) {
    const ch = text[i]!
    if (ch === '\n') { line++; gap = true; i++; continue }
    if (/\s/.test(ch)) { gap = true; i++; continue }
    if (ch === '-' && text[i + 1] === '-') {
      const nl = text.indexOf('\n', i)
      const end = nl < 0 ? text.length : nl
      const w = WAIVER.exec(text.slice(i, Math.min(end, i + 500)))
      if (w) push('waiver', end, `${w[1]!.toLowerCase()} ${w[2]!.trim()}`)
      gap = true
      i = end
      continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      // Block comments nest in Postgres.
      let depth = 1
      let j = i + 2
      while (j < text.length && depth > 0) {
        if (text[j] === '*' && text[j + 1] === '/') { depth--; j += 2 } else if (text[j] === '/' && text[j + 1] === '*') { depth++; j += 2 } else j++
      }
      if (depth > 0) open = true
      line += countLines(text, i, j)
      gap = true
      i = j
      continue
    }
    if (ch === "'" || ((ch === 'e' || ch === 'E') && text[i + 1] === "'")) {
      const escapes = ch !== "'"
      const from = escapes ? i + 1 : i
      const end = closingQuote(text, from, "'", escapes)
      if (end < 0) open = true
      const inner = text.slice(from + 1, end < 0 ? text.length : end - 1).replaceAll("''", "'")
      push('string', end < 0 ? text.length : end, escapes ? inner.replace(/\\([\s\S])/g, (_, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c)) : inner)
      continue
    }
    if (ch === '"') {
      const end = closingQuote(text, i, '"', false)
      if (end < 0) open = true
      push('name', end < 0 ? text.length : end, '')
      continue
    }
    if (ch === '$') {
      DOLLAR_TAG.lastIndex = i
      const tag = DOLLAR_TAG.exec(text)?.[0]
      if (tag) {
        const close = text.indexOf(tag, i + tag.length)
        if (close < 0) open = true
        push('dollar', close < 0 ? text.length : close + tag.length, text.slice(i + tag.length, close < 0 ? text.length : close))
        continue
      }
    }
    WORD.lastIndex = i
    const word = WORD.exec(text)?.[0]
    if (word) {
      const value = word.toLowerCase()
      if (copy === 'start') copy = value === 'copy' ? 'copy' : 'other'
      else if (copy === 'copy' && value === 'stdin') copy = 'stdin'
      push('word', i + word.length, value)
      continue
    }
    if (ch === ';') {
      const data = copy === 'stdin'
      copy = 'start'
      push('punct', i + 1, ';')
      if (data) {
        const end = text.indexOf('\n\\.', i)
        if (end < 0) open = true
        const to = end < 0 ? text.length : end + 3
        line += countLines(text, i, to)
        i = to
      }
      continue
    }
    const pair = text.slice(i, i + 2)
    push('punct', i + (PAIRS.has(pair) ? 2 : 1), PAIRS.has(pair) ? pair : ch)
  }
  return { tokens, open }
}

const is = (t: Token | undefined, ...words: string[]) => t !== undefined && t.kind === 'word' && words.includes(t.value)
const isP = (t: Token | undefined, mark: string) => t !== undefined && t.kind === 'punct' && t.value === mark

/** One statement's text for the rules: see SqlStatement.sql. */
function sqlOf(tokens: readonly Token[]): string {
  let out = ''
  let dot = true
  for (const t of tokens) {
    if (t.kind === 'waiver') continue
    const text = t.kind === 'string' ? "''" : t.kind === 'dollar' ? '$body$' : t.text.toLowerCase()
    const point = isP(t, '.')
    out += (t.gap && !dot && !point ? ' ' : '') + text
    dot = point
  }
  return out.replace(/\s+/g, ' ').trim()
}

function rawOf(tokens: readonly Token[]): string {
  let out = ''
  for (const t of tokens) {
    if (t.kind === 'waiver') continue
    out += (t.gap && out ? ' ' : '') + t.text.slice(0, 2000)
    if (out.length > 400) break
  }
  return out.replace(/\s+/g, ' ').replaceAll(UNKNOWN_NAME, '…').trim().slice(0, 160)
}

// ── Reading one text ─────────────────────────────────────────────────────────

/** Statements put together at run time and read once each; past this a loop counts as unknown. */
const MAX_LOOP_VALUES = 300
const MAX_STATEMENTS = 20_000
const MAX_BUILT_CHARS = 200_000
/** Words looked at while following blocks, and how deep loops, brackets and variables may nest. */
const MAX_WORK = 2_000_000
const MAX_DEPTH = 40
/** Variables followed from one text to the next. */
const MAX_FOLLOWED = 1000

/** A function the file makes, with the body a call runs. */
interface Made {
  schema: string | null
  /** Its arguments as written: another list is another function of that name. */
  args: string
  params: Param[]
  /** Null: not PL/pgSQL or SQL, or a text only the run knows. */
  body: { tokens: readonly Token[]; plpgsql: boolean; text: string; line: number } | null
  ran?: { line: number; added: boolean }
  added: boolean
  waivers: SqlStatement['waivers']
}

interface Param { name: string; out: boolean; value: readonly Token[] | null }
/** What each argument holds in one call; null: not written in the file. */
type Values = ReadonlyMap<string, readonly Token[] | null>

interface Source { ran?: { line: number; added: boolean }; waivers?: SqlStatement['waivers'] }

/** Statements that name a function and do not run it. A new table runs none of its defaults or checks. */
const RUNS_NOTHING = /^(?:create (?:or replace )?(?:(?:temp|temporary|recursive|constraint|event) )*(?:function|procedure|view|policy|trigger|aggregate|operator|cast|rule|type|domain)\b|alter (?!table\b)|drop\b|grant\b|revoke\b|comment\b|security label\b)/
const NEW_TABLE = /^create (?:(?:global|local|temp|temporary|unlogged) )*table\b/
const FILLED_TABLE = / as (?:\( ?)*(?:select|with|values|table|execute)\b/

const nameOf = (t: Token) => (t.kind === 'name' ? t.text.slice(1, -1).replaceAll('""', '"') : t.value)
const isName = (t: Token | undefined): t is Token => t !== undefined && (t.kind === 'word' || t.kind === 'name')
/** The name at `at`, maybe with its schema, and the index after it. */
function namedAt(code: readonly Token[], at: number): { schema: string | null; name: string; next: number } | null {
  if (!isName(code[at])) return null
  if (isP(code[at + 1], '.') && isName(code[at + 2])) return { schema: nameOf(code[at]), name: nameOf(code[at + 2]!), next: at + 3 }
  return { schema: null, name: nameOf(code[at]), next: at + 1 }
}
const sameSchema = (a: string | null, b: string | null) => a === null || b === null || a === b

interface Frame { kind: 'if' | 'case' | 'block'; missing: readonly Token[] | null; branch: number | null; start: number }

class Reader {
  readonly statements: SqlStatement[] = []
  whole = true

  private work = MAX_WORK
  private lastBranch = 0
  /** The conditions around the text being read now. */
  branches: readonly number[] = []
  /** The functions the file made so far, by name, and the triggers that run one, by table ('' for an event trigger). */
  private readonly made = new Map<string, Made[]>()
  private readonly triggers = new Map<string, Array<{ on: string | null; schema: string | null; name: string }>>()
  /** The bodies being read now: a function that calls itself is read once. */
  private readonly running = new Set<Made>()
  /** The text of an expression in the block being read now. */
  textOf: ((expr: readonly Token[]) => string) | null = null
  /** The call or the function being read is part of the change, so all of its body counts. */
  private counts = false

  branch(): number {
    return ++this.lastBranch
  }

  constructor(private readonly added: ReadonlySet<number>, private readonly cutBefore: ReadonlySet<number>, private readonly partial: boolean) {}

  /** False once the file took more work than one read gets; it is then not read whole. */
  spend(words: number): boolean {
    this.work -= words
    if (this.work < 0) this.whole = false
    return this.work >= 0
  }

  private touched(from: number, to: number): boolean {
    if (this.counts) return true
    for (let n = from; n <= to; n++) if (this.added.has(n) || (n > from && this.cutBefore.has(n))) return true
    return false
  }

  private emit(tokens: readonly Token[], as: Source & { missing?: readonly Token[] | null; opaque?: Opaque; remadeBy?: readonly Token[] }): void {
    const code = tokens.filter((t) => t.kind !== 'waiver')
    if (code.length === 0) return
    if (this.statements.length >= MAX_STATEMENTS) { this.whole = false; return }
    const sql = as.opaque ? '' : sqlOf(code)
    const own = tokens.filter((t) => t.kind === 'waiver').map(waiverOf)
    const line = as.ran?.line ?? code[0]!.line
    if (!as.opaque) this.follow(code, sql, { ran: as.ran, waivers: [...(as.waivers ?? []), ...own] })
    this.statements.push({
      sql,
      raw: rawOf(as.remadeBy ?? code),
      line,
      added: this.counts || (as.ran?.added ?? this.touched(line, code[code.length - 1]!.endLine)),
      waivers: [...(as.waivers ?? []), ...own],
      ran: as.ran !== undefined,
      opaque: as.opaque ?? null,
      remade: as.remadeBy !== undefined,
      onlyIfMissing: createdOnlyIfMissing(code, as.missing ?? null),
      branches: [...this.branches],
    })
  }

  /** Plain SQL: statements split at ";", a DO block opened up. */
  plain(text: string, firstLine: number, ran?: { line: number; added: boolean }, waivers: SqlStatement['waivers'] = [], missing: readonly Token[] | null = null): void {
    const { tokens, open } = tokensOf(text, firstLine)
    let from = 0
    for (let i = 0; i <= tokens.length; i++) {
      if (i < tokens.length && !isP(tokens[i], ';')) continue
      const stmt = tokens.slice(from, Math.min(i + 1, tokens.length))
      from = i + 1
      const code = stmt.filter((t) => t.kind !== 'waiver' && !isP(t, ';'))
      const last = i >= tokens.length && open
      // A string or comment that never closes hides the rest, also when nothing stands before it.
      if (last && code.length === 0) this.whole = false
      if (code.length === 0) continue
      if (is(code[0], 'do') && code.slice(1).some((t) => t.kind === 'dollar' || t.kind === 'string')) {
        if (last) this.whole = false
        this.doBlock(code, [...waivers, ...stmt.filter((t) => t.kind === 'waiver').map(waiverOf)], ran)
        continue
      }
      // Part of a file only (no whole text was read): it can start inside a block or a function.
      if (this.partial && is(code[0], 'if', 'elsif', 'elseif', 'else', 'for', 'foreach', 'while', 'loop', 'declare', 'execute', 'exception', 'when') && code.length > 1) {
        this.whole = false
        new Block(this, stmt, waivers, ran, () => true).run()
        continue
      }
      // A function whose body goes on outside the diff changes nothing here; any other open end does.
      if (last && !(this.partial && /^create (?:or replace )?(?:function|procedure)\b/.test(sqlOf(code)))) this.whole = false
      this.emit(stmt.filter((t) => !isP(t, ';')), { ran, waivers, missing })
    }
  }

  private doBlock(code: readonly Token[], waivers: SqlStatement['waivers'], ran?: { line: number; added: boolean }): void {
    const at = code.findIndex((t) => t.kind === 'dollar' || t.kind === 'string')
    const body = code[at]!
    const lang = code.findIndex((t) => is(t, 'language'))
    const language = lang >= 0 ? code[lang + 1]?.text.toLowerCase().replace(/["']/g, '') : 'plpgsql'
    if (language !== 'plpgsql') { this.whole = false; return }
    const inner = tokensOf(body.value, body.line)
    if (inner.open) this.whole = false
    const last = code[code.length - 1]!
    let touched: boolean | null = null
    new Block(this, inner.tokens, waivers, ran, () => (touched ??= this.touched(code[0]!.line, last.endLine))).run()
  }

  /** Notes the functions and triggers a statement makes, and reads the bodies it runs. */
  private follow(code: readonly Token[], sql: string, from: Source): void {
    if (/^create (?:or replace )?(?:function|procedure)\b/.test(sql)) return this.makes(code, from)
    if (/^create (?:or replace )?(?:constraint |event )?trigger\b/.test(sql)) {
      const at = findWord(code, 0, 'on')
      const table = at > 0 ? namedAt(code, at + 1) : null
      const run = code.findIndex((t, i) => i > at && is(t, 'execute') && is(code[i + 1], 'function', 'procedure'))
      const fn = run > 0 ? namedAt(code, run + 2) : null
      if (!table || !fn) return
      const key = is(code[1], 'event') ? '' : table.name
      this.triggers.set(key, [...(this.triggers.get(key) ?? []), { on: table.schema, schema: fn.schema, name: fn.name }])
      return
    }
    if (this.made.size === 0) return
    if (/^(?:create|alter|drop|grant|revoke)\b/.test(sql)) this.fire('', null, code, from)
    if (this.triggers.size > 0) for (const t of writtenTables(code)) this.fire(t.name, t.schema, code, from)
    if (RUNS_NOTHING.test(sql) || (NEW_TABLE.test(sql) && !FILLED_TABLE.test(sql)) || /^alter table \S+ alter (?:column )?\S+ set default\b/.test(sql)) return
    this.calls(code, from)
  }

  private fire(table: string, schema: string | null, code: readonly Token[], from: Source): void {
    for (const t of this.triggers.get(table) ?? []) {
      if (!sameSchema(t.on, schema)) continue
      for (const f of this.made.get(t.name) ?? []) if (sameSchema(f.schema, t.schema)) this.call(f, code, from)
    }
  }

  private makes(code: readonly Token[], from: Source): void {
    const at = code.findIndex((t) => is(t, 'function', 'procedure'))
    const fn = namedAt(code, at + 1)
    if (!fn || !isP(code[fn.next], '(')) return
    const close = matching(code, fn.next)
    const as = findWord(code, close + 1, 'as')
    const lang = findWord(code, close + 1, 'language')
    const language = lang > 0 && code[lang + 1] ? (code[lang + 1]!.kind === 'string' ? code[lang + 1]!.value : nameOf(code[lang + 1]!)).toLowerCase() : ''
    const first = as > 0 ? code[as + 1] : undefined
    let body: Made['body'] = null
    if (first?.kind === 'string' && first.value === '') body = { tokens: [], plpgsql: false, text: '', line: first.line }
    else if (first && (first.kind === 'dollar' || first.kind === 'string') && (language === 'plpgsql' || language === 'sql') && !first.value.trimStart().startsWith(UNKNOWN_NAME)) {
      let text = first.value
      for (let i = as + 2; code[i]?.kind === 'string'; i++) text += code[i]!.value
      const inner = tokensOf(text, first.line)
      if (!inner.open) body = { tokens: inner.tokens, plpgsql: language === 'plpgsql', text, line: first.line }
    } else if (as < 0 && (language === 'sql' || language === '')) {
      // RETURN … or BEGIN ATOMIC …: it holds no statement a rule reads, and may call a function that does.
      body = { tokens: code.slice(close + 1), plpgsql: false, text: '', line: code[0]!.line }
    }
    const made: Made = { schema: fn.schema, args: sqlOf(code.slice(fn.next, close + 1)), params: splitAt(code.slice(fn.next + 1, close), ',').map(paramOf), body, ran: from.ran, added: from.ran?.added ?? this.touched(code[0]!.line, code[code.length - 1]!.endLine), waivers: from.waivers ?? [] }
    // Made again for certain: the one before is gone. Under a condition either may be the live one.
    const before = this.made.get(fn.name) ?? []
    const gone = (m: Made) => this.branches.length === 0 && m.args === made.args && m.schema === made.schema && !this.running.has(m)
    this.made.set(fn.name, [...before.filter((m) => !gone(m)), made])
  }

  /** Does the text call a function this file makes? */
  callsMade(code: readonly Token[]): boolean {
    return this.made.size > 0 && code.some((t, i) => isName(t) && isP(code[i + 1], '(') && this.made.has(nameOf(t)))
  }

  /** Reads the body of every function of this file that the words call. */
  calls(code: readonly Token[], from: Source): void {
    if (this.made.size === 0 || !this.spend(code.length)) return
    for (let i = 0; i < code.length; i++) {
      const t = code[i]!
      if (!isName(t) || !isP(code[i + 1], '(')) continue
      const schema = isP(code[i - 1], '.') && isName(code[i - 2]) ? nameOf(code[i - 2]!) : null
      const args = splitAt(code.slice(i + 2, matching(code, i + 1)), ',').filter((a) => a.length > 0)
      for (const f of this.made.get(nameOf(t)) ?? []) if (sameSchema(f.schema, schema)) this.call(f, code, from, this.valuesOf(f, args))
    }
  }

  /** Each argument's value in a call, when the file writes it out. */
  private valuesOf(f: Made, args: ReadonlyArray<readonly Token[]>): Values {
    const params = f.params.filter((p) => !p.out)
    const values = new Map<string, readonly Token[] | null>(f.params.map((p) => [p.name, p.value]))
    for (const [i, arg] of args.entries()) {
      const named = isName(arg[0]) && (isP(arg[1], ':=') || (isP(arg[1], '=') && isP(arg[2], '>')))
      const name = named ? nameOf(arg[0]!) : params[i]?.name
      if (name !== undefined) values.set(name, this.valueOf(named ? arg.slice(isP(arg[1], ':=') ? 2 : 3) : arg))
    }
    return values
  }

  private valueOf(arg: readonly Token[]): readonly Token[] | null {
    if (arg.every((x, i) => x.kind !== 'name' && (x.kind !== 'word' || isP(arg[i - 1], '::') || /^\d/.test(x.value) || TEXT_CALLS.has(x.value)))) return arg
    const text = this.textOf?.(arg)
    return text === undefined || text.includes(UNKNOWN_NAME) ? null : [{ ...arg[0]!, kind: 'string', text: quoteText(text), value: text }]
  }

  private call(f: Made, code: readonly Token[], from: Source, values: Values = new Map()): void {
    if (this.running.has(f)) return
    if (this.running.size >= MAX_DEPTH) { this.whole = false; return }
    const before = this.counts
    this.counts = before || f.added || (from.ran?.added ?? this.touched(code[0]!.line, code[code.length - 1]!.endLine))
    this.running.add(f)
    const waivers = [...(from.waivers ?? []), ...f.waivers]
    if (!f.body) this.emit(code, { ran: from.ran, waivers, opaque: 'body' })
    else if (this.spend(f.body.tokens.length + 1)) {
      if (f.body.plpgsql) new Block(this, f.body.tokens, waivers, f.ran, () => this.counts, values).run()
      else if (f.body.text) this.plain(f.body.text, f.body.line, f.ran, waivers)
      else this.calls(f.body.tokens, { ran: f.ran, waivers })
    }
    this.running.delete(f)
    this.counts = before
  }

  /** @internal used by Block */
  add = (tokens: readonly Token[], as: Parameters<Reader['emit']>[1]) => this.emit(tokens, as)
}

function waiverOf(t: Token): SqlStatement['waivers'][number] {
  const cut = t.value.indexOf(' ')
  return { rule: t.value.slice(0, cut), reason: t.value.slice(cut + 1).trim(), line: t.line }
}

/** `create policy "x" …` inside `if not exists (select … from pg_policies … 'x' …)`. */
function createdOnlyIfMissing(code: readonly Token[], cond: readonly Token[] | null): boolean {
  if (!cond || !is(code[0], 'create') || !is(code[1], 'policy') || !code[2]) return false
  if (!is(cond[0], 'not') || !is(cond[1], 'exists') || !cond.some((t) => is(t, 'pg_policies', 'pg_policy'))) return false
  // One test and nothing beside it: "not exists (…) or true" says something else.
  if (matching(cond, 2) !== cond.length - 1) return false
  const name = code[2].kind === 'name' ? code[2].text.slice(1, -1).replaceAll('""', '"') : code[2].value
  return cond.some((t) => t.kind === 'string' && t.value === name)
}

/** One argument of a function: [IN | OUT …] name type [DEFAULT value]. */
function paramOf(words: readonly Token[]): Param {
  const at = is(words[0], 'in', 'out', 'inout', 'variadic') ? 1 : 0
  const eq = words.findIndex((t, i) => i > at && (is(t, 'default') || isP(t, '=') || isP(t, ':=')))
  const value = eq > 0 ? words.slice(eq + 1) : null
  return { name: words[at] ? nameOf(words[at]!) : '', out: is(words[0], 'out'), value: value && value.every((t) => t.kind === 'string' || t.kind === 'dollar') ? value : null }
}

/** The tables a statement writes rows to. */
function writtenTables(code: readonly Token[]): Array<{ schema: string | null; name: string }> {
  const out: Array<{ schema: string | null; name: string }> = []
  const add = (at: number) => {
    const t = namedAt(code, is(code[at], 'only') ? at + 1 : at)
    if (t) out.push(t)
    return t?.next ?? at
  }
  for (let i = 0; i < code.length; i++) {
    if (is(code[i], 'into') && is(code[i - 1], 'insert', 'merge')) add(i + 1)
    else if (is(code[i], 'from') && is(code[i - 1], 'delete')) add(i + 1)
    else if (is(code[i], 'update') && !is(code[i - 1], 'for', 'on', 'do', 'key', 'then')) add(i + 1)
  }
  if (is(code[0], 'copy')) add(1)
  if (is(code[0], 'truncate')) {
    let at = add(is(code[1], 'table') ? 2 : 1)
    while (isP(code[at], ',')) at = add(at + 1)
  }
  return out
}

/** The index of the bracket that closes the one at `at`, or the last index. */
function matching(tokens: readonly Token[], at: number): number {
  let depth = 0
  for (let i = at; i < tokens.length; i++) {
    if (isP(tokens[i], '(') || isP(tokens[i], '[')) depth++
    else if (isP(tokens[i], ')') || isP(tokens[i], ']')) { if (--depth <= 0) return i }
  }
  return tokens.length - 1
}

/** The first of `words` at bracket depth 0 and outside a CASE expression, from `at`; -1 when there is none before ";". */
function findWord(tokens: readonly Token[], at: number, ...words: string[]): number {
  let cases = 0
  for (let i = at; i < tokens.length; i++) {
    const t = tokens[i]
    if (isP(t, '(') || isP(t, '[')) { i = matching(tokens, i); continue }
    if (isP(t, ';')) return -1
    if (cases === 0 && is(t, ...words)) return i
    if (is(t, 'case')) cases++
    else if (cases > 0 && is(t, 'end')) cases--
  }
  return -1
}

function splitAt(tokens: readonly Token[], mark: string): Token[][] {
  const out: Token[][] = [[]]
  for (let i = 0; i < tokens.length; i++) {
    if (isP(tokens[i], mark)) { out.push([]); continue }
    const end = isP(tokens[i], '(') || isP(tokens[i], '[') ? matching(tokens, i) : i
    out[out.length - 1]!.push(...tokens.slice(i, end + 1))
    i = end
  }
  return out
}

const quoteName = (v: string) => (v.includes(UNKNOWN_NAME) ? v : /^[a-z_][a-z0-9_$]*$/.test(v) ? v : `"${v.replaceAll('"', '""')}"`)
const quoteText = (v: string) => `'${v.replaceAll("'", "''")}'`
/** What a text that is run may start with, when it says who may do what or takes something away. */
const STATEMENT_START = /^\s*(?:create|alter|drop|grant|revoke)\b/i

const PUT_IN_DEFINER = /security\s+definer/i
/** Words that make a text put into a function worth reading before the file runs that function. */
const PUT_IN_RISK = /\b(?:drop|revoke|alter|grant|create|execute|disable)\b/i

/** Words of an expression that bring in no text of their own. */
const TEXT_CALLS = new Set(['replace', 'regexp_replace', 'format', 'concat', 'concat_ws', 'quote_ident', 'quote_literal', 'chr', 'repeat', 'coalesce', 'upper', 'lower', 'array', 'null', 'true', 'false'])

/** The statements of one PL/pgSQL block (a DO body). */
class Block {
  /** Every value a variable is given anywhere in the block; null: one the block does not show. */
  private readonly given = new Map<string, Array<readonly Token[] | null>>()
  private readonly loops = new Map<string, string | null>()
  /** What a loop variable takes its values from, for each loop that names it. */
  private readonly sources = new Map<string, Array<readonly Token[]>>()
  private readonly resolving = new Set<string>()
  private shown: string[] | null = null
  private depth = 0
  /** What each variable resolves to in the loops open now. */
  private readonly texted = new Map<string, string>()
  private readonly functioned = new Map<string, Set<string> | null>()
  private readonly put = new Map<RegExp, boolean>()
  /** Set after a RETURN, EXIT or CONTINUE: what follows may not run. */
  private after: number | null = null

  constructor(
    private readonly reader: Reader,
    private readonly tokens: readonly Token[],
    private readonly waivers: SqlStatement['waivers'],
    private readonly outer: { line: number; added: boolean } | undefined,
    private readonly touched: () => boolean,
    private readonly args: Values = new Map(),
  ) {}

  run(): void {
    const around = this.reader.branches
    const outside = this.reader.textOf
    this.reader.textOf = (expr) => this.text(expr)
    for (const [name, value] of this.args) this.give(name, value)
    this.assignments()
    this.walk(0, this.tokens.length, null)
    this.reader.branches = around
    this.reader.textOf = outside
  }

  private give(name: string, expr: readonly Token[] | null): void {
    const g = this.given.get(name)
    if (g) g.push(expr)
    else this.given.set(name, [expr])
  }

  private assignments(): void {
    const t = this.tokens
    for (let i = 0; i < t.length; i++) {
      // name := value, name [constant] type := value, name type default value, and "name = value" as a statement.
      const starts = i === 0 || isP(t[i - 1], ';') || is(t[i - 1], 'declare', 'begin', 'then', 'else', 'loop')
      if (starts && t[i]!.kind === 'word' && !is(t[i], 'if', 'for', 'foreach', 'while', 'loop', 'begin', 'execute', 'select', 'perform', 'raise', 'case', 'when', 'elsif', 'elseif', 'end', 'update', 'insert', 'delete', 'with', 'create', 'alter', 'drop', 'grant', 'revoke', 'set', 'return')) {
        let end = i
        while (end < t.length && !isP(t[end], ';')) end++
        if (!this.reader.spend(end - i)) return
        let eq = i + 1
        while (eq < end && !isP(t[eq], ':=') && !isP(t[eq], '=') && !is(t[eq], 'default')) eq++
        if (eq < end) this.give(t[i]!.value, isP(t[i + 1], '[') || isP(t[i + 1], '.') ? null : t.slice(eq + 1, end))
      }
      if (is(t[i], 'for', 'foreach') && t[i + 1]?.kind === 'word' && is(t[i + 2], 'in', 'slice')) {
        const from = is(t[i + 2], 'slice') ? i + 5 : i + 3
        const loop = findWord(t, from, 'loop')
        if (loop > 0) {
          if (!this.reader.spend(loop - i)) return
          this.sources.set(t[i + 1]!.value, [...(this.sources.get(t[i + 1]!.value) ?? []), t.slice(from, loop)])
        }
      }
      // SELECT … INTO a, b / EXECUTE … INTO a: only known when it runs, but a function's own text stays one (functionsIn).
      if (is(t[i], 'into') && !is(t[i - 1], 'insert', 'merge')) {
        let k = is(t[i + 1], 'strict') ? i + 2 : i + 1
        let from = i
        while (from > 0 && !isP(t[from - 1], ';') && !is(t[from], 'select')) from--
        if (!this.reader.spend(i - from)) return
        const picked = t.slice(from + 1, i)
        if (t[k]?.kind === 'word' && !isP(t[k + 1], ',') && is(t[from], 'select') && picked.some((x) => is(x, 'pg_get_functiondef'))) {
          this.give(t[k]!.value, picked)
          continue
        }
        while (t[k]?.kind === 'word') {
          this.give(t[k]!.value, null)
          if (!isP(t[k + 1], ',')) break
          k += 2
        }
      }
    }
  }

  /** The text an expression makes, with UNKNOWN_NAME for what only the run knows. */
  private text(expr: readonly Token[]): string {
    if (this.depth >= MAX_DEPTH || !this.reader.spend(expr.length)) return UNKNOWN_NAME
    this.depth++
    const v = splitAt(expr.filter((t) => t.kind !== 'waiver'), '||').map((term) => this.term(term)).join('')
    this.depth--
    return v.length > MAX_BUILT_CHARS ? UNKNOWN_NAME : v
  }

  private term(raw: Token[]): string {
    const cast = raw.findIndex((t, i) => isP(t, '::') && !raw.slice(0, i).some((x) => isP(x, '(')))
    const t = (cast > 0 ? raw.slice(0, cast) : raw).slice(is(raw[0], 'pg_catalog') && isP(raw[1], '.') ? 2 : 0)
    const first = t[0]
    if (!first) return UNKNOWN_NAME
    // 'a' 'b' on two lines is one string.
    if (t.every((x) => x.kind === 'string' || x.kind === 'dollar')) return t.map((x) => x.value).join('')
    if (isP(first, '(') && matching(t, 0) === t.length - 1) return this.text(t.slice(1, -1))
    if (t.length === 1 && first.kind === 'word') return this.variable(first.value)
    if (first.kind === 'word' && isP(t[1], '(')) {
      const close = matching(t, 1)
      if (close !== t.length - 1 && !isP(t[close + 1], '::')) return UNKNOWN_NAME
      const args = splitAt(t.slice(2, close), ',')
      if (first.value === 'format') return this.format(args)
      if (first.value === 'quote_ident' && args.length === 1) return quoteName(this.text(args[0]!))
      if (first.value === 'quote_literal' && args.length === 1) return quoteText(this.text(args[0]!))
      // The object of that name, or null when there is none (and then nothing runs).
      if (/^to_reg(?:class|proc|procedure)$/.test(first.value) && args.length === 1) return this.text(args[0]!)
      if (first.value === 'concat') return args.map((a) => this.text(a)).join('')
    }
    return UNKNOWN_NAME
  }

  private format(args: Token[][]): string {
    const values = args.map((a) => (is(a[0], 'variadic') ? UNKNOWN_NAME : this.text(a)))
    const list = args.some((a) => is(a[0], 'variadic'))
    let next = 1
    return (values[0] ?? UNKNOWN_NAME).replace(/%(?:%|(\d+)\$)?-?(?:\d+|\*)?([sIL])?/g, (whole: string, position: string | undefined, kind: string | undefined) => {
      if (whole === '%%') return '%'
      if (!kind) return whole
      if (position) next = Number(position)
      const v = list ? UNKNOWN_NAME : (values[next] ?? UNKNOWN_NAME)
      next++
      return kind === 'I' ? quoteName(v) : kind === 'L' ? quoteText(v) : v
    })
  }

  private variable(name: string): string {
    const values = this.given.get(name)
    if (this.loops.has(name)) return values ? UNKNOWN_NAME : (this.loops.get(name) ?? UNKNOWN_NAME)
    // One value in the whole block: that is what it holds. Two or more, or one that builds on itself: not known.
    if (values?.length !== 1 || !values[0] || this.resolving.has(name)) return UNKNOWN_NAME
    const before = this.texted.get(name)
    if (before !== undefined) return before
    this.resolving.add(name)
    const v = this.text(values[0])
    this.resolving.delete(name)
    this.texted.set(name, v)
    return v
  }

  /**
   * The functions whose live text (pg_get_functiondef) an expression starts from, also after replace():
   * running it creates those functions again. Null: it is something else.
   */
  private functionsIn(expr: readonly Token[], seen: Set<string> = new Set()): Set<string> | null {
    const t = expr.filter((x) => x.kind !== 'waiver')
    if (seen.size >= MAX_DEPTH || !this.reader.spend(t.length)) return null
    if (isP(t[0], '(') && isP(t[1], '(')) return null
    if (isP(t[0], '(') && matching(t, 0) === t.length - 1) return this.functionsIn(t.slice(1, -1), seen)
    if (t[0]?.kind !== 'word') return null
    if (t.length === 1) {
      const name = t[0].value
      if (seen.has(name)) return new Set()
      const values = this.given.get(name)
      if (!values || this.loops.has(name)) return null
      const before = this.functioned.get(name)
      if (before !== undefined) return before
      const whole = seen.size === 0
      seen.add(name)
      const out = new Set<string>()
      let only = true
      for (const v of values) {
        const f = v && this.functionsIn(v, seen)
        if (!f) { only = false; break }
        for (const n of f) out.add(n)
      }
      // Inside another variable's search the answer leaves that one out, so it is not kept.
      if (whole) this.functioned.set(name, only ? out : null)
      return only ? out : null
    }
    if (!isP(t[1], '(') || matching(t, 1) !== t.length - 1) return null
    const [first, , to] = splitAt(t.slice(2, -1), ',')
    if (is(t[0], 'pg_get_functiondef')) return new Set([this.text(first!)])
    // What is put in has to be written in the block: a text from a query could say anything.
    if (!is(t[0], 'replace', 'regexp_replace') || !to || !this.written(to)) return null
    return this.functionsIn(first!, seen)
  }

  /** Is every text this expression can hold written in the block, whichever of its values it has? */
  private written(expr: readonly Token[], seen: Set<string> = new Set()): boolean {
    if (seen.size > MAX_FOLLOWED || !this.reader.spend(expr.length)) return false
    return expr.every((x, i) => {
      if (x.kind === 'name') return false
      if (x.kind !== 'word' || isP(expr[i - 1], '::') || isP(expr[i - 1], '.')) return true
      if (/^\d/.test(x.value) || TEXT_CALLS.has(x.value)) return true
      if (seen.has(x.value)) return true
      seen.add(x.value)
      const given = this.given.get(x.value) ?? []
      const sources = this.sources.get(x.value) ?? []
      if (given.length + sources.length === 0) return false
      return given.every((v) => v !== null && this.written(v, seen)) && sources.every((s) => this.writtenRows(s, seen))
    })
  }

  /** The same for the rows of a loop: a list, or VALUES with no table beside them. */
  private writtenRows(source: readonly Token[], seen: Set<string>): boolean {
    if (is(source[0], 'array')) return this.written(source.slice(1), seen)
    return source.some((x) => is(x, 'values')) && !source.some((x, i) => is(x, 'from', 'join') && !isP(source[i + 1], '('))
      && !source.some((x, i) => x.kind === 'word' && isP(source[i + 1], '(') && !TEXT_CALLS.has(x.value) && !is(x, 'values', 'from', 'in', 'as') && !is(source[i - 1], 'as') && !isP(source[i - 1], ')'))
  }

  /** The strings of ARRAY['a', 'b'], '{a,b}'::text[] or a variable that only ever holds one; null when not written out. */
  private list(expr: readonly Token[]): string[] | null {
    const t = expr.filter((x) => x.kind !== 'waiver')
    if (is(t[0], 'array') && isP(t[1], '[')) {
      const close = matching(t, 1)
      if (close !== t.length - 1 && !isP(t[close + 1], '::')) return null
      const out = splitAt(t.slice(2, close), ',').map((a) => this.text(a))
      return out.some((v) => v.includes(UNKNOWN_NAME)) ? null : out
    }
    if (t[0]?.kind === 'string' && (t.length === 1 || isP(t[1], '::')) && /^\{[\w.,\s]*\}$/.test(t[0].value)) {
      return t[0].value.slice(1, -1).split(',').map((v) => v.trim()).filter(Boolean)
    }
    if (is(t[0], 'unnest') && isP(t[1], '(') && matching(t, 1) === t.length - 1) return this.list(t.slice(2, -1))
    if (t.length === 1 && t[0]!.kind === 'word' && !this.loops.has(t[0]!.value)) {
      const values = this.given.get(t[0]!.value)
      if (values?.length !== 1 || !values[0] || this.resolving.has(t[0]!.value)) return null
      this.resolving.add(t[0]!.value)
      const v = this.list(values[0])
      this.resolving.delete(t[0]!.value)
      return v
    }
    return null
  }

  /** The matching END LOOP of the LOOP at `at`: the index of its END. */
  private endOfLoop(at: number, to: number): number {
    let depth = 0
    for (let i = at; i < to; i++) {
      if (is(this.tokens[i], 'end') && is(this.tokens[i + 1], 'loop')) { if (--depth === 0) return i; i++ } else if (is(this.tokens[i], 'loop')) depth++
    }
    return to
  }

  private walk(from: number, to: number, missingAbove: readonly Token[] | null): void {
    const t = this.tokens
    const frames: Frame[] = []
    let pending: Token[] = []
    let i = from
    const top = () => frames[frames.length - 1]
    const around = this.reader.branches
    const open = (kind: Frame['kind'], missing: Frame['missing'], branch: number | null) => frames.push({ kind, missing, branch, start: this.reader.statements.length })
    const here = () => {
      const now = [...around]
      for (const f of frames) if (f.branch !== null) now.push(f.branch)
      if (this.after !== null && !now.includes(this.after)) now.push(this.after)
      return now
    }
    while (i < to) {
      if (!this.reader.spend(1)) return
      const at = t[i]!
      if (at.kind === 'waiver') { pending.push(at); i++; continue }
      if (isP(at, ';')) { pending = []; i++; continue }
      if (isP(at, '<<')) { while (i < to && !isP(t[i], '>>')) i++; i++; continue }
      if (is(at, 'declare')) {
        // Declarations end at BEGIN; their values were read above.
        const first = i
        while (i < to && !is(t[i], 'begin')) i++
        this.runs(t.slice(first, i), here())
        continue
      }
      if (is(at, 'begin')) { open('block', top()?.missing ?? missingAbove, null); i++; continue }
      if (is(at, 'exception')) {
        // An error undoes the block, so what it did may not last.
        const block = top()
        if (block) {
          const undone = this.reader.branch()
          for (const s of this.reader.statements.slice(block.start)) s.branches.push(undone)
          block.branch = this.reader.branch()
        }
        i++
        continue
      }
      if (is(at, 'else')) { if (top()) { top()!.missing = null; top()!.branch = this.reader.branch() } i++; continue }
      if (is(at, 'if', 'elsif', 'elseif', 'when')) {
        const then = findWord(t, i + 1, 'then')
        if (then < 0 || then >= to) { this.reader.whole = false; i++; continue }
        if (is(at, 'if')) open('if', t.slice(i + 1, then), this.reader.branch())
        else if (top()) {
          if (!is(at, 'when')) top()!.missing = t.slice(i + 1, then)
          top()!.branch = this.reader.branch()
        }
        this.runs(t.slice(i + 1, then), here())
        i = then + 1
        continue
      }
      if (is(at, 'case')) {
        const when = findWord(t, i + 1, 'when')
        if (when > 0) this.runs(t.slice(i + 1, when), here())
        open('case', null, this.reader.branch())
        i = when < 0 ? i + 1 : when
        continue
      }
      if (is(at, 'end')) {
        frames.pop()
        while (i < to && !isP(t[i], ';')) i++
        continue
      }
      if (is(at, 'for', 'foreach', 'while', 'loop')) {
        const loop = is(at, 'loop') ? i : findWord(t, i + 1, 'loop')
        if (loop < 0 || loop >= to) { this.reader.whole = false; i++; continue }
        const end = this.endOfLoop(loop, to)
        if (!this.reader.spend(end - loop)) return
        this.runs(t.slice(i, loop), here())
        this.reader.branches = here()
        this.loop(t.slice(i, loop), loop + 1, end, top()?.missing ?? missingAbove)
        i = end
        while (i < to && !isP(t[i], ';')) i++
        continue
      }
      let end = i
      while (end < to && !isP(t[end], ';')) end++
      if (!this.reader.spend(end - i)) return
      const stmt = t.slice(i, end)
      const missing = top() ? top()!.missing : missingAbove
      const waivers = [...this.waivers, ...pending.map(waiverOf)]
      this.reader.branches = here()
      if (is(at, 'return', 'exit', 'continue')) {
        this.runs(stmt, here())
        this.after = this.reader.branch()
      }
      else if (is(at, 'execute')) this.execute(stmt, waivers, missing)
      else this.reader.add(stmt, { ran: this.outer, waivers, missing })
      pending = []
      i = end
    }
    this.reader.branches = around
  }

  /** The functions a condition, a loop's query or a declared value calls. */
  private runs(words: readonly Token[], branches: number[]): void {
    this.reader.branches = branches
    this.reader.calls(words, { ran: this.outer, waivers: this.waivers })
  }

  private loop(head: readonly Token[], from: number, to: number, missing: readonly Token[] | null): void {
    if (this.depth >= MAX_DEPTH) { this.reader.whole = false; return }
    this.depth++
    const each = is(head[0], 'foreach')
    const at = head.findIndex((x) => is(x, 'in'))
    const names = at > 1 && is(head[0], 'for', 'foreach') ? head.slice(1, at).filter((x) => x.kind === 'word').map((x) => x.value) : []
    // FOREACH x IN ARRAY list, or FOR x IN SELECT unnest(list): the names are written in the block.
    const listed = head.slice(at + 2)
    const plain = names.length === 1 && is(head[at + 1], each ? 'array' : 'select') ? this.list(listed) : null
    const values: Array<string | null> = plain && plain.length > 0 && plain.length <= MAX_LOOP_VALUES && this.reader.statements.length < MAX_STATEMENTS / 2 ? [...new Set(plain)] : [null]
    const before = names.map((n) => [n, this.loops.has(n), this.loops.get(n)] as const)
    // A list written here runs for each of its names; any other loop may run no time at all.
    const around = this.reader.branches
    if (values[0] === null) this.reader.branches = [...around, this.reader.branch()]
    for (const v of values) {
      if (!this.reader.spend(to - from)) break
      for (const n of names) this.loops.set(n, v)
      this.forget()
      this.walk(from, to, missing)
    }
    for (const [n, had, v] of before) { if (had) this.loops.set(n, v ?? null); else this.loops.delete(n) }
    this.forget()
    this.reader.branches = around
    this.depth--
  }

  private forget(): void {
    this.texted.clear()
    this.functioned.clear()
  }

  private execute(stmt: readonly Token[], waivers: SqlStatement['waivers'], missing: readonly Token[] | null): void {
    let end = findWord(stmt, 1, 'into', 'using')
    if (end < 0) end = stmt.length
    const line = this.outer?.line ?? stmt[0]!.line
    const ran = { line, added: this.outer?.added ?? this.touched() }
    const own = [...waivers, ...stmt.filter((x) => x.kind === 'waiver').map(waiverOf)]
    this.reader.calls(stmt, { ran: this.outer, waivers: own })
    const text = this.text(stmt.slice(1, end))
    if (!text.trimStart().startsWith(UNKNOWN_NAME)) { this.reader.plain(text, line, ran, own, missing); return }
    const functions = this.functionsIn(stmt.slice(1, end))
    if (functions && functions.size > 0) {
      const definer = this.puts(PUT_IN_DEFINER) ? 'security definer ' : ''
      // A call runs its old body, like any function this file does not make, and what was put in.
      const body = this.puts(PUT_IN_RISK) ? UNKNOWN_NAME : ''
      for (const f of functions) this.reader.add(tokensOf(`create or replace function ${f.includes('(') ? f : `${f}()`} ${definer}as '${body}'`, line).tokens, { ran, waivers: own, missing, remadeBy: stmt })
      return
    }
    // A variable or a query's column: the texts the block writes for it stand in the block itself.
    const shown = this.texts()
    const hidden = this.hidden(stmt.slice(1, end))
    if (hidden || shown.length === 0) this.reader.add(stmt, { ran, waivers: own, opaque: hidden ?? 'text' })
    for (const s of shown) this.reader.plain(s, line, ran, own)
  }

  /** Is it in a text the block writes, or gets as an argument? A message of RAISE is not one. */
  private puts(what: RegExp): boolean {
    const before = this.put.get(what)
    if (before !== undefined) return before
    let said = false
    const texts = this.tokens.filter((x, i) => {
      if (is(x, 'raise')) said = true
      else if (isP(this.tokens[i - 1], ';')) said = false
      return !said
    })
    for (const v of this.args.values()) if (v) texts.push(...v)
    const found = texts.some((x) => (x.kind === 'string' || x.kind === 'dollar') && what.test(x.value))
    this.put.set(what, found)
    return found
  }

  /** Is the text made from a function's live text, or by a function of this file? Then what the block shows is not all of it. */
  private hidden(expr: readonly Token[], seen: Set<string> = new Set()): Opaque | null {
    if (seen.size > MAX_FOLLOWED || !this.reader.spend(expr.length)) return 'text'
    if (expr.some((x, i) => is(x, 'pg_get_functiondef') && isP(expr[i + 1], '('))) return 'live'
    if (this.reader.callsMade(expr)) return 'text'
    for (const [i, x] of expr.entries()) {
      if (x.kind !== 'word' || seen.has(x.value) || isP(expr[i - 1], '.')) continue
      seen.add(x.value)
      for (const v of this.given.get(x.value) ?? []) { const h = v && this.hidden(v, seen); if (h) return h }
      for (const v of this.sources.get(x.value) ?? []) {
        const from = findWord(v, 0, 'from')
        const h = this.hidden(from < 0 ? v : v.slice(0, from), seen)
        if (h) return h
      }
    }
    return null
  }

  /** Every text in the block that starts like a statement about objects or permissions. */
  private texts(): string[] {
    if (this.shown) return this.shown
    const out = new Set<string>()
    const t = this.tokens
    for (let i = 0; i < t.length; i++) {
      if (is(t[i], 'raise')) { while (i < t.length && !isP(t[i], ';')) i++; continue }
      const call = is(t[i], 'format') && isP(t[i + 1], '(')
      if (!call && t[i]!.kind !== 'string' && t[i]!.kind !== 'dollar') continue
      let end = i
      for (; end < t.length; end++) {
        const x = t[end]
        if (isP(x, '(')) { end = matching(t, end); continue }
        if (isP(x, ')') || isP(x, ',') || isP(x, ';') || is(x, 'as', 'from', 'into', 'using', 'where', 'loop', 'order', 'then', 'else', 'end')) break
      }
      const s = this.text(t.slice(i, end))
      if (STATEMENT_START.test(s)) out.add(s)
      i = Math.max(i, end - 1)
    }
    return (this.shown = [...out])
  }
}

const reads = new WeakMap<object, { patch: string | null; head: string | null; read: SqlRead }>()

/** The statements of one changed SQL file. The same file object is read once. */
export function readSql(f: SqlFile): SqlRead {
  const head = f.head ?? null
  const before = reads.get(f)
  if (before && before.patch === f.patch && before.head === head) return before.read
  const read = readNow(f, head)
  reads.set(f, { patch: f.patch, head, read })
  return read
}

function readNow(f: SqlFile, head: string | null): SqlRead {
  if (f.status === 'removed') return { statements: [], whole: true }
  if (f.patch === null) return { statements: [], whole: diffIsWhole(f) }
  const side = newSide(f.patch)
  const reader = new Reader(side.added, side.cutBefore, head === null && f.status !== 'added')
  if (head !== null) reader.plain(head, 1)
  else for (const h of side.hunks) reader.plain(h.lines.join('\n'), h.first)
  if (typeof f.changes === 'number' && side.marked < f.changes) reader.whole = false
  return { statements: reader.statements, whole: reader.whole }
}

// ── Pieces both items use ────────────────────────────────────────────────────

/** A name, maybe quoted, and maybe with its schema. For a lower-case SqlStatement.sql. */
export const SQL_NAME = String.raw`(?:"(?:[^"]|"")+"|[a-z_\u0080-\uffff][\w$\u0080-\uffff]*)`
export const SQL_QUALIFIED = String.raw`(?:${SQL_NAME}\.)?${SQL_NAME}`

/** The comma-separated actions after "alter table <name>", split outside brackets. */
export function alterTableActions(sql: string): string[] {
  const body = sql.replace(new RegExp(`^alter table (?:if exists )?(?:only )?${SQL_QUALIFIED}\\s*`), '')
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
