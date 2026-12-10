/**
 * check-operator-displays (review r7 S1) on the real tree, and its two readers on small samples:
 * a "Fixed" string a server module writes for an operator page, and a reopen or regression time
 * compared outside fix-report-truth.ts (a second "is the fix undone" rule).
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkOperatorDisplays, fixedClaims, OPERATOR_SERVER_FILES, UNDO_KNOWN, undoComparisons } from './check-operator-displays.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

test('the real tree passes: every listed file exists, no "Fixed", no new undo rule, no stale entry', () => {
  const r = checkOperatorDisplays(ROOT)
  assert.deepEqual(r.missing, [])
  assert.deepEqual(r.fixed, [])
  assert.deepEqual(r.violations, [])
  assert.deepEqual(r.stale, [])
  for (const [, k] of UNDO_KNOWN) assert.ok(k.reason.length > 20)
  // fix-verify, Shipped past a hold and bug-guards-ship call isFixUndone since review r7 S1.
  assert.deepEqual([...r.undo.keys()], [])
  assert.ok(OPERATOR_SERVER_FILES.some((f) => f.endsWith('_shared/promise-health.ts')))
  assert.ok(OPERATOR_SERVER_FILES.some((f) => f.endsWith('_shared/fix-supervision.ts')))
})

test('finds "Fixed" in a string or template, never in a comment or a status value', () => {
  const src = [
    "const a = 'Fixed in PR #12'",
    '// "Fixed" in a comment',
    '/* Fixed */',
    'const b = `${n} Fixed`',
    "const c = status === 'fixed'",
    "const d = '修正済み'",
  ].join('\n')
  assert.deepEqual(fixedClaims(src).map((h) => [h.line, h.text]), [[1, "'Fixed in PR #12'"], [4, '`${n} Fixed`'], [6, "'修正済み'"]])
})

test('finds a reopen or regression time compared with a ship time, not a type or a read', () => {
  const src = [
    'if (report.reopened_at && report.reopened_at > mergedAt) return true',
    'const back = !!report?.cameBackAt && report.cameBackAt > a.shipped_at',
    'if (Date.parse(reopenedAt) > Date.parse(f.at)) return null',
    'const ok = shipped <= Date.parse(x.regressed_at)',
    "type R = Array<{ reopened_at: string | null; regressed_at: string | null }>",
    "db.from('fix_attempts').select('id, regressed_at')",
    '// reopened_at > shipped_at in a comment',
  ].join('\n')
  assert.deepEqual(undoComparisons(src), [1, 2, 3, 4])
})

test('a known exception with fewer sites than listed is stale', () => {
  const known = new Map([['packages/server/supabase/functions/_shared/fix-verify.ts', { count: 1, reason: 'an exception that no longer exists in the tree' }]])
  assert.deepEqual(checkOperatorDisplays(ROOT, { known }).stale, ['packages/server/supabase/functions/_shared/fix-verify.ts'])
})

test('a new "fix undone" rule outside fix-report-truth.ts fails, with its file and line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'op-displays-'))
  try {
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src', 'x.ts'), 'export const back = (r, a) =>\n  r.reopened_at > a.shipped_at\n')
    const r = checkOperatorDisplays(dir, { files: [], roots: ['src'], known: new Map() })
    assert.deepEqual(r.violations, ['src/x.ts:2'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
