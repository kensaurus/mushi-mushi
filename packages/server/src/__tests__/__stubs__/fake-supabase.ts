/**
 * Minimal in-memory stand-in for the supabase-js query builder, covering the
 * subset the voice-inbox modules use: from().select/insert/update/upsert/delete
 * with eq / not-in / like / ilike / order / limit / range / maybeSingle / single, `count`
 * (with or without `head`), plus rpc(). `failRead` makes a table's reads fail.
 *
 * Filters on JSON paths use the PostgREST `col->>key` spelling. Unique keys
 * per table can be declared so inserts return a `23505` error like Postgres.
 *
 * Owned by slack-events.test.ts / telegram-webhook.test.ts. (A sibling
 * `fake-query-recorder.ts` belongs to another suite — different purpose.)
 */

export type Row = Record<string, unknown>

interface FakeDbOptions {
  /** table → columns that form a unique key (insert conflicts return 23505). */
  uniques?: Record<string, string[]>
  /**
   * table → a partial unique index (`CREATE UNIQUE INDEX … WHERE …`): rows for
   * which `where` holds may not share `keys`; an insert that would returns 23505.
   */
  partialUniques?: Record<string, { keys: string[]; where: (row: Row) => boolean }>
  rpc?: (fn: string, args: Record<string, unknown>) => unknown
  /** Make an rpc fail as PostgREST does (e.g. PGRST202 for a function that is not applied yet); null lets it run. */
  rpcError?: (fn: string) => { code: string; message: string } | null
  /** Mint a uuid `id` on insert when the row has none (mimics `default gen_random_uuid()`). */
  autoId?: boolean
  /**
   * Make `maybeSingle()` / `single()` error when more than one row matches,
   * as PostgREST does (PGRST116). Off by default for the older suites.
   */
  strictSingle?: boolean
  /**
   * Make a read fail the way PostgREST reports an error: return a message to
   * fail `from(table).select(...)`, or null to let it run. Used by the
   * fail-open suites to prove a failed read never renders as "nothing found".
   * A message fails with code XX000; `{ code, message }` sets the code (e.g.
   * 42P01 for a table that does not exist yet), `status` the HTTP status.
   */
  failRead?: (table: string) => string | { code: string; message: string; status?: number } | null
  /**
   * Make a write fail the same way: return a message (code XX000) or
   * `{ code, message }` to fail `insert` / `upsert` / `update` / `delete` on a
   * table, or null to let it run. The fail-closed audit suites use it to prove
   * an action refuses when its audit row cannot be written (ADR 0090).
   */
  failWrite?: (table: string, op: 'insert' | 'upsert' | 'update' | 'delete') => string | { code: string; message: string; status?: number } | null
  /**
   * PostgREST `max_rows`: no select returns more rows than this, whatever
   * `limit` / `range` ask for (1,000 on Supabase). Unset = no cap.
   */
  maxRows?: number
  /**
   * Simulated network latency: milliseconds each read of a table waits before
   * it answers (0 or unset = immediate). The concurrency suites use it to
   * prove independent reads overlap (total ≈ the slowest, not the sum).
   */
  readDelayMs?: (table: string) => number
  /**
   * Return only the columns a `select('a, b, table(c)')` names, null when the row has none, as
   * PostgREST does. A select with `*` or an alias still returns whole rows.
   */
  selectedOnly?: boolean
  /** table → the column defaults an insert (or an upsert's insert) fills in (mimics `DEFAULT now()` and serial ids). */
  defaults?: Record<string, () => Row>
  /**
   * Called with a delete's rows just before they go, as a BEFORE DELETE trigger sees them. Suites
   * use it to check the state a database trigger will read (for example that a team's new owner is
   * set before its membership row goes); the trigger's own effect is proved on Postgres.
   */
  onDelete?: (table: string, rows: Row[]) => void
}

type Op = 'select' | 'insert' | 'update' | 'upsert' | 'delete'

/** Split a PostgREST logic list on its top-level commas: `a.in.(x,y),and(b.is.null,c.eq.1)` → two parts. */
function splitTopLevel(list: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of list) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  if (cur) out.push(cur)
  return out
}

/** Only the columns a select names; `table(a, b)` and `table!inner(a, b)` pick inside the embedded row. */
function pickColumns(row: Row, cols: string): Row {
  return Object.fromEntries(splitTopLevel(cols).map((c) => c.trim()).filter(Boolean).map((c) => {
    const embed = /^(\w+)(?:!\w+)*\s*\(([\s\S]*)\)$/.exec(c)
    if (!embed) return [c, row[c] ?? null]
    const inner = row[embed[1]!] as Row | Row[] | null | undefined
    return [embed[1]!, Array.isArray(inner) ? inner.map((r) => pickColumns(r, embed[2]!)) : inner ? pickColumns(inner, embed[2]!) : null]
  }))
}

