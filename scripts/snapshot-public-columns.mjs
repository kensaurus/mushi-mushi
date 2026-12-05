#!/usr/bin/env node
/**
 * snapshot-public-columns.mjs
 *
 * Writes the hosted database's public-schema columns (tables and views) to
 * packages/server/src/__tests__/fixtures/public-columns.json, one table per
 * line. schema-select-columns.test.ts checks every PostgREST select in
 * packages/server/supabase/functions against it. Read-only query.
 *
 * Usage:
 *   SUPABASE_ACCESS_TOKEN=… node scripts/snapshot-public-columns.mjs [--project-ref <ref>]
 *   (ref defaults to packages/server/supabase/.temp/project-ref, from `supabase link`)
 *
 * Refresh it after a release's migrations are live, and drop the matching
 * entries from PENDING_COLUMNS in the test.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const args = process.argv.slice(2)
const refArg = args.indexOf('--project-ref')
const refFile = resolve('packages/server/supabase/.temp/project-ref')
const ref =
  (refArg !== -1 && args[refArg + 1]) ||
  (existsSync(refFile) ? readFileSync(refFile, 'utf8').trim() : '')
const token = process.env.SUPABASE_ACCESS_TOKEN

if (!ref || !token) {
  console.error('Need SUPABASE_ACCESS_TOKEN and a project ref (--project-ref or `supabase link`).')
  process.exit(2)
}

const SQL =
  "select table_name, column_name from information_schema.columns where table_schema = 'public' order by 1, 2"

const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ query: SQL, read_only: true }),
})
if (!res.ok) {
  console.error(`Column query failed: HTTP ${res.status} ${await res.text()}`)
  process.exit(2)
}
/** @type {{ table_name: string; column_name: string }[]} */
const rows = await res.json()

/** @type {Map<string, string[]>} */
const byTable = new Map()
for (const { table_name, column_name } of rows) {
  const cols = byTable.get(table_name) ?? []
  cols.push(column_name)
  byTable.set(table_name, cols)
}
const tables = [...byTable.keys()].sort()
const lines = tables.map((t) => `  ${JSON.stringify(t)}: ${JSON.stringify([...byTable.get(t)].sort())}`)
const out = resolve('packages/server/src/__tests__/fixtures/public-columns.json')
writeFileSync(out, `{\n${lines.join(',\n')}\n}\n`)
console.log(`Wrote ${tables.length} tables, ${rows.length} columns to ${out}`)
