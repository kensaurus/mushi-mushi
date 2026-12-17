#!/usr/bin/env node
/**
 * One fact, one place (promise N4 "displays agree with each other"; owner's console audit
 * 2026-12-16). A number the console shows on two or more pages is a registered fact in
 * apps/admin/src/lib/facts.ts, with one compute function from the one server field it rests on.
 *
 *   node scripts/check-facts-registry.mjs
 *
 * 1. Every console file that reads a fact's server field also calls that fact's compute function,
 *    so it cannot word or derive the number its own way (the old Fixes strip's own ratio of the
 *    same two counts). Files that only declare the field's type, or derive
 *    a different figure from it, are listed in READS_ALLOWED with a reason.
 * 2. A fact's wording functions (lib/facts.ts `*Words`) are defined nowhere else (the old Sign-offs
 *    said the reading time its own way: its own atLeastWords over count × 10).
 * 3. Every fact in the registry is listed here, by its field or as checked elsewhere, so a new fact
 *    decides how it is guarded. Each compute named here exists in facts.ts.
 *
 * What it cannot see: a number shown on two pages that was never registered (single-page numbers
 * are listed in lib/metricRegistry.test.ts), or a fact's number derived from other fields
 * (count × 10) and worded with the registry's own words; for registered facts the cross-page render
 * test (lib/facts.crossPage.test.tsx) catches that, since every page must show the same value.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = 'apps/admin/src'
const FACTS_FILE = `${SRC}/lib/facts.ts`

/** Each fact read from a distinct server field: the field, and the compute a reader must call. */
export const FACT_FIELDS = {
  'held.read_least_minutes': { field: /\bhighUnreadLeastMinutes\b/, compute: ['heldReadLeast'] },
  'held.shipped_unsigned_30d': { field: /\bheld_shipped_without_person\b/, compute: ['heldShippedUnsigned', 'METRIC_FACT', "FACTS['held.shipped_unsigned_30d']"] },
  'fixes.shipped_no_decision_30d': { field: /\bnoDecision\b/, compute: ['shippedNoDecision'] },
  'fixes.shipped_before_read_30d': { field: /\bshippedUnread\b/, compute: ['shippedBeforeRead'] },
  'supervision.debt_minutes': { field: /\bdebt\??\.minutes\b/, compute: ['supervisionDebt'] },
  'supervision.week_minutes': { field: /\b(?:usedMinutes|forNewMinutes)\b/, compute: ['weekReading'] },
}

/** Facts whose field name is too common to find by text; the cross-page render test holds them. */
export const CHECKED_ELSEWHERE = {
  'held.shipped_past_hold_30d': 'HeldCounts.shipped: "shipped" is a common word; facts.crossPage.test.tsx renders every page that shows it',
  'held.not_read_since_ship_30d': 'HeldCounts.unreviewed: a common word; facts.crossPage.test.tsx renders every page that shows it',
}

/** Files that read a fact's field without showing the fact, and why. */
export const READS_ALLOWED = {
  [`${SRC}/lib/heldCounts.ts`]: "the server answer's type and its fallback; it shows nothing",
  [`${SRC}/lib/attention.ts`]: "the attention summary's type, and the pace sentence (weeks to clear the pile), a different figure from the minutes",
  [`${SRC}/lib/promiseTiles.ts`]: "names the metric id for its target (none) and its promise group; the value is worded through promiseHealth's metricFact",
}

function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n)
    if (statSync(p).isDirectory()) return n === '__tests__' ? [] : walk(p)
    return /\.(ts|tsx)$/.test(n) && !/\.(test|spec)\./.test(n) && !n.endsWith('.d.ts') ? [p] : []
  })
}

/** Every problem, as lines. `read(rel)` and `files` let a test swap in other sources. */
export function factsRegistryProblems(read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8'), files = null) {
  const problems = []
  const registry = read(FACTS_FILE)
  const ids = [...(/export type FactId =([\s\S]*?)\n\n/.exec(registry)?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1])
  for (const id of ids) {
    if (!(id in FACT_FIELDS) && !(id in CHECKED_ELSEWHERE)) problems.push(`${FACTS_FILE}: fact ${id} is not listed in scripts/check-facts-registry.mjs; give its field and compute, or say where it is checked`)
  }
  for (const [id, { compute }] of Object.entries(FACT_FIELDS)) {
    if (!ids.includes(id)) problems.push(`scripts/check-facts-registry.mjs: ${id} is not a fact in ${FACTS_FILE}; remove it`)
    const fn = compute[0]
    if (!/^[A-Z]/.test(fn) && !new RegExp(`export function ${fn}\\b`).test(registry)) problems.push(`${FACTS_FILE}: compute ${fn} for ${id} is gone`)
  }
  // The one wording: facts.ts's word functions (atLeastWords, factWords) are defined nowhere else, so
  // a page cannot say a fact its own way (the old Sign-offs said "at least N, at 10 minutes or more
  // each" with its own atLeastWords over count × 10).
  const wordFns = [...registry.matchAll(/export function (\w+Words)\b/g)].map((m) => m[1])
  const list = files ?? walk(path.join(ROOT, SRC)).map((f) => path.relative(ROOT, f).replace(/\\/g, '/'))
  for (const rel of list) {
    if (rel === FACTS_FILE || rel in READS_ALLOWED) continue
    const src = read(rel)
    for (const fn of wordFns) {
      if (new RegExp(`(?:function\\s+${fn}\\b|\\b(?:const|let)\\s+${fn}\\s*=)`).test(src)) problems.push(`${rel}: defines its own ${fn}; a fact is worded only by lib/facts.ts (import it from there)`)
    }
    for (const [id, { field, compute }] of Object.entries(FACT_FIELDS)) {
      if (!field.test(src)) continue
      if (!compute.some((c) => src.includes(c))) problems.push(`${rel}: reads the field of fact ${id} without ${compute[0]}() from lib/facts.ts; show it through the registry (factWords/factAttrs), or list the file in READS_ALLOWED with why`)
    }
  }
  return problems
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problems = factsRegistryProblems()
  if (problems.length) {
    console.error(`Facts registry: ${problems.length} problem(s).\n${problems.map((p) => `  - ${p}`).join('\n')}`)
    process.exit(1)
  }
  console.log(`Facts registry check passed: ${Object.keys(FACT_FIELDS).length} facts read only through their compute, ${Object.keys(CHECKED_ELSEWHERE).length} held by the cross-page test.`)
}