/** SQL LIKE (`%` and `_`, literal after a backslash) as an anchored RegExp. */
function likePattern(pattern: string): RegExp {
  const literal = (ch: string) => ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const body = pattern.replace(/\\([\s\S])|[\s\S]/g, (ch, escaped?: string) => (escaped ? literal(escaped) : ch === '%' ? '.*' : ch === '_' ? '.' : literal(ch)))
  return new RegExp(`^${body}$`, 's')
}

function readPath(row: Row, key: string): unknown {
  // `col->>key`, deeper paths such as `col->a->>b`, and a column of an embedded row (`table.col`).
  if (key in row || !/^\w+(?:(?:->>?|\.)\w+)+$/.test(key)) return row[key]
  let v: unknown = row
  for (const part of key.split(/->>?|\./)) {
    if (!v || typeof v !== 'object') return undefined
    v = (v as Record<string, unknown>)[part]
  }
  return v
}

class FakeQuery implements PromiseLike<{ data: unknown; error: { code?: string; message: string } | null; count?: number | null }> {
  private filters: Array<(r: Row) => boolean> = []
  private _limit: number | null = null
  private _range: { from: number; to: number } | null = null
  private _count = false
  private _head = false
  private _single: 'maybe' | 'strict' | null = null
  /** Sort keys in call order, as PostgREST applies `order=a.desc,b.asc`. */
  private _order: Array<{ key: string; ascending: boolean; nullsFirst?: boolean }> = []
  private returning = false
  private _cols: string | null = null
  private onConflict: string[] | null = null
  private ignoreDuplicates = false
  /** select(cols, { count: 'exact', head }) — return the match count, and no rows when head. */
  private counting: { head: boolean } | null = null

  /** `name:table(cols)` lists named in the select, and the ones a filter, order or limit addressed. */
  private readonly embedNames = new Map<string, string>()
  private readonly embeds = new Map<string, FakeQuery>()

  constructor(
    private readonly db: FakeDb,
    private readonly table: string,
    private op: Op,
    private payload: Row | Row[] | null = null,
  ) {}

  /**
   * The list `g0` of `select('id, g0:gate_runs(...)')`, for `eq('g0.gate', …)` and
   * `limit(1, { referencedTable: 'g0' })`: PostgREST applies those inside the list, per parent row.
   * A list nothing addresses stays as before (rows as stored).
   */
  private embed(name: string | undefined): FakeQuery | null {
    const table = name === undefined ? undefined : this.embedNames.get(name)
    if (table === undefined) return null
    const seen = this.embeds.get(name!)
    if (seen) return seen
    const made = new FakeQuery(this.db, table, 'select')
    this.embeds.set(name!, made)
    return made
  }

  /** A filter on `name.column` goes to that list; true when it did. */
  private toEmbed(key: string, apply: (q: FakeQuery, column: string) => void): boolean {
    const dot = key.indexOf('.')
    const list = dot > 0 ? this.embed(key.slice(0, dot)) : null
    if (list) apply(list, key.slice(dot + 1))
    return list !== null
  }

  /** The rows of this list that belong to one parent row (`projects` → `project_id`). */
  private rowsOf(parentTable: string, parent: Row): { data: unknown; error: { code?: string; message: string } | null } {
    const failure = this.db.options.failRead?.(this.table) ?? null
    if (failure) return { data: null, error: typeof failure === 'string' ? { code: 'XX000', message: failure } : failure }
    const key = `${parentTable.replace(/s$/, '')}_id`
    return this.finish(this.matches().filter((r) => r[key] === parent.id))
  }

