#!/usr/bin/env node
/**
 * check-dropped-column-reclaim.mjs
 *
 * A migration that drops a column must say how the column's storage comes
 * back. Postgres DROP COLUMN frees nothing: the old values stay in every
 * existing row, and in TOAST, until each row is rewritten. On 2026-11-11 the
 * legacy 1536-d `project_codebase_files.embedding` was dropped and never
 * reclaimed; three weeks later its 825 MB TOAST was most of a 2.3 GB database
 * on a 2 GB-memory instance (console housekeeping, 2026-12-06).
 *
 * Rule: every `DROP COLUMN` in a migration at or after CUTOFF_VERSION needs a
 * line `-- reclaim: <how>` in the same file, for example:
 *   -- reclaim: small table, rows are rewritten by normal updates
 *   -- reclaim: VACUUM FULL public.x scheduled by the lead for <date>
 *   -- reclaim: not needed, the column was always null
 * Earlier migrations are grandfathered.
 *
 * Usage:
 *   node scripts/check-dropped-column-reclaim.mjs
 *   node scripts/check-dropped-column-reclaim.mjs --dir packages/server/supabase/migrations
 */

import { readFileSync, readdirSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Migrations at or after this version must carry a reclaim note per DROP COLUMN. */
export const CUTOFF_VERSION = '20261206000000'

const DROP_COLUMN = /\bdrop\s+column\b/i
// Horizontal space only: `-- reclaim:` followed by a newline is an empty note.
const RECLAIM_NOTE = /^[ \t]*--[ \t]*reclaim:[ \t]*\S/im

/** Strip `--` comments so a commented-out DROP COLUMN does not count. */
function withoutComments(sql) {
  return sql
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n')
}

/**
 * Files that drop a column without a reclaim note.
 * @param {Array<{ name: string; sql: string }>} files
 * @returns {Array<{ name: string; drops: number }>}
 */
export function findUnreclaimedDrops(files) {
  const out = []
  for (const { name, sql } of files) {
    const version = basename(name).split('_')[0] ?? ''
    if (!/^\d{14}$/.test(version) || version < CUTOFF_VERSION) continue
    const code = withoutComments(sql)
    const drops = code.split('\n').filter((line) => DROP_COLUMN.test(line)).length
    if (drops > 0 && !RECLAIM_NOTE.test(sql)) out.push({ name: basename(name), drops })
  }
  return out
}

function main() {
  const args = process.argv.slice(2)
  const dirIndex = args.indexOf('--dir')
  const dir = resolve(dirIndex !== -1 && args[dirIndex + 1] ? args[dirIndex + 1] : 'packages/server/supabase/migrations')
  let names
  try {
    names = readdirSync(dir).filter((f) => f.endsWith('.sql'))
  } catch {
    console.error(`check-dropped-column-reclaim: directory not found: ${dir}`)
    process.exit(1)
  }
  const bad = findUnreclaimedDrops(names.map((n) => ({ name: n, sql: readFileSync(join(dir, n), 'utf8') })))
  if (bad.length > 0) {
    console.error('check-dropped-column-reclaim: DROP COLUMN without a `-- reclaim:` note:')
    for (const b of bad) console.error(`  ${b.name} (${b.drops} drop${b.drops === 1 ? '' : 's'})`)
    console.error('Say how the storage comes back (a rewrite, VACUUM FULL in a scheduled window, or why none is needed).')
    process.exit(1)
  }
  console.log(`check-dropped-column-reclaim: ok (${names.length} migrations; cutoff ${CUTOFF_VERSION})`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
