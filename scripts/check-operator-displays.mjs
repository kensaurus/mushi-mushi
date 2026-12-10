#!/usr/bin/env node
/**
 * Review r7 S1 (2026-12-11, the lead, on the owner's delegation): Mushi Mushi's own displays get
 * the rules its user-facing words already had. Every review round found a new false status on an
 * operator page (Home, Judge, Promise health, Supervision, Fixes). Two rules here, read from the
 * source; the third (a count from an unread value shows "Not measured" / "Not checked", never 0 or
 * 0%) is a render contract, apps/admin/src/design-system/operatorDisplays.test.tsx.
 *
 *   fixed-word   No string the server writes for an operator page says "Fixed" (or 修正済み /
 *                直りました): ADR 0139, below E4 a done bug is Live. The console's own strings are
 *                scanned by apps/admin/src/lib/doneWords.test.ts; this covers the server modules
 *                whose text those pages show as is (OPERATOR_SERVER_FILES).
 *   undo-rule    One state source per bug: whether a shipped fix still stands is
 *                fix-report-truth.ts isFixUndone. A reopen or regression time compared with a
 *                ship time anywhere else is a second rule that can disagree with it. Each one
 *                left is in KNOWN with its owner's plan; a new one fails.
 *
 * Run: pnpm check:operator-displays. check-operator-displays.test.mjs keeps it honest.
 */

import { existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lineAt, posix, read } from './ia-guards-lib.mjs'

const FN = 'packages/server/supabase/functions'

/** Server modules whose sentences an operator page shows as is. */
export const OPERATOR_SERVER_FILES = [
  // Home
  `${FN}/_shared/project-home.ts`,
  `${FN}/_shared/owner-gates.ts`,
  `${FN}/api/routes/project-home.ts`,
  // Judge and Promise health
  `${FN}/_shared/judge-agreement.ts`,
  `${FN}/_shared/judge-breakdown.ts`,
  `${FN}/_shared/judge-review.ts`,
  `${FN}/api/routes/judge.ts`,
  `${FN}/_shared/promise-health.ts`,
  `${FN}/_shared/promise-health-db.ts`,
  `${FN}/api/routes/promise-health.ts`,
  // Supervision
  `${FN}/_shared/fix-supervision.ts`,
  // Fixes, Shipped past a hold, the bug state the queue shows
  `${FN}/_shared/fix-queue.ts`,
  `${FN}/_shared/fix-queue-load.ts`,
  `${FN}/_shared/fix-queue-stops.ts`,
  `${FN}/_shared/hold-decisions-db.ts`,
  `${FN}/_shared/fold-holds.ts`,
  `${FN}/_shared/bug-state.ts`,
  `${FN}/_shared/pipeline-view.ts`,
  `${FN}/api/routes/held-fixes.ts`,
]

/** Server strings that say "Fixed" and are not a bug's state, each with why. None yet. */
export const FIXED_ALLOWED = []

/** The one rule for "the fix no longer stands". */
const UNDO_RULE_HOME = `${FN}/_shared/fix-report-truth.ts`
/** Where a second rule could live: the server's shared modules and routes, and the console. */
const UNDO_ROOTS = [`${FN}/_shared`, `${FN}/api/routes`, 'apps/admin/src']

/**
 * Second "came back after it shipped" rules found when this guard landed (2026-12-11). A file's
 * count may only go down; each names its owner's plan. A new file or a higher count fails.
 */
export const UNDO_KNOWN = new Map([
  [`${FN}/_shared/fix-verify.ts`, { count: 1, reason: 'reportReopenedSince: `reopened_at > mergedAt` and no regressed_at, where isFixUndone uses `<=` and regressions; the verifier should call isFixUndone' }],
  [`${FN}/_shared/hold-decisions-db.ts`, { count: 1, reason: 'Shipped past a hold "came back": reopen or regression after shipped_at (`>`), no `status = reopened` fallback; should call isFixUndone with the report' }],
  [`${FN}/_shared/bug-guards-ship.ts`, { count: 1, reason: 'mergedFixOf drops a merged-fix marker older than `regressed.at` in custom_metadata: a finding marker, not a fix attempt; keep, or move the rule into fix-report-truth.ts' }],
])

