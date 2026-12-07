/**
 * check-long-code (IA guard C3) reads the real console, finds a planted raw <pre> of dynamic text,
 * leaves static and primitive ones alone, fails the release's due burndown lines, and flags a
 * ratchet line that no longer applies.
 */
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkLongCode, KNOWN, scanFile } from './check-long-code.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

test('reads the real console', () => {
  const r = checkLongCode(ROOT, KNOWN, 'none')
  assert.ok(r.files > 500, `read ${r.files} files`)
  assert.deepEqual([r.violations, r.stale], [[], []])
})

test('flags a raw <pre> of dynamic text, not a static one', () => {
  const src = `
export function A({ sql }) {
  return (<>
    <pre className="mt-1 text-xs">{sql}</pre>
    <pre>npm i @mushi-mushi/web</pre>
  </>)
}`
  assert.deepEqual(scanFile(src), [4])
})

test("the release's own burndown lines are due", () => {
  const due = checkLongCode(ROOT, KNOWN, 'r13').violations
  for (const [f, k] of KNOWN) if (k.wave === 'r13') assert.ok(due.some((v) => v.startsWith(f)), `${f} is due in r13`)
})

test('a ratchet line whose file got better is stale', () => {
  const known = new Map([...KNOWN, ['apps/admin/src/pages/SettingsPage.tsx', { count: 3, wave: 'r14' }]])
  assert.ok(checkLongCode(ROOT, known, 'none').stale.includes('apps/admin/src/pages/SettingsPage.tsx'))
})
