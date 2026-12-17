// Tests for scripts/check-facts-registry.mjs: the tree passes, and the check fails on the console
// files as they were before the registry (master before #1517, saved in __fixtures__/before-guards)
// and on a new fact nobody listed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { factsRegistryProblems } from './check-facts-registry.mjs'

const root = new URL('../', import.meta.url)
const real = (rel) => readFileSync(new URL(rel, root), 'utf8')
const before = (name) => readFileSync(new URL(`__fixtures__/before-guards/${name}`, import.meta.url), 'utf8')
const swap = (files) => (rel) => (rel in files ? files[rel] : real(rel))

const STRIP = 'apps/admin/src/components/fixes/FixSupervisionStrip.tsx'
const SIGNOFFS = 'apps/admin/src/lib/signOffs.ts'
const HERO = 'apps/admin/src/components/home/SignOffHero.tsx'

test('the tree passes', () => {
  assert.deepEqual(factsRegistryProblems(), [])
})

test('fails on the Fixes strip before the registry: both of its numbers read their own way', () => {
  const problems = factsRegistryProblems(swap({ [STRIP]: before('admin-FixSupervisionStrip.tsx.txt') }), [STRIP])
  assert.ok(problems.some((p) => p.includes('fact fixes.shipped_before_read_30d without shippedBeforeRead()')), problems.join('\n'))
  assert.ok(problems.some((p) => p.includes('fact fixes.shipped_no_decision_30d without shippedNoDecision()')), problems.join('\n'))
})

test("fails on Sign-offs before the registry: it worded the reading time itself (count × 10)", () => {
  const problems = factsRegistryProblems(swap({ [SIGNOFFS]: before('admin-signOffs.ts.txt'), [HERO]: before('admin-SignOffHero.tsx.txt') }), [SIGNOFFS, HERO])
  assert.ok(problems.some((p) => p.startsWith(`${SIGNOFFS}: defines its own atLeastWords`)), problems.join('\n'))
})

test('fails when a fact is added to the registry and not listed here', () => {
  const facts = real('apps/admin/src/lib/facts.ts').replace("  | 'supervision.week_minutes'\n", "  | 'supervision.week_minutes'\n  | 'held.came_back_30d'\n")
  const problems = factsRegistryProblems(swap({ 'apps/admin/src/lib/facts.ts': facts }), [])
  assert.ok(problems.some((p) => p.includes('fact held.came_back_30d is not listed')), problems.join('\n'))
})
