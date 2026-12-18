/**
 * FILE: scripts/migration-versions.test.mjs
 * PURPOSE: Two migration files must never share a 14-digit version.
 *
 * Supabase's ledger (supabase_migrations.schema_migrations) is keyed by the
 * version: a second file with the same version is skipped as "already
 * applied", so its schema never reaches production. Release 2 (2026-12-04)
 * had 20261204610000 twice from two branches, caught by hand before the fold.
 * Runs over the server migrations and their Helm copies.
 *
 * Production's ledger also holds versions no file has (applied through MCP,
 * BL-266): a file may not take those either. The deploy workflow asks the live
 * ledger (check-migration-ledger.mjs --taken-only) for anything newer.
 */
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const FOLDERS = ['packages/server/supabase/migrations', 'deploy/helm/migrations']
/** In production's ledger with no file of that version (BL-266, checked 2026-12-18). */
export const LEDGER_ONLY_VERSIONS = ['20261120065224', '20261121013136', '20261121020600']

/** Versions used by more than one file in `names`, with those files. */
export function duplicateVersions(names) {
  const byVersion = new Map()
  for (const n of names.filter((f) => f.endsWith('.sql'))) {
    const v = n.slice(0, 14)
    byVersion.set(v, [...(byVersion.get(v) ?? []), n])
  }
  return [...byVersion].filter(([, files]) => files.length > 1).map(([v, files]) => `${v}: ${files.join(', ')}`)
}

test('duplicateVersions finds a shared version and nothing else', () => {
  assert.deepEqual(duplicateVersions(['20261204610000_a.sql', '20261204610000_b.sql', '20261204620000_c.sql', 'README.md']), [
    '20261204610000: 20261204610000_a.sql, 20261204610000_b.sql',
  ])
  assert.deepEqual(duplicateVersions(['20261204610000_a.sql', '20261204620000_c.sql']), [])
})

for (const folder of FOLDERS) {
  test(`every migration in ${folder} has its own version`, () => {
    const names = readdirSync(join(ROOT, folder))
    assert.ok(names.some((n) => n.endsWith('.sql')), `no migrations found in ${folder}`)
    assert.deepEqual(duplicateVersions(names), [], 'rename one file to a free version (and its Helm copy)')
    const onLedger = names.filter((n) => LEDGER_ONLY_VERSIONS.includes(n.slice(0, 14)))
    assert.deepEqual(onLedger, [], 'production already applied this version under another name: pick a free one')
    for (const n of names.filter((f) => f.endsWith('.sql'))) assert.match(n, /^\d{14}_[a-z0-9_]+\.sql$/, n)
  })
}
