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
 * Usage: node scripts/check-ring-flags.mjs [--today YYYY-MM-DD]
 * Exit 0 = every flag is well formed and in date. Exit 1 = otherwise.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
export const FLAGS_FILE = 'packages/server/supabase/functions/_shared/rollout-flags.ts'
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
    if (by < t) problems.push(`${f.name}: overdue since ${f.removeBy}. Move it to everyone and delete the flag and its old branch, or pull it (stage off) and delete it.`)
  }
  return problems
}

function main() {
  const i = process.argv.indexOf('--today')
  const today = i > 0 ? process.argv[i + 1] : new Date().toISOString().slice(0, 10)
  const flags = parseFlags(readFileSync(join(ROOT, FLAGS_FILE), 'utf8'))
  const problems = flagProblems(flags, today)
  if (problems.length) {
    console.error('check-ring-flags: release flags need attention (ADR 0122):')
    for (const p of problems) console.error(`  - ${p}`)
    process.exit(1)
  }
  console.log(`check-ring-flags: ${flags.length} release flag(s), all in date.`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
