/**
 * FILE: scripts/confirmation-coverage-skip.test.mjs
 * PURPOSE: Lock BL-064 — confirmation-coverage must not skip a missing control.
 *
 * OVERVIEW:
 * Reads the Playwright spec and rejects a runtime skip. The only allowed skip
 * is the credential guard in beforeEach, and that guard (shouldSkipAdminUi)
 * may only look at sign-in credentials.
 *
 * DEPENDENCIES: node:test, node:fs, node:assert
 *
 * USAGE: pnpm test:scripts
 *
 * NOTES: A skip that depends on the page (a control not found) marks the test
 * skipped, so CI can go green without ever seeing the confirm dialog.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const SPEC = new URL('../examples/e2e-dogfood/tests/confirmation-coverage.spec.ts', import.meta.url)
const HELPERS = new URL('../examples/e2e-dogfood/tests/admin-polish.helpers.ts', import.meta.url)

function codeOnly(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

test('confirmation-coverage skips only when credentials are missing', () => {
  const src = codeOnly(readFileSync(SPEC, 'utf8'))
  const skips = src.match(/\.skip\(/g) ?? []
  assert.equal(skips.length, 1, 'a runtime skip lets the spec pass without asserting')
  assert.match(
    src,
    /const reason = shouldSkipAdminUi\(\)\s*\n\s*if \(reason\) testInfo\.skip\(true, reason\)/,
    'the one skip is the credential guard',
  )
  assert.equal(src.includes('test.skip('), false)
  assert.equal(src.includes('.fixme('), false)
  assert.equal(src.includes('.only('), false)
  // Every surface requires its control. Dropping one re-opens the gap.
  assert.equal((src.match(/await requireControl\(/g) ?? []).length, 13)
})

test('the credential guard looks only at sign-in credentials', () => {
  const src = codeOnly(readFileSync(HELPERS, 'utf8'))
  const body = src.match(/export function shouldSkipAdminUi\(\): string \| null \{([\s\S]*?)\n\}/)
  assert.ok(body, 'shouldSkipAdminUi is defined')
  const conditions = [...body[1].matchAll(/if \(([^)]*)\)/g)].map((m) => m[1].replace(/\s+/g, ' ').trim())
  assert.deepEqual(conditions, [
    '!ADMIN_EMAIL || !ADMIN_PASSWORD',
    '!SUPABASE_URL || !SUPABASE_ANON_KEY',
  ])
  assert.match(body[1], /return null\s*$/)
})
