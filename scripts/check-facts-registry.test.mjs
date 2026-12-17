// Tests for scripts/check-facts-registry.mjs: the tree passes, and the check fails on the console
// code as it was before the registry (master before #1517) and on a new fact nobody listed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { factsRegistryProblems } from './check-facts-registry.mjs'

const root = new URL('../', import.meta.url)
const real = (rel) => readFileSync(new URL(rel, root), 'utf8')
const swap = (files) => (rel) => (rel in files ? files[rel] : real(rel))
const STRIP = 'apps/admin/src/components/fixes/FixSupervisionStrip.tsx'

test('the tree passes', () => {
  assert.deepEqual(factsRegistryProblems(), [])
})

// FixSupervisionStrip.tsx before the registry: Fixes worded "shipped before a person read it" and
// "shipped with no decision" with its own ratio, beside Home's differently-named look-alikes.
const OLD_STRIP = `
export function FixSupervisionStrip({ data }: { data: FixSupervision | null | undefined }) {
  if (!data) return null
  return (
    <dl>
      <dd data-testid="fix-supervision-unread">{ratio(data.shippedUnread, data.shipped, 'danger', 'Shipped without a person reading the diff first')}</dd>
      {data.noDecision !== undefined && (
        <dd data-testid="fix-supervision-no-decision">{ratio(data.noDecision, data.shipped, 'warn', 'Shipped with no merge or fold decision recorded')}</dd>
      )}
    </dl>
  )
}
`

test('fails on the Fixes strip before the registry: both of its numbers read their own way', () => {
  const problems = factsRegistryProblems(swap({ [STRIP]: OLD_STRIP }), [STRIP])
  assert.ok(problems.some((p) => p.includes('fact fixes.shipped_before_read_30d without shippedBeforeRead()')), problems.join('\n'))
  assert.ok(problems.some((p) => p.includes('fact fixes.shipped_no_decision_30d without shippedNoDecision()')), problems.join('\n'))
})

test("fails on Home's old reading time (its own words from the server field)", () => {
  const home = "export function readingTime(c) { return `≥${Math.round(c.highUnreadLeastMinutes / 60)} h` }\n"
  const rel = 'apps/admin/src/components/home/SignOffHero.tsx'
  const problems = factsRegistryProblems(swap({ [rel]: home }), [rel])
  assert.ok(problems.some((p) => p.includes('fact held.read_least_minutes without heldReadLeast()')), problems.join('\n'))
})

test('fails when a fact is added to the registry and not listed here', () => {
  const facts = real('apps/admin/src/lib/facts.ts').replace("  | 'supervision.week_minutes'\n", "  | 'supervision.week_minutes'\n  | 'held.came_back_30d'\n")
  const problems = factsRegistryProblems(swap({ 'apps/admin/src/lib/facts.ts': facts }), [])
  assert.ok(problems.some((p) => p.includes('fact held.came_back_30d is not listed')), problems.join('\n'))
})
