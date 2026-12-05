/**
 * FILE: scripts/migration-versions.test.mjs
 * PURPOSE: Two migration files must never share a 14-digit version.
 *
 * Supabase's ledger (supabase_migrations.schema_migrations) is keyed by the
 * version: a second file with the same version is skipped as "already
 * applied", so its schema never reaches production. Release 2 (2026-12-04)
 * had 20261204610000 twice from two branches, caught by hand before the fold.
 * Runs over the server migrations and their Helm copies.
 */
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const FOLDERS = ['packages/server/supabase/migrations', 'deploy/helm/migrations']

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
    for (const n of names.filter((f) => f.endsWith('.sql'))) assert.match(n, /^\d{14}_[a-z0-9_]+\.sql$/, n)
  })
}
