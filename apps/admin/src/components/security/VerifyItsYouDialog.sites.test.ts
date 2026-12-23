/**
 * FILE: apps/admin/src/components/security/VerifyItsYouDialog.sites.test.ts
 * PURPOSE: Every page or panel that asks "Verify it's you" also draws its window. `ask` waits for an
 *          answer, so without the window the request never ends and its buttons stay off.
 *
 * REGRESSION (2026-12-23, live Merge queue panel): "Only the owner merges" could not be switched off.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const SRC = join(__dirname, '../..')

/** The asks of a file whose window is not in its JSX. */
function withoutWindow(src: string): string[] {
  const names = [...src.matchAll(/const\s+(\w+)\s*=\s*useVerifyItsYou\(\)/g)].map((m) => m[1]!)
  const asks = [...src.matchAll(/=\s*useVerifyItsYou\(\)/g)].length
  // A destructured or renamed use this test cannot read counts as missing.
  const unread = asks - names.length
  return [...names.filter((n) => src.split(`{${n}.dialog}`).length - 1 < names.filter((x) => x === n).length), ...Array.from({ length: unread }, () => '(not read)')]
}

it('every useVerifyItsYou() is drawn as {name.dialog}', () => {
  const files = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => /\.tsx$/.test(f) && !/\.test\.tsx$/.test(f))
  const sites = files.map((f) => ({ f: f.replace(/\\/g, '/'), src: readFileSync(join(SRC, f), 'utf8') })).filter((x) => /=\s*useVerifyItsYou\(\)/.test(x.src))
  expect(sites.length).toBeGreaterThan(15)
  expect(sites.flatMap((x) => withoutWindow(x.src).map((n) => `${x.f}: ${n}`))).toEqual([])
  expect(withoutWindow("const proof = useVerifyItsYou()\nreturn <p />")).toEqual(['proof'])
})
