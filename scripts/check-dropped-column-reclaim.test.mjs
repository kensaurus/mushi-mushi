import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CUTOFF_VERSION, findUnreclaimedDrops } from './check-dropped-column-reclaim.mjs'

const after = (n) => `${String(Number(CUTOFF_VERSION) + n)}_x.sql`

test('a DROP COLUMN without a reclaim note fails', () => {
  const bad = findUnreclaimedDrops([{ name: after(1), sql: 'alter table public.t drop column if exists big;' }])
  assert.deepEqual(bad, [{ name: after(1), drops: 1 }])
})

test('a reclaim note passes', () => {
  const sql = '-- reclaim: VACUUM FULL public.t scheduled by the lead\nalter table public.t drop column big;'
  assert.deepEqual(findUnreclaimedDrops([{ name: after(2), sql }]), [])
})

test('an empty reclaim note does not count', () => {
  const sql = '-- reclaim:\nalter table public.t drop column big;'
  assert.equal(findUnreclaimedDrops([{ name: after(3), sql }]).length, 1)
})

test('a commented-out DROP COLUMN does not count', () => {
  const sql = '-- alter table public.t drop column big;\nselect 1;'
  assert.deepEqual(findUnreclaimedDrops([{ name: after(4), sql }]), [])
})

test('migrations before the cutoff are grandfathered', () => {
  const sql = 'alter table public.project_codebase_files drop column if exists embedding;'
  assert.deepEqual(findUnreclaimedDrops([{ name: '20261111134118_drop_legacy_codebase_embedding.sql', sql }]), [])
})

test('counts every drop in a file', () => {
  const sql = 'alter table a drop column x;\nalter table b\n  drop column y,\n  drop column z;'
  assert.deepEqual(findUnreclaimedDrops([{ name: after(5), sql }]), [{ name: after(5), drops: 3 }])
})
