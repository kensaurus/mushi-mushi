/**
 * FILE: scripts/console-read-budget.mjs
 * PURPOSE: Turn a console page's API calls into PostgREST reads (MB-089).
 *
 * A per-page guard that records the API calls a page makes (check-page-layout's C5 keys them as
 * "GET /v1/admin/projects/:project/home?…") can pass them to dbReadsFor() to get the page's
 * database reads, using the per-path table in console-read-budget.json. Paths not in the table
 * are returned as `unknown`, never counted as zero.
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
  const path = rest.split('?')[0].replace(UUID, ':id').replace(/:project\b/g, ':id')
  return `${method.toUpperCase()} ${path}`
}

/** Database reads for a list of API calls: the known total, and the calls the table has no count for. */
export function dbReadsFor(calls) {
  let reads = 0
  const unknown = []
  for (const call of calls) {
    const key = pathKey(call)
    if (Object.hasOwn(READS_PER_PATH, key)) reads += READS_PER_PATH[key]
    else unknown.push(key)
  }
  return { reads, unknown: [...new Set(unknown)] }
}
