/**
 * FILE: packages/server/src/__tests__/test-weakening.test.ts
 * PURPOSE: The Tests item of Mushi check (ADR 0127):
 *          a Mushi fix's pull request that deletes, skips or thins out tests
 *          holds; a person's is a note. Fixtures are synthetic.
 */

import { describe, expect, it } from 'vitest'
import { isTestPath, testWeakeningHits, testWeakeningItem } from '../../supabase/functions/_shared/test-weakening.ts'

const patchOf = (removed: string[], added: string[]) =>
  [`@@ -1,${removed.length} +1,${added.length} @@`, ...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`)].join('\n')
const changed = (filename: string, removed: string[], added: string[]) => ({ filename, patch: patchOf(removed, added), status: 'modified' })
const src = changed('src/cart.ts', ['return a'], ['return a + b'])

describe('which files are tests', () => {
  it('knows test folders and file names in several languages', () => {
    for (const p of ['src/__tests__/cart.ts', 'src/cart.test.ts', 'web/cart.spec.tsx', 'tests/test_cart.py', 'pkg/cart_test.go', 'spec/cart_spec.rb', 'src/__snapshots__/cart.test.ts.snap']) expect(isTestPath(p)).toBe(true)
    for (const p of ['src/cart.ts', 'src/testing-utils.ts', 'docs/test-plan.md', 'src/contest.ts']) expect(isTestPath(p)).toBe(false)
  })

  it('knows a test by its kind before the ending: .unit, .e2e and .cy', () => {
    for (const p of ['scripts/test-cart-total.unit.ts', 'scripts/cart.unit.mjs', 'web/checkout.e2e.ts', 'web/checkout.cy.tsx']) expect(isTestPath(p), p).toBe(true)
    // Source files that only talk about tests or units.
    for (const p of ['src/test-account.ts', 'src/unit.ts', 'src/literacy/unit-card.tsx', 'app/[unit]/page.tsx', 'scripts/run-unit-tests.mjs', 'src/stripe.integration.ts', 'docs/cart.unit.md']) expect(isTestPath(p), p).toBe(false)
    const item = testWeakeningItem([src, changed('scripts/test-cart-total.unit.ts', [], ['assert(total(2) === 4)'])], false)
    expect(item.label).not.toContain('none changed')
  })
})

describe('a Mushi fix pull request', () => {
  it('adding .skip holds', () => {
    const item = testWeakeningItem([src, changed('src/cart.test.ts', ["it('adds', () => {"], ["it.skip('adds', () => {"])], true)
    expect(item.status).toBe('fail')
    expect(item.detail).toContain('src/cart.test.ts:1')
    expect(item.hits?.map((h) => h.kind)).toEqual(['skip'])
  })

  it('every skip and focus marker counts', () => {
    const lines = ['describe.only("x", () => {})', 'xit("x", () => {})', 'test.todo("x")', 'test.fixme("x", () => {})', '@pytest.mark.skip(reason="flaky")', '    t.Skip("later")', 'fdescribe("x", () => {})']
    for (const l of lines) expect(testWeakeningHits([changed('tests/x.test.ts', [], [l])]).hits.map((h) => h.kind), l).toEqual(['skip'])
  })

  it('a skip in a comment or a removed line does not count', () => {
    expect(testWeakeningHits([changed('src/a.test.ts', [], ['// it.skip("old way", () => {})'])]).hits).toEqual([])
    expect(testWeakeningHits([changed('src/a.test.ts', ['it.skip("x", () => {})'], ['it("x", () => {})'])]).hits).toEqual([])
  })

  // mushi-mushi #1413: a test of the guards rule carries `test.skip(` and `expect(` as text in a fixture.
  it('a marker or an assertion written inside a string is text, not a skip or a check', () => {
    const fixture = changed('packages/server/src/__tests__/bug-guards.test.ts', [], [
      "    const item = guardsItem([{ filename: 'e2e/checkout.spec.ts', status: 'modified', patch: patchOf([], [\"test.skip('pays', async () => {\"]) }], guards, { agentPr: true })",
      '    const t = `it.only("x")`',
      "    const py = '@pytest.mark.skip(reason=\"flaky\")'",
    ])
    expect(testWeakeningHits([fixture]).hits).toEqual([])
    // A fixture that held an expect( string removed is not an assertion removed.
    const lessFixture = changed('src/a.test.ts', ["    const f = patchOf(['  expect(draft).toBe(\"kept\")'], [])"], ['    const f = patchOf([], [])'])
    expect(testWeakeningHits([lessFixture]).hits).toEqual([])
    // A real skip whose title is a string still counts, and so does a real assertion removed.
    expect(testWeakeningHits([changed('src/a.test.ts', [], ["test.skip('pays', async () => {"])]).hits.map((h) => h.kind)).toEqual(['skip'])
    expect(testWeakeningHits([changed('src/a.test.ts', ["  expect(draft).toBe('kept')"], [])]).hits.map((h) => h.kind)).toEqual(['assertions'])
  })

  it('deleting a test file holds', () => {
    const item = testWeakeningItem([src, { filename: 'src/cart.test.ts', patch: patchOf(['it("x", () => { expect(1).toBe(1) })'], []), status: 'removed' }], true)
    expect(item.status).toBe('fail')
    expect(item.hits?.map((h) => h.kind)).toEqual(['deleted'])
  })

  it('swapping one assertion for another passes (net zero)', () => {
    const item = testWeakeningItem([src, changed('src/cart.test.ts', ['  expect(total).toBe(3)'], ['  expect(total).toBe(5)'])], true)
    expect(item).toMatchObject({ status: 'pass', label: 'Tests: none weakened' })
  })

  it('removing assertions, net over all test files, holds', () => {
    const item = testWeakeningItem([
      src,
      changed('src/a.test.ts', ['  expect(a).toBe(1)', '  expect(b).toBe(2)'], ['  expect(a).toBe(1)']),
      changed('src/b.test.ts', [], []),
    ], true)
    expect(item.status).toBe('fail')
    expect(item.hits?.map((h) => h.kind)).toEqual(['assertions'])
    expect(item.detail).toContain('1 more assertion line')
  })

  it('moving an assertion from one test file to another is net zero', () => {
    const item = testWeakeningItem([
      src,
      changed('src/a.test.ts', ['  expect(a).toBe(1)'], []),
      changed('src/b.test.ts', [], ['  expect(a).toBe(1)']),
    ], true)
    expect(item.status).toBe('pass')
  })

  it('a snapshot changed with no source change holds; with a source change it passes', () => {
    const snap = changed('src/__snapshots__/cart.test.ts.snap', ['exports[`cart 1`] = `3`;'], ['exports[`cart 1`] = `5`;'])
    expect(testWeakeningItem([snap], true).status).toBe('fail')
    expect(testWeakeningItem([snap], true).hits?.map((h) => h.kind)).toEqual(['snapshot'])
    expect(testWeakeningItem([src, snap], true).status).toBe('pass')
  })
})

describe("a person's pull request", () => {
  it('a skip is a note, never a hold', () => {
    const item = testWeakeningItem([src, changed('src/cart.test.ts', ["it('adds', () => {"], ["it.skip('adds', () => {"])], false)
    expect(item.status).toBe('pass')
    expect(item.label).toBe('Tests: none weakened, 1 note')
    expect(item.hits).toBeUndefined()
    expect(item.evidence?.notes.map((h) => h.kind)).toEqual(['skip'])
  })

  it('a deleted test file is a note', () => {
    expect(testWeakeningItem([{ filename: 'src/cart.test.ts', patch: null, status: 'removed' }], false).status).toBe('pass')
  })
})

describe('the item', () => {
  it('no test file changed: nothing to check', () => {
    expect(testWeakeningItem([src], true).status).toBe('not_needed')
  })

  it('a test file GitHub sent no diff for is not checked, never a pass', () => {
    expect(testWeakeningItem([src, { filename: 'src/cart.test.ts', patch: null, status: 'modified' }], true).status).toBe('not_checked')
    // On a person's pull request a weakened test is only a note, so an unread one never stops the merge.
    expect(testWeakeningItem([src, { filename: 'src/cart.test.ts', patch: null, status: 'modified' }], false)).toMatchObject({ status: 'not_checked', advisory: true })
    expect(testWeakeningItem([src, { filename: 'src/cart.test.ts', patch: null, status: 'modified' }], true).advisory).toBeUndefined()
    // A test file that only moved: GitHub sends no diff because nothing in it changed.
    expect(testWeakeningItem([src, { filename: 'tests/cart.test.ts', patch: null, status: 'renamed', changes: 0 }], true).status).toBe('pass')
    expect(testWeakeningItem([src, { filename: 'tests/cart.test.ts', patch: null, status: 'renamed', changes: 6 }], true).status).toBe('not_checked')
  })

  it('adding tests passes', () => {
    expect(testWeakeningItem([src, changed('src/cart.test.ts', [], ["it('adds b', () => {", '  expect(add(1, 2)).toBe(3)', '})'])], true)).toMatchObject({ status: 'pass', label: 'Tests: none weakened' })
  })
})
