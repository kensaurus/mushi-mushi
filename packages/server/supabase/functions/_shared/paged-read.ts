/**
 * FILE: packages/server/supabase/functions/_shared/paged-read.ts
 * PURPOSE: Read every row of a PostgREST query, page by page, and say when the
 *          result was cut short. A bare `.limit(20000)` is silently capped at
 *          the server's `max_rows` (1,000 on Supabase), so a sum over it reads
 *          as a real total while it is not.
 *
 * The caller builds the query and must order it by a unique column (`id`), so
 * pages never overlap or skip a row. Only the first page asks for
 * `count: 'exact'` (the fetcher gets `'exact'` there and `undefined` after):
 * an exact count per page would re-count the whole filtered table each time.
 * The reader stops once it has the counted rows, on an empty page, or at
 * `maxRows`. It advances by the rows actually returned, so a server cap lower
 * than `pageSize` only costs more requests, never rows.
 *
 * A read error throws `PagedReadError` — never an empty result.
 *
 * Pure apart from the injected page fetcher; no Deno globals.
 */

export interface PageResult<T> {
  data: T[] | null
  error: { message: string } | null
  /** Rows matching the query, when it was asked for with `count: 'exact'` (first page only). */
  count?: number | null
}

export interface PagedRead<T> {
  rows: T[]
  /** True when more rows matched than were read (`maxRows` reached). */
  truncated: boolean
  /** Rows matching the query, when the server counted them. */
  total: number | null
}

export const DEFAULT_PAGE_ROWS = 1000

export class PagedReadError extends Error {
  constructor(readonly what: string, detail: string) {
    super(`${what}: ${detail}`)
    this.name = 'PagedReadError'
  }
}

/** What a page fetcher passes as `select(cols, { count })`: `'exact'` on the first page only. */
export type PageCount = 'exact' | undefined

export async function readAllPages<T>(
  fetchPage: (from: number, to: number, count: PageCount) => PromiseLike<PageResult<T>>,
  opts: { what: string; maxRows: number; pageSize?: number },
): Promise<PagedRead<T>> {
  const pageSize = Math.max(1, opts.pageSize ?? DEFAULT_PAGE_ROWS)
  const rows: T[] = []
  let total: number | null = null
  while (rows.length < opts.maxRows) {
    const want = Math.min(pageSize, opts.maxRows - rows.length)
    const from = rows.length
    const { data, error, count } = await fetchPage(from, from + want - 1, from === 0 ? 'exact' : undefined)
    if (error) throw new PagedReadError(opts.what, error.message)
    if (from === 0 && typeof count === 'number') total = count
    const page = data ?? []
    rows.push(...page)
    if (page.length === 0) break
    if (total !== null && rows.length >= total) break
    // Without a count, a short page is the last one only when it is shorter
    // than what the server could have sent; keep reading until an empty page.
  }
  const truncated = total !== null ? total > rows.length : rows.length >= opts.maxRows
  return { rows, truncated, total }
}

/** A query before its page is asked for (a supabase-js builder). */
interface Pageable {
  order(column: string, opts: { ascending: boolean }): { range(from: number, to: number): PromiseLike<PageResult<unknown> & { status?: number }> }
}

/** The rows a builder answers with; an untyped one (`any`) gives `any[]`. */
// deno-lint-ignore no-explicit-any
type RowsOf<Q> = 0 extends 1 & Q ? any[] : Awaited<Q> extends infer A ? (A extends { data: infer D } ? NonNullable<D> : never) : never

/** Above this a sum is no page view any more: the read says so instead of giving a part as the whole. */
const SUM_MAX_ROWS = 50_000

/**
 * Every row of one query, in the `{ data, error }` shape of a single request, so a caller that adds
 * up, counts or decides keeps its own error handling:
 *
 *   await readRows('fixes of the week', (count) => db.from('fix_attempts').select('id', { count }).eq(…))
 *
 * The query keeps its own order; `by` (a unique column, or several) is added so pages never overlap.
 * More than SUM_MAX_ROWS is an error. With `atMost` the caller wants a list: it gets that many rows.
 */
export async function readRows<Q>(
  what: string,
  query: (count: PageCount) => Q,
  opts: { by?: string | readonly string[]; atMost?: number } = {},
): Promise<{ data: RowsOf<Q> | null; error: { message: string; code?: string } | null; status?: number }> {
  const max = opts.atMost ?? SUM_MAX_ROWS
  const rows: unknown[] = []
  const all = () => rows as RowsOf<Q>
  let total: number | null = null
  while (rows.length < max) {
    const from = rows.length
    const want = Math.min(DEFAULT_PAGE_ROWS, max - from)
    let q = query(from === 0 ? 'exact' : undefined) as unknown as Pageable
    for (const column of [opts.by ?? 'id'].flat()) q = q.order(column, { ascending: true }) as unknown as Pageable
    const { data, error, count, status } = await (q as unknown as ReturnType<Pageable['order']>).range(from, from + want - 1)
    if (error) return { data: null, error, status }
    if (typeof count === 'number') total = count
    const page = data ?? []
    rows.push(...page)
    if (page.length === 0 || (total === null ? page.length < want : rows.length >= total)) return { data: all(), error: null }
  }
  if (opts.atMost === undefined && (total === null || total > rows.length)) return { data: null, error: { message: `${what}: more than ${max} rows` } }
  return { data: all(), error: null }
}