/** Code with comments removed (block, and `//` at a line start or after a space). Lines are kept. */
function code(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|\s)\/\/.*$/gm, '$1')
}

const LITERALS = /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g
const CLAIM = /\bFixed\b|修正済み|直りました/

/** String literals in `src` that claim a fix: { line, text }. */
export function fixedClaims(src) {
  const body = code(src)
  return [...body.matchAll(LITERALS)].filter((m) => CLAIM.test(m[0])).map((m) => ({ line: lineAt(body, m.index), text: m[0] }))
}

/** A reopen, regression or "came back" time, optionally inside Date.parse(…), next to a comparison. */
const TIME = String.raw`(?:[\w$]+\??\.)*(?:reopened_?[aA]t|regressed_?[aA]t|[cC]ameBackAt)`
const COMPARED = new RegExp(String.raw`(?:(?:Date\.parse\(\s*)?${TIME}\)?\s+[<>]=?\s)|(?:\s[<>]=?\s+(?:Date\.parse\(\s*)?${TIME}\b)`, 'g')

/** Lines in `src` that compare a reopen / regression time (a second undo rule). */
export function undoComparisons(src) {
  const body = code(src)
  const lines = new Set()
  for (const m of body.matchAll(COMPARED)) lines.add(lineAt(body, m.index))
  return [...lines].sort((a, b) => a - b)
}

function sourceFiles(root, dir) {
  const out = []
  if (!existsSync(join(root, dir))) return out
  for (const name of readdirSync(join(root, dir))) {
    const rel = posix(join(dir, name))
    if (statSync(join(root, rel)).isDirectory()) out.push(...sourceFiles(root, rel))
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts')) out.push(rel)
  }
  return out
}

export function checkOperatorDisplays(root, { files = OPERATOR_SERVER_FILES, allowed = FIXED_ALLOWED, known = UNDO_KNOWN, roots = UNDO_ROOTS } = {}) {
  const missing = files.filter((f) => !existsSync(join(root, f)))
  const fixed = []
  for (const f of files.filter((x) => !missing.includes(x))) {
    for (const hit of fixedClaims(read(root, f))) {
      if (allowed.some((a) => a.file === f && hit.text.includes(a.text))) continue
      fixed.push(`${f}:${hit.line} ${hit.text}`)
    }
  }
  const undo = new Map()
  for (const f of roots.flatMap((r) => sourceFiles(root, r))) {
    if (f === UNDO_RULE_HOME) continue
    const lines = undoComparisons(read(root, f))
    if (lines.length) undo.set(f, lines)
  }
  const violations = [...undo].filter(([f, lines]) => lines.length > (known.get(f)?.count ?? 0)).flatMap(([f, lines]) => lines.map((l) => `${f}:${l}`))
  const stale = [...known].filter(([f, k]) => (undo.get(f)?.length ?? 0) < k.count).map(([f]) => f)
  return { missing, fixed, undo, violations, stale }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const r = checkOperatorDisplays(root)
  for (const f of r.missing) console.error(`✗ ${f}: listed in OPERATOR_SERVER_FILES but gone. Remove or rename it there.`)
  for (const f of r.fixed) console.error(`✗ fixed-word: ${f}. Below E4 a done bug is Live (ADR 0139); say Live or Confirmed.`)
  for (const v of r.violations) console.error(`✗ undo-rule: ${v} compares a reopen or regression time itself. Call isFixUndone (fix-report-truth.ts).`)
  for (const f of r.stale) console.error(`✗ ${f}: fewer second undo rules than UNDO_KNOWN allows. Lower or remove its line.`)
  if (r.missing.length || r.fixed.length || r.violations.length || r.stale.length) process.exit(1)
  console.log(`✅ check-operator-displays: no "Fixed" in ${OPERATOR_SERVER_FILES.length} server files operator pages show; no new undo rule outside fix-report-truth.ts (${UNDO_KNOWN.size} known, each with its plan).`)
}
