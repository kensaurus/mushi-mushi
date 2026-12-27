/**
 * FILE: refuse-combined-runs.ts
 * PURPOSE: A fake database whose API refuses the one request that asks for the newest check runs of
 *          many apps (`projects` with lists of gate_runs, api/routes/recipe-page-reads.ts). Every
 *          other request, gate_runs per app included, is answered as usual.
 */
export function refuseCombinedRuns<T extends { from(table: string): unknown }>(db: T, refusal: { status: number; code?: string }): { db: T; refused: () => number; asked: string[] } {
  let refused = 0
  /** The table of every request started, in order. */
  const asked: string[] = []
  const answer = { data: null, count: null, status: refusal.status, error: { code: refusal.code, message: 'refused by the test' } }
  const chain: Record<string, unknown> = {}
  for (const m of ['in', 'eq', 'not', 'gte', 'order', 'limit']) chain[m] = () => chain
  chain.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => {
    refused += 1
    return Promise.resolve(answer).then(ok, no)
  }
  const from = (table: string) => {
    asked.push(table)
    const query = db.from(table) as { select: (cols?: string, opts?: unknown) => unknown }
    if (table !== 'projects') return query
    const select = query.select.bind(query)
    // The runs of every gate: `g0:gate_runs…`. The other combined reads name their lists otherwise.
    query.select = (cols, opts) => (/\bg0:gate_runs\b/.test(cols ?? '') ? chain : select(cols, opts))
    return query
  }
  return { db: new Proxy(db, { get: (o, k) => (k === 'from' ? from : Reflect.get(o, k, o)) }), refused: () => refused, asked }
}
