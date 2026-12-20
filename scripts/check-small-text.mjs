#!/usr/bin/env node
/**
 * check-small-text (console review 2026-12-18; ADR 0147 §2): 12 px is for a unit or a caveat, and body
 * text is 14 px. Nothing measured it, so the bug page stayed at 12 px while every other check passed.
 *
 * A ratchet: per console file, how many `text-2xs` / `text-3xs` classes it uses (both are 12 px,
 * styles/theme-tokens.css). A file may never use more than scripts/small-text-baseline.json allows, and
 * a new file starts at its own count only through `--write`. When a sweep lowers a count, `--write`
 * locks the lower number in; it never raises one.
 *
 *   node scripts/check-small-text.mjs          # check (exit 1 on a rise or an unlisted file over 0)
 *   node scripts/check-small-text.mjs --write  # lower the baseline to today's counts (and add new files)
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const BASELINE_PATH = join(ROOT, 'scripts', 'small-text-baseline.json')
const SRC = join(ROOT, 'apps', 'admin', 'src')
const SMALL = /\btext-(?:2xs|3xs)\b/g

/** How many 12 px classes a source uses. Comments count too: a class in a comment is rare and cheap to fix. */
export function smallTextCount(src) {
  return (src.match(SMALL) ?? []).length
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

/** Today's counts, files with none left out, keyed by repo path with forward slashes. */
export function scanSmallText(root = ROOT) {
  const out = {}
  for (const f of walk(join(root, 'apps', 'admin', 'src'))) {
    const n = smallTextCount(readFileSync(f, 'utf8'))
    if (n > 0) out[relative(root, f).split('\\').join('/')] = n
  }
  return out
}

/** Rises over the baseline; a file the baseline does not list is allowed 0. */
export function compareSmallText(now, baseline) {
  const rises = []
  for (const [file, n] of Object.entries(now)) {
    const allowed = baseline[file] ?? 0
    if (n > allowed) rises.push({ file, now: n, allowed })
  }
  return rises
}

/** The baseline after a sweep: each count lowered to today's, never raised; new files added at their count. */
export function nextBaseline(now, baseline, { addNew = false } = {}) {
  const out = {}
  for (const [file, allowed] of Object.entries(baseline)) {
    const n = now[file] ?? 0
    if (n > 0) out[file] = Math.min(allowed, n)
  }
  if (addNew) for (const [file, n] of Object.entries(now)) if (!(file in baseline)) out[file] = n
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)))
}

const total = (o) => Object.values(o).reduce((a, b) => a + b, 0)

/** The stored baseline, or null when there is none yet. Any other read error is thrown. */
function readBaseline(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (err) {
    if (err && err.code === 'ENOENT') return null
    throw err
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const now = scanSmallText()
  // One read, no exists-then-read race: a missing baseline is the first write.
  const stored = readBaseline(BASELINE_PATH)
  const baseline = stored ?? {}
  if (process.argv.includes('--write')) {
    const next = nextBaseline(now, baseline, { addNew: stored === null })
    writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, 2)}\n`)
    console.log(`check-small-text: ${relative(ROOT, BASELINE_PATH)} written, ${total(next)} 12 px classes in ${Object.keys(next).length} files.`)
    process.exit(0)
  }
  const rises = compareSmallText(now, baseline)
  for (const r of rises) console.error(`✗ ${r.file}: ${r.now} text-2xs/text-3xs, allowed ${r.allowed}. Body text is 14 px (text-xs); 12 px is for a unit or a caveat (ADR 0147).`)
  const lower = Object.entries(baseline).filter(([f, n]) => (now[f] ?? 0) < n).length
  if (lower) console.log(`note: ${lower} file(s) now use fewer 12 px classes than the baseline. Run node scripts/check-small-text.mjs --write to lock it in.`)
  if (rises.length) process.exit(1)
  console.log(`✅ check-small-text: ${total(now)} 12 px classes in ${Object.keys(now).length} console files, none over the baseline (${total(baseline)}).`)
}
