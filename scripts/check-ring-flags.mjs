#!/usr/bin/env node
/**
 * check-ring-flags.mjs
 *
 * Release flags (ADR 0122) are release toggles: they live days, not months.
 * Each entry in _shared/rollout-flags.ts names the date it was added and the
 * date it is removed by (at most 30 days later). This check fails once a
 * flag is past its removeBy date, so flag debt shows up in CI instead of
 * piling up as dead branches (Fowler, "Feature Toggles": release toggles
 * should live a week or two).
 *
 * A feature that stays with the operators (_shared/operator-flags.ts, ADR 0122
 * amendment 2026-12-24) has no date. This check only asks that each entry says
 * why it stays and what would open it, that no name is on both lists, and that the
 * public docs say what it does (a self-hosted install can turn it on).
 *
 * Usage: node scripts/check-ring-flags.mjs [--today YYYY-MM-DD]
 * Exit 0 = every flag is well formed and in date. Exit 1 = otherwise.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
export const FLAGS_FILE = 'packages/server/supabase/functions/_shared/rollout-flags.ts'
export const OPERATOR_FILE = 'packages/server/supabase/functions/_shared/operator-flags.ts'
export const OPERATOR_DOC = 'apps/docs/content/admin/safety-stops.mdx'
const MAX_DAYS = 30
const DAY = 86_400_000

/** The flags in the file's text: [{ name, stage, added, removeBy }]. */
export function parseFlags(text) {
  const body = text.slice(text.indexOf('RELEASE_FLAGS'))
  const out = []
  const re = /\{\s*name:\s*'([^']+)'[\s\S]*?stage:\s*'([^']+)'[\s\S]*?added:\s*'([^']+)'[\s\S]*?removeBy:\s*'([^']+)'[\s\S]*?\}/g
  for (const m of body.matchAll(re)) out.push({ name: m[1], stage: m[2], added: m[3], removeBy: m[4] })
  return out
}

/** How many entries a list has, counted on its own: a parser that misses one must not read as fewer flags. */
export function entryCount(text, list) {
  return (text.slice(text.indexOf(`export const ${list}`)).match(/^ {4}name: /gm) ?? []).length
}

/** The operators' features in the file's text: [{ name, why, opensWhen }]. */
export function parseOperatorFlags(text) {
  const body = text.slice(text.indexOf('export const OPERATOR_FLAGS'))
  const field = (entry, key) => {
    const m = new RegExp(`^ {4}${key}: (?:'((?:[^'\\\\]|\\\\.)*)'|"((?:[^"\\\\]|\\\\.)*)"),$`, 'm').exec(entry)
    return m ? (m[1] ?? m[2]) : ''
  }
  return [...body.matchAll(/^ {2}\{\n([\s\S]*?)^ {2}\},$/gm)].map((m) => ({ name: field(m[1], 'name'), why: field(m[1], 'why'), opensWhen: field(m[1], 'opensWhen') }))
}

/** Problems with the operators' list, or []. */
export function operatorProblems(operators, releaseNames) {
  const problems = []
  const seen = new Set()
  for (const f of operators) {
    if (!/^[a-z][a-z0-9_]{2,59}$/.test(f.name)) problems.push(`${f.name || '(no name)'}: name must be lower snake case`)
    if (seen.has(f.name)) problems.push(`${f.name}: listed twice in the operators' list`)
    seen.add(f.name)
    if (releaseNames.includes(f.name)) problems.push(`${f.name}: on both lists. A flag either has an end date or stays with the operators.`)
    if (f.why.trim().length < 20) problems.push(`${f.name}: say why it stays with the operators (why)`)
    if (f.opensWhen.trim().length < 20) problems.push(`${f.name}: say what would open it to everyone (opensWhen)`)
  }
  return problems
}

/** Differences between the operators' list and the rows (| `name` | …) that explain it in the docs, or []. */
export function docProblems(operators, doc) {
  const rows = [...doc.matchAll(/^\| `([a-z][a-z0-9_]+)` \|/gm)].map((m) => m[1])
  const names = operators.map((f) => f.name)
  return [
    ...names.filter((n) => rows.filter((r) => r === n).length !== 1).map((n) => `${n}: needs one row in ${OPERATOR_DOC} that says what it does, on and off`),
    ...rows.filter((r) => !names.includes(r)).map((r) => `${r}: ${OPERATOR_DOC} explains it, but it is not on the operators' list any more`),
  ]
}

/** Problems with the flags on `today` (YYYY-MM-DD), or []. */
export function flagProblems(flags, today) {
  const problems = []
  const seen = new Set()
  const t = Date.parse(`${today}T00:00:00Z`)
  for (const f of flags) {
    if (!/^[a-z][a-z0-9_]{2,59}$/.test(f.name)) problems.push(`${f.name}: name must be lower snake case`)
    if (seen.has(f.name)) problems.push(`${f.name}: listed twice`)
    seen.add(f.name)
    if (!['off', 'ring0', 'everyone'].includes(f.stage)) problems.push(`${f.name}: stage must be off, ring0 or everyone`)
    const added = Date.parse(`${f.added}T00:00:00Z`)
    const by = Date.parse(`${f.removeBy}T00:00:00Z`)
    if (!Number.isFinite(added) || !Number.isFinite(by)) {
      problems.push(`${f.name}: added and removeBy must be YYYY-MM-DD`)
      continue
    }
    if ((by - added) / DAY > MAX_DAYS) problems.push(`${f.name}: removeBy is more than ${MAX_DAYS} days after added`)
    if (by < t) problems.push(`${f.name}: overdue since ${f.removeBy}. Move it to everyone and delete the flag and its old branch, or delete it, or, if it is not proven yet, move it to the operators' list (operator-flags.ts) with the reason.`)
  }
  return problems
}

function main() {
  const i = process.argv.indexOf('--today')
  const today = i > 0 ? process.argv[i + 1] : new Date().toISOString().slice(0, 10)
  // Windows checkouts can have CRLF; the parsers read LF.
  const read = (f) => readFileSync(join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
  const flagsText = read(FLAGS_FILE)
  const operatorText = read(OPERATOR_FILE)
  const flags = parseFlags(flagsText)
  const operators = parseOperatorFlags(operatorText)
  const problems = [...flagProblems(flags, today), ...operatorProblems(operators, flags.map((f) => f.name)), ...docProblems(operators, read(OPERATOR_DOC))]
  if (flags.length !== entryCount(flagsText, 'RELEASE_FLAGS')) problems.push(`${FLAGS_FILE}: an entry is not in the shape this check reads`)
  if (operators.length !== entryCount(operatorText, 'OPERATOR_FLAGS')) problems.push(`${OPERATOR_FILE}: an entry is not in the shape this check reads`)
  if (problems.length) {
    console.error('check-ring-flags: release flags need attention (ADR 0122):')
    for (const p of problems) console.error(`  - ${p}`)
    process.exit(1)
  }
  console.log(`check-ring-flags: ${flags.length} release flag(s), all in date; ${operators.length} feature(s) stay with the operators.`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
