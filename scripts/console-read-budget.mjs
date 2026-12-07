/**
 * FILE: scripts/console-read-budget.mjs
 * PURPOSE: Turn a console page's API calls into PostgREST reads (MB-089).
 *
 * A per-page guard that records the API calls a page makes (check-page-layout's C5 keys them as
 * "GET /v1/admin/projects/:project/home?…") can pass them to dbReadsFor() to get the page's
 * database reads, using the per-path table in console-read-budget.json. Paths not in the table
 * are returned as `unknown`, never counted as zero. The shell batch (GET /v1/admin/workspace/shell)
 * counts as the reads it names, each at its full price: an upper bound, since the batch shares some.
 */

import { readFileSync } from 'node:fs'

const TABLE = JSON.parse(readFileSync(new URL('./console-read-budget.json', import.meta.url), 'utf8'))

/** Reads per "METHOD /path" (ids as :id), shell and pages together. */
export const READS_PER_PATH = Object.freeze({ ...TABLE.shell, ...TABLE.pages })

/** The goal for one hard navigation, shell + page. */
export const READ_BUDGET_GOAL = TABLE.goal

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

/** "GET /v1/admin/projects/<uuid or :project>/home?x=1" → "GET /v1/admin/projects/:id/home". */
export function pathKey(call) {
  const [method, rest = ''] = String(call).trim().split(/\s+/, 2)
  const [base, query = ''] = rest.split('?')
  const path = base.replace(UUID, ':id').replace(/:project\b/g, ':id')
  // A `view=` names a lighter answer of the same path (the shell's /v1/admin/projects?view=switcher).
  const view = new URLSearchParams(query).get('view')
  return `${method.toUpperCase()} ${path}${view ? `?view=${view}` : ''}`
}

/** "GET /v1/admin/workspace/shell?get=/v1/org&get=…" → the GETs it answers; any other call as it is. */
export function batchedReads(call) {
  const query = String(call).startsWith('GET /v1/admin/workspace/shell?') ? String(call).split('?').slice(1).join('?') : undefined
  return query === undefined ? [call] : new URLSearchParams(query).getAll('get').map((p) => `GET ${p}`)
}

/** Database reads for a list of API calls: the known total, and the calls the table has no count for. */
export function dbReadsFor(calls) {
  let reads = 0
  const unknown = []
  for (const call of calls.flatMap(batchedReads)) {
    const key = pathKey(call)
    if (Object.hasOwn(READS_PER_PATH, key)) reads += READS_PER_PATH[key]
    else unknown.push(key)
  }
  return { reads, unknown: [...new Set(unknown)] }
}