  select(cols?: string, opts?: { count?: string; head?: boolean }): this {
    if (cols && this.db.options.selectedOnly && /^[\w\s,!()]+$/.test(cols)) this._cols = cols
    for (const c of cols ? splitTopLevel(cols) : []) {
      const named = /^\s*(\w+):(\w+)(?:!\w+)*\s*\(/.exec(c)
      if (named) this.embedNames.set(named[1]!, named[2]!)
    }
    if (this.op !== 'select') this.returning = true
    if (opts?.count) this._count = true
    if (opts?.head) this._head = true
    return this
  }

  /** supabase-js `.returns<T>()`: a type cast only, no runtime effect. */
  returns(): this {
    return this
  }
  insert(payload: Row | Row[]): this {
    this.op = 'insert'
    this.payload = payload
    return this
  }
  update(payload: Row): this {
    this.op = 'update'
    this.payload = payload
    return this
  }
  upsert(payload: Row | Row[], opts?: { onConflict?: string; ignoreDuplicates?: boolean }): this {
    this.op = 'upsert'
    this.payload = payload
    this.onConflict = opts?.onConflict ? opts.onConflict.split(',').map((s) => s.trim()) : null
    this.ignoreDuplicates = opts?.ignoreDuplicates === true
    return this
  }
  delete(): this {
    this.op = 'delete'
    return this
  }
  match(query: Row): this {
    for (const [key, value] of Object.entries(query)) this.eq(key, value)
    return this
  }

  eq(key: string, value: unknown): this {
    if (this.toEmbed(key, (q, k) => q.eq(k, value))) return this
    this.filters.push((r) => readPath(r, key) === value)
    return this
  }
  neq(key: string, value: unknown): this {
    this.filters.push((r) => readPath(r, key) !== value)
    return this
  }
  in(key: string, values: unknown[]): this {
    this.filters.push((r) => values.includes(readPath(r, key)))
    return this
  }
  /** `overlaps(col, [..])`: an array column shares at least one value (Postgres `&&`). */
  overlaps(key: string, values: unknown[]): this {
    this.filters.push((r) => {
      const v = readPath(r, key)
      return Array.isArray(v) && v.some((x) => values.includes(x))
    })
    return this
  }
  /** `contains(col, '[{"id":"x"}]')` on a jsonb array of objects (Postgres `@>`): some element has every key given. */
  contains(key: string, value: string | string[] | Row): this {
    if (Array.isArray(value)) {
      // `contains(col, ['a'])` on a text[] column: it has every element given.
      this.filters.push((r) => Array.isArray(r[key]) && value.every((v) => (r[key] as unknown[]).includes(v)))
      return this
    }
    if (typeof value === 'object') {
      // `contains(col, { a: 1 })` on a jsonb object: it has every key given.
      this.filters.push((r) => Object.entries(value).every(([k, v]) => (r[key] as Row | null)?.[k] === v))
      return this
    }
    const wanted = JSON.parse(value) as Row[]
    this.filters.push((r) => {
      const v = readPath(r, key)
      return Array.isArray(v) && wanted.every((w) => v.some((x) => Object.entries(w).every(([k, want]) => (x as Row)?.[k] === want)))
    })
    return this
  }
  /** PostgREST's generic filter; only `eq` is needed. */
  filter(key: string, op: string, value: unknown): this {
    if (op !== 'eq') throw new Error(`fake filter: ${op} is not supported`)
    return this.eq(key, value)
  }
  not(key: string, op: string, value: string | null): this {
    if (this.toEmbed(key, (q, k) => q.not(k, op, value))) return this
    if (op === 'is' && value === null) {
      // `.not(col, 'is', null)`: the column is set.
      this.filters.push((r) => {
        const v = readPath(r, key)
        return v !== null && v !== undefined
      })
      return this
    }
    if (op === 'like' && typeof value === 'string') {
      // `.not(col, 'like', 'x%')`: a NULL column matches neither LIKE nor NOT LIKE.
      const re = likePattern(value)
      this.filters.push((r) => {
        const v = readPath(r, key)
        return v !== null && v !== undefined && !re.test(String(v))
      })
      return this
    }
    if (op !== 'in' || value === null) throw new Error(`fake-supabase: not(${op}) unsupported`)
    const values = value.replace(/^\(|\)$/g, '').split(',').map((s) => s.trim().replace(/^"|"$/g, ''))
    this.filters.push((r) => !values.includes(String(readPath(r, key))))
    return this
  }
  /** `is(col, null)`: the column is NULL (or absent on the fake row). */
  is(key: string, value: null | boolean): this {
    this.filters.push((r) => {
      const v = readPath(r, key)
      return value === null ? v === null || v === undefined : v === value
    })
    return this
  }
  /**
   * `or('a.is.null,b.neq.x')`: flat PostgREST alternatives of `is.null`,
   * `eq`, `neq`, `in`, `like` / `ilike` (`%` or `*` is the wildcard, quotes around a value are dropped; `*` is PostgREST's wildcard in a filter) and the comparisons `lt` / `gt` / `lte` / `gte`. `neq` never matches a NULL / absent column, as in Postgres
   * (`NULL <> 'x'` is NULL), so a filter that forgets `is.null` fails here too.
   */
  or(filters: string): this {
    // Split on top-level commas only: `col.not.in.(a,b)` keeps its list.
    const parts = splitTopLevel(filters)
    const one = (part: string): ((r: Row) => boolean) => {
      // `and(a,b)`: every member matches, `or(a,b)`: any does (PostgREST's nested logic tree).
      const any = /^or\((.*)\)$/.exec(part.trim())
      if (any) {
        const members = splitTopLevel(any[1]!).map(one)
        return (r) => members.some((f) => f(r))
      }
      const group = /^and\((.*)\)$/.exec(part.trim())
      if (group) {
        const members = splitTopLevel(group[1]!).map(one)
        return (r) => members.every((f) => f(r))
      }
      const m = /^([\w>-]+)\.(not\.)?(is|eq|neq|in|like|ilike|lt|gt|lte|gte)\.(.*)$/.exec(part.trim())
      if (!m) throw new Error(`fake-supabase: or(${part}) unsupported`)
      const [, key, negated, op, raw] = m
      return (r: Row): boolean => {
        const v = readPath(r, key)
        if (op === 'is') {
          if (raw !== 'null') throw new Error(`fake-supabase: or(${part}) unsupported`)
          const isNull = v === null || v === undefined
          return negated ? !isNull : isNull
        }
        // NULL compares as unknown in Postgres, so it never matches, negated or not.
        if (v === null || v === undefined) return false
        let hit: boolean
        if (op === 'in') {
          const values = raw.replace(/^\(|\)$/g, '').split(',').map((s) => s.trim())
          hit = values.includes(String(v))
        } else if (op === 'ilike' || op === 'like') {
          const source = raw.replace(/^"(.*)"$/, '$1').split(/[*%]/).map((lit) => lit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')
          hit = new RegExp(`^${source}$`, op === 'ilike' ? 'is' : 's').test(String(v))
        } else if (op === 'lt' || op === 'gt' || op === 'lte' || op === 'gte') {
          const a = String(v)
          hit = op === 'lt' ? a < raw : op === 'gt' ? a > raw : op === 'lte' ? a <= raw : a >= raw
        } else {
          hit = op === 'eq' ? String(v) === raw : String(v) !== raw
        }
        return negated ? !hit : hit
      }
    }
    const alternatives = parts.map(one)
    this.filters.push((r) => alternatives.some((f) => f(r)))
    return this
  }
  gt(key: string, value: unknown): this {
    this.filters.push((r) => String(readPath(r, key)) > String(value))
    return this
  }
  /** `lt(col, v)`: a NULL / absent column never matches, as in Postgres. */
  lt(key: string, value: unknown): this {
    this.filters.push((r) => {
      const v = readPath(r, key)
      if (v === null || v === undefined) return false
      // Numbers compare as numbers: 9 is below 10.
      return typeof v === 'number' && typeof value === 'number' ? v < value : String(v) < String(value)
    })
    return this
  }
  /** `ilike(col, '%x%')`: case-insensitive LIKE (`%` any run, `_` one character, `\` escapes). */
  ilike(key: string, pattern: string): this {
    return this.likeFilter(key, pattern, 'is')
  }
  /** Case-sensitive LIKE, as in Postgres. */
  like(key: string, pattern: string): this {
    return this.likeFilter(key, pattern, 's')
  }
  private likeFilter(key: string, pattern: string, flags: string): this {
    const source = pattern.replace(/\\(.)|([%_])|([^%_\\]+)/g, (_m, esc: string, wild: string, lit: string) =>
      esc !== undefined ? esc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : wild === '%' ? '.*' : wild === '_' ? '.' : lit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    const re = new RegExp(`^${source}$`, flags)
    this.filters.push((r) => re.test(String(readPath(r, key) ?? '')))
    return this
  }
  gte(key: string, value: unknown): this {
    if (this.toEmbed(key, (q, k) => q.gte(k, value))) return this
    this.filters.push((r) => String(readPath(r, key)) >= String(value))
    return this
  }
  lte(key: string, value: unknown): this {
    this.filters.push((r) => String(readPath(r, key)) <= String(value))
    return this
  }
  /** `nullsFirst` is applied only when the query says it; without it a null sorts as an empty string. */
  order(key: string, opts?: { ascending?: boolean; nullsFirst?: boolean; referencedTable?: string }): this {
    const list = this.embed(opts?.referencedTable)
    if (list) {
      list.order(key, { ascending: opts?.ascending, nullsFirst: opts?.nullsFirst })
      return this
    }
    this._order.push({ key, ascending: opts?.ascending !== false, nullsFirst: opts?.nullsFirst })
    return this
  }
  limit(n: number, opts?: { referencedTable?: string }): this {
    const list = this.embed(opts?.referencedTable)
    if (list) {
      list.limit(n)
      return this
    }
    this._limit = n
    return this
  }
  /** Inclusive row window, as PostgREST's Range header. */
  range(from: number, to: number): this {
    this._range = { from, to }
    return this
  }
  maybeSingle(): this {
    this._single = 'maybe'
    return this
  }
  single(): this {
    this._single = 'strict'
    return this
  }

  private matches(): Row[] {
    const rows = this.db.table(this.table)
    return rows.filter((r) => this.filters.every((f) => f(r)))
  }

  private finish(rows: Row[]): { data: unknown; error: { code?: string; message: string } | null; count?: number | null } {
    let out = rows
    if (this._order.length > 0) {
      out = [...out].sort((a, b) => {
        for (const { key, ascending, nullsFirst } of this._order) {
          const ar = readPath(a, key)
          const br = readPath(b, key)
          if (nullsFirst !== undefined && (ar == null) !== (br == null)) return (ar == null) === nullsFirst ? -1 : 1
          // Numbers sort as numbers, as Postgres does for integer columns ("9" < "59").
          const cmp0 = typeof ar === 'number' && typeof br === 'number' ? ar - br : String(ar ?? '').localeCompare(String(br ?? ''))
          const cmp = ascending ? cmp0 : -cmp0
          if (cmp !== 0) return cmp
        }
        return 0
      })
    }
    const total = out.length
    if (this._range) out = out.slice(this._range.from, this._range.to + 1)
    if (this._limit != null) out = out.slice(0, this._limit)
    if (this.db.options.maxRows != null) out = out.slice(0, this.db.options.maxRows)
    const count = this._count ? { count: total } : {}
    if (this._head) return { data: null, error: null, ...count }
    if (this._single && this.db.options.strictSingle && out.length > 1) {
      return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } }
    }
    if (this.embeds.size > 0) {
      const withLists: Row[] = []
      for (const r of out) {
        const lists: Row = {}
        for (const [name, list] of this.embeds) {
          const read = list.rowsOf(this.table, r)
          if (read.error) return { data: null, error: read.error }
          lists[name] = read.data
        }
        withLists.push({ ...r, ...lists })
      }
      out = withLists
    }
    const cols = this._cols
    if (cols) out = out.map((r) => pickColumns(r, cols))
    if (this._single) return { data: out[0] ?? null, error: null, ...count }
    return { data: out, error: null, ...count }
  }

  private exec(): { data: unknown; error: { code?: string; message: string } | null; count?: number | null; status?: number } {
    const rows = this.db.table(this.table)
    if (this.op !== 'select') {
      const failure = this.db.options.failWrite?.(this.table, this.op) ?? null
      if (failure) {
        const { status, ...error } = typeof failure === 'string' ? { code: 'XX000', message: failure, status: 500 } : { status: 400, ...failure }
        return { data: null, error, count: null, status }
      }
    }
    switch (this.op) {
      case 'select': {
        const failure = this.db.options.failRead?.(this.table) ?? null
        if (failure) {
          const { status, ...error } = typeof failure === 'string' ? { code: 'XX000', message: failure, status: 500 } : { status: 400, ...failure }
          return { data: null, error, count: null, status }
        }
        return this.finish(this.matches())
      }
      case 'insert': {
        const items = Array.isArray(this.payload) ? this.payload : [this.payload as Row]
        const uniques = this.db.options.uniques?.[this.table]
        for (const item of items) {
          if (uniques && rows.some((r) => uniques.every((k) => r[k] === item[k]))) {
            return { data: null, error: { code: '23505', message: `duplicate key on ${this.table}` } }
          }
          const partial = this.db.options.partialUniques?.[this.table]
          if (partial && partial.where(item) && rows.some((r) => partial.where(r) && partial.keys.every((k) => r[k] === item[k]))) {
            return { data: null, error: { code: '23505', message: `duplicate key on ${this.table} (partial unique index)` } }
          }
          for (const [k, v] of Object.entries(this.db.options.defaults?.[this.table]?.() ?? {})) if (item[k] === undefined) item[k] = v
          if (this.db.options.autoId && item.id === undefined) item.id = crypto.randomUUID()
          rows.push({ ...item })
        }
        return this.returning ? this.finish(items) : { data: null, error: null }
      }
      case 'upsert': {
        const items = Array.isArray(this.payload) ? this.payload : [this.payload as Row]
        const keys = this.onConflict ?? this.db.options.uniques?.[this.table] ?? null
        // Like PostgREST, `.select()` after an upsert returns the stored rows
        // (an updated row keeps its id), not the payload.
        const stored: Row[] = []
        for (const item of items) {
          const existing = keys ? rows.find((r) => keys.every((k) => r[k] === item[k])) : undefined
          // ignoreDuplicates (ON CONFLICT DO NOTHING): the stored row is left alone and not returned.
          if (existing && this.ignoreDuplicates) continue
          if (existing) {
            Object.assign(existing, item)
            stored.push(existing)
          } else {
            for (const [k, v] of Object.entries(this.db.options.defaults?.[this.table]?.() ?? {})) if (item[k] === undefined) item[k] = v
            if (this.db.options.autoId && item.id === undefined) item.id = crypto.randomUUID()
            const row = { ...item }
            rows.push(row)
            stored.push(row)
          }
        }
        return this.returning ? this.finish(stored) : { data: null, error: null }
      }
      case 'update': {
        const targets = this.matches()
        for (const t of targets) Object.assign(t, this.payload as Row)
        return this.returning ? this.finish(targets) : { data: null, error: null }
      }
      case 'delete': {
        const targets = this.matches()
        if (targets.length) this.db.options.onDelete?.(this.table, targets.map((t) => ({ ...t })))
        for (const t of targets) rows.splice(rows.indexOf(t), 1)
        return this.returning ? this.finish(targets) : { data: null, error: null }
      }
    }
  }

  then<R1 = unknown, R2 = never>(
    onfulfilled?: ((value: { data: unknown; error: { code?: string; message: string } | null; count?: number | null }) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    const delay = this.op === 'select' ? (this.db.options.readDelayMs?.(this.table) ?? 0) : 0
    const wait = delay > 0 ? new Promise<void>((r) => setTimeout(r, delay)) : Promise.resolve()
    return wait
      .then(() => this.exec())
      .then(onfulfilled ?? undefined, onrejected ?? undefined)
  }
}

export class FakeDb {
  readonly tables: Record<string, Row[]>
  readonly rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = []

  constructor(seed: Record<string, Row[]> = {}, readonly options: FakeDbOptions = {}) {
    this.tables = Object.fromEntries(Object.entries(seed).map(([k, v]) => [k, v.map((r) => ({ ...r }))]))
  }

  table(name: string): Row[] {
    if (!this.tables[name]) this.tables[name] = []
    return this.tables[name]
  }

  from(name: string): FakeQuery {
    return new FakeQuery(this, name, 'select')
  }

  async rpc(fn: string, args: Record<string, unknown> = {}): Promise<{ data: unknown; error: { code: string; message: string } | null }> {
    this.rpcCalls.push({ fn, args })
    const error = this.options.rpcError?.(fn) ?? null
    if (error) return { data: null, error }
    if (fn === 'mushi_accessible_project_ids') return this.accessibleProjectIdsFn(args)
    if (fn === 'project_access_role') return this.projectAccessRole(args)
    // migration 20261218340000 (ADR 0093): a suite's own yes or no wins; else the seeded teams decide. Nobody
    // here has a second factor (auth.mfa_factors is proved on Postgres in second-step-rule.runtime.test.ts).
    if (fn === 'user_requires_mfa') {
      const custom = this.options.rpc?.(fn, args)
      if (typeof custom === 'boolean') return { data: custom, error: null }
      const strict = new Set(this.table('organizations').filter((o) => o.require_mfa === true).map((o) => o.id))
      return { data: this.table('organization_members').some((m) => m.user_id === args.p_user_id && strict.has(m.organization_id)), error: null }
    }
    // migration 20261212600300 (MB-106): the membership change itself. The keys, apps and audit
    // rows its trigger moves are proved on Postgres in team-removal-takes-access.runtime.test.ts.
    // migration 20261212600300: the team's owner while still one of its owners, else its oldest other owner.
    if (fn === 'team_heir') {
      const owners = this.table('organization_members').filter((m) => m.organization_id === args.p_org && m.role === 'owner' && m.user_id !== args.p_user)
      const ownerId = this.table('organizations').find((o) => o.id === args.p_org)?.owner_id
      if (ownerId && ownerId !== args.p_user && owners.some((m) => m.user_id === ownerId)) return { data: ownerId, error: null }
      const oldest = [...owners].sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')) || String(a.user_id).localeCompare(String(b.user_id)))[0]
      return { data: oldest?.user_id ?? null, error: null }
    }
    if (fn === 'team_set_member_role' || fn === 'team_remove_member') {
      const rows = this.table('organization_members')
      const i = rows.findIndex((m) => m.organization_id === args.p_org && m.user_id === args.p_user)
      if (i >= 0 && fn === 'team_set_member_role') rows[i]!.role = args.p_role
      if (i >= 0 && fn === 'team_remove_member') rows.splice(i, 1)
      return { data: { [fn === 'team_set_member_role' ? 'changed' : 'removed']: i >= 0 }, error: null }
    }
    if (fn === 'project_access_roles') {
      // migration 20261130120000: project_access_role per id, one row each.
      const rows = []
      for (const id of (args.p_project_ids as string[]) ?? []) {
        const one = this.projectAccessRole({ p_user_id: args.p_user_id, p_project_id: id })
        if (one.error) return one
        rows.push({ project_id: id, role: one.data ?? null })
      }
      return { data: rows, error: null }
    }
    if (fn === 'safety_check' || fn === 'safety_gate') {
      // A suite's own rpc answer wins; otherwise the seeded safety_stops and
      // automation_switches rows decide (migration 20261202230000; the real
      // rules run on PGlite in automatic-safety-stops.runtime.test.ts).
      let custom: unknown = null
      try {
        custom = this.options.rpc?.(fn, args)
      } catch {
        custom = null
      }
      if (custom && typeof custom === 'object' && typeof (custom as { allowed?: unknown }).allowed === 'boolean') return { data: custom, error: null }
      return { data: this.safetyGate(args), error: null }
    }
    if (fn === 'project_latest_reports' && !this.options.rpc) return this.projectLatestReports(args)
    if (fn === 'local_followup_inputs' && !this.options.rpc) return this.localFollowupInputs(args)
    return { data: this.options.rpc ? this.options.rpc(fn, args) : null, error: null }
  }

  /**
   * `public.local_followup_inputs` (migration 20261130150000) over the seeded
   * tables: the project's newest open-PR attempts, then the reviews, local
   * round / skip / CI-repair-request events and started cloud rounds of the
   * ones not merged or closed.
   */
  private localFollowupInputs(args: Record<string, unknown>): { data: unknown; error: { code: string; message: string } | null } {
    for (const t of ['fix_attempts', 'fix_reviews', 'fix_events', 'fix_review_followups']) {
      const failure = this.options.failRead?.(t) ?? null
      if (failure) return { data: null, error: typeof failure === 'string' ? { code: 'XX000', message: failure } : failure }
    }
    const cols = ['id', 'project_id', 'report_id', 'agent', 'pr_url', 'pr_number', 'pr_state', 'merged_at', 'repo_id', 'commit_sha', 'ci_infra']
    const agents = (args.p_agents as string[]) ?? []
    const attempts = this.table('fix_attempts')
      .filter((a) => a.project_id === args.p_project_id && agents.includes(String(a.agent)) && a.pr_url != null && a.merged_at == null && String(a.created_at) >= String(args.p_since))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .slice(0, Number(args.p_limit))
    const live = new Set(attempts.filter((a) => a.pr_state !== 'merged' && a.pr_state !== 'closed').map((a) => a.id))
    const prefixes = ['local-followup:', 'local-followup-skip:', 'local-ci-repair-request:']
    return {
      data: {
        attempts: attempts.map((a) => Object.fromEntries(cols.map((k) => [k, a[k] ?? null]))),
        reviews: this.table('fix_reviews')
          .filter((r) => live.has(r.fix_attempt_id))
          .map((r) => ({ fix_attempt_id: r.fix_attempt_id, status: r.status ?? null, verdict: r.verdict ?? null, head_sha: r.head_sha ?? null, findings: r.findings ?? null })),
        events: this.table('fix_events')
          .filter((e) => live.has(e.fix_attempt_id) && prefixes.some((p) => String(e.dedupe_key ?? '').startsWith(p)))
          .map((e) => ({ fix_attempt_id: e.fix_attempt_id, kind: e.kind ?? null, dedupe_key: e.dedupe_key })),
        cloud_rounds: this.table('fix_review_followups')
          .filter((f) => live.has(f.fix_attempt_id) && f.cursor_agent_id != null)
          .map((f) => ({ fix_attempt_id: f.fix_attempt_id, head_sha_before: f.head_sha_before ?? null })),
      },
      error: null,
    }
  }

  /**
   * `public.project_latest_reports` (migration 20261130120000) over the seeded
   * reports: per id, the newest created_at, and the newest report stamped with
   * an SDK package and version other than the seed version.
   */
  private projectLatestReports(args: Record<string, unknown>): { data: unknown; error: { code: string; message: string } | null } {
    const failure = this.options.failRead?.('reports') ?? null
    if (failure) return { data: null, error: typeof failure === 'string' ? { code: 'XX000', message: failure } : failure }
    const newest = (rows: Row[]) => [...rows].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0]
    const data = ((args.p_project_ids as string[]) ?? []).map((id) => {
      const mine = this.table('reports').filter((r) => r.project_id === id)
      const latest = newest(mine)
      const stamped = newest(mine.filter((r) => r.sdk_package != null && r.sdk_version != null && r.sdk_version !== args.p_seed_version))
      return {
        project_id: id,
        last_report_at: latest?.created_at ?? null,
        stamped_at: stamped?.created_at ?? null,
        sdk_package: stamped?.sdk_package ?? null,
        sdk_version: stamped?.sdk_version ?? null,
      }
    })
    return { data, error: null }
  }

  /**
   * `public.project_access_role` (migration 20261128235055) over the seeded
   * tables: owner, then organization member, then project member, else null.
   * It fails when `failRead` fails any table the SQL reads, as one query would.
   */
  /** `public.safety_gate` over the seeded rows (no evaluation: seed the stop you want). */
  private safetyGate(args: Record<string, unknown>): Record<string, unknown> {
    const project = args.p_project
    const action = String(args.p_action)
    const lane = args.p_lane ?? null
    const flag = action === 'dispatch' ? 'dispatch_paused' : action === 'fix' || action === 'lane' ? 'fix_paused' : action === 'llm' ? 'llm_paused' : 'merge_paused'
    const switches = this.table('automation_switches').filter((r) => (r.project_id == null || r.project_id === project) && r[flag] === true)
    const sw = switches.find((r) => r.project_id == null) ?? switches[0]
    if (sw) {
      const platform = sw.project_id == null
      return { allowed: false, code: platform ? 'PLATFORM_PAUSED' : 'PROJECT_PAUSED', reason: platform ? 'Paused for every app by the Mushi operator.' : 'Paused for this app.', tripped: [] }
    }
    if (action === 'merge' || action === 'llm') return { allowed: true, tripped: [] }
    const stop = this.table('safety_stops').find(
      (s) =>
        s.project_id === project && s.reset_at == null &&
        (s.scope === 'project' || (s.scope === 'cloud' && (action === 'dispatch' || action === 'fix')) || (action === 'lane' && lane != null && s.scope === `lane:${lane}`)),
    )
    if (stop) return { allowed: false, code: 'SAFETY_STOP', stop_id: stop.id ?? null, reason: `${stop.message ?? 'Stopped.'} An owner or admin can reset it in Health > Safety stops.`, tripped: [] }
    return { allowed: true, tripped: [] }
  }

  /**
   * `public.mushi_accessible_project_ids` (migration 20261206130000) over the seeded tables:
   * owned, project-member and organization projects as one uuid[]. A failing table read fails it,
   * as the real query would; the real SQL runs on PGlite in accessible-project-ids-fn.runtime.test.ts.
   */
  private accessibleProjectIdsFn(args: Record<string, unknown>): { data: unknown; error: { code: string; message: string } | null } {
    for (const t of ['projects', 'organization_members', 'project_members']) {
      const failure = this.options.failRead?.(t) ?? null
      if (failure) return { data: null, error: typeof failure === 'string' ? { code: 'XX000', message: failure } : failure }
    }
    const userId = args.p_user
    const ids = new Set<string>()
    for (const p of this.table('projects')) if (p.owner_id === userId) ids.add(String(p.id))
    for (const m of this.table('project_members')) if (m.user_id === userId) ids.add(String(m.project_id))
    const orgs = new Set(this.table('organization_members').filter((m) => m.user_id === userId).map((m) => m.organization_id))
    for (const p of this.table('projects')) if (p.organization_id != null && orgs.has(p.organization_id)) ids.add(String(p.id))
    return { data: [...ids], error: null }
  }

  private projectAccessRole(args: Record<string, unknown>): { data: unknown; error: { code: string; message: string } | null } {
    for (const t of ['projects', 'organization_members', 'project_members']) {
      const failure = this.options.failRead?.(t) ?? null
      if (failure) return { data: null, error: typeof failure === 'string' ? { code: 'XX000', message: failure } : failure }
    }
    const userId = args.p_user_id
    const project = this.table('projects').find((p) => p.id === args.p_project_id)
    if (!project) return { data: null, error: null }
    if (project.owner_id === userId) return { data: 'owner', error: null }
    const org = this.table('organization_members').find((m) => m.organization_id === project.organization_id && m.user_id === userId)
    if (org?.role) return { data: org.role, error: null }
    const member = this.table('project_members').find((m) => m.project_id === project.id && m.user_id === userId)
    // Migration 20261216190100: an app row off the app's team answers 'viewer', whatever its role.
    if (member && project.organization_id) return { data: 'viewer', error: null }
    return { data: member?.role ?? null, error: null }
  }
}

export function makeFakeDb(seed: Record<string, Row[]> = {}, options: FakeDbOptions = {}): FakeDb {
  return new FakeDb(seed, options)
}
