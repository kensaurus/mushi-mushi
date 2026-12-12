#!/usr/bin/env node
/**
 * FILE: scripts/unknown-knowns.mjs
 * PURPOSE: Count Mushi Mushi's own "unknown knowns": things the repo already knows are wrong and
 *          has chosen to live with (owner's review 2026-12-09, P2-11; ADR 0133 named mining them as
 *          not built yet). Advisory: it never fails a build.
 *
 *   eslintDisable    lines with `eslint-disable` (a rule switched off by hand)
 *   tsSuppress       `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`
 *   skippedTests     `it.skip(`, `test.skip(`, `describe.skip(`, `.skipIf(`, `xit(`, `xdescribe(`
 *   emptyCatch       `catch {}` / `catch (e) {}` with nothing inside, and `.catch(() => {})` or
 *                    `.catch(() => undefined)`; a `.catch(() => null)` fallback value, or a catch
 *                    with a comment saying why, is not counted
 *   todo             TODO, FIXME, HACK, XXX in code
 *   knownIssue       "known issue", "known gap", "known bug", "known limitation" in docs
 *
 * Code is every tracked .ts/.tsx/.js/.jsx/.mjs/.cjs/.mts/.cts file, docs every tracked .md/.mdx.
 * Generated and vendored files are skipped (lockfiles, *.generated.*, llms-full.txt, the console
 * changelog, dist/, public/llm-md/), and so is this script with its test (its patterns would count
 * themselves).
 *
 * The baseline is docs/execplans/unknown-knowns-baseline.json. The weekly digest workflow
 * (.github/workflows/weekly-digest.yml) runs this with --summary and writes the table and the
 * change since the baseline to the run's summary. Refresh the baseline on purpose:
 *
 *   node scripts/unknown-knowns.mjs                    table + change since the baseline
 *   node scripts/unknown-knowns.mjs --json             the counts as JSON
 *   node scripts/unknown-knowns.mjs --summary          Markdown for $GITHUB_STEP_SUMMARY
 *   node scripts/unknown-knowns.mjs --metrics          the body for POST /v1/ingest/metrics: one
 *                                                      code_health.unknown_knowns point per kind,
 *                                                      shown on the console's Code size page
 *   node scripts/unknown-knowns.mjs --write-baseline   overwrite the baseline with today's counts
 *
 * Exit code is always 0.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
export const BASELINE_PATH = 'docs/execplans/unknown-knowns-baseline.json'

export const COUNTERS = ['eslintDisable', 'tsSuppress', 'skippedTests', 'emptyCatch', 'todo', 'knownIssue']

/** What each counter means, in the table. */
const LABELS = {
  eslintDisable: 'eslint-disable',
  tsSuppress: '@ts-ignore / @ts-expect-error',
  skippedTests: 'skipped tests',
  emptyCatch: 'empty catch',
  todo: 'TODO / FIXME / HACK',
  knownIssue: '"known issue" in docs',
}

const CODE_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/
const DOC_EXT = /\.(?:md|mdx)$/
const SKIP = [
  /(^|\/)node_modules\//,
  /(^|\/)dist\//,
  /(^|\/)pnpm-lock\.yaml$/,
  /(^|\/)package-lock\.json$/,
  /\.generated\./,
  /(^|\/)llms-full\.txt$/,
  /apps\/admin\/public\/changelog\.json$/,
  /(^|\/)public\/llm-md\//,
  /\.min\.js$/,
  /^scripts\/unknown-knowns(\.test)?\.mjs$/,
]

const RE = {
  eslintDisable: /eslint-disable/g,
  tsSuppress: /@ts-(?:ignore|expect-error|nocheck)\b/g,
  skippedTests: /\b(?:it|test|describe|suite|bench)\.skip(?:If)?\(|\b(?:xit|xdescribe|xtest)\(/g,
  // A catch block holding only whitespace, or a promise handler that throws the error away.
  emptyCatch: /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}|\.catch\(\s*(?:\(\s*\w*\s*\)|\w+)\s*=>\s*(?:\{\s*\}|undefined|void 0)\s*\)/g,
  todo: /\b(?:TODO|FIXME|HACK|XXX)\b/g,
  knownIssue: /\bknown (?:issue|gap|bug|limitation)s?\b/gi,
}

function countMatches(text, re) {
  re.lastIndex = 0
  let n = 0
  while (re.exec(text)) n++
  return n
}

/** Counts for one file's text. Code and docs count different things. */
export function countText(text, kind) {
  const out = Object.fromEntries(COUNTERS.map((c) => [c, 0]))
  if (kind === 'code') {
    for (const c of ['eslintDisable', 'tsSuppress', 'skippedTests', 'emptyCatch', 'todo']) out[c] = countMatches(text, RE[c])
  } else if (kind === 'doc') {
    out.knownIssue = countMatches(text, RE.knownIssue)
  }
  return out
}

/** 'code', 'doc' or null (not counted) for a repository path. */
export function kindOf(path) {
  if (SKIP.some((re) => re.test(path))) return null
  if (CODE_EXT.test(path)) return 'code'
  if (DOC_EXT.test(path)) return 'doc'
  return null
}

/** The area a path counts under: its first two folders (apps/admin, packages/server, docs/adr …). */
export function areaOf(path) {
  const parts = path.split('/')
  return parts.length > 2 ? `${parts[0]}/${parts[1]}` : parts[0]
}

/** Totals and per-area counts over `files` ([{ path, text }]). */
export function tally(files) {
  const totals = Object.fromEntries(COUNTERS.map((c) => [c, 0]))
  const byArea = {}
  for (const { path, text } of files) {
    const kind = kindOf(path)
    if (!kind) continue
    const counts = countText(text, kind)
    const area = areaOf(path)
    for (const c of COUNTERS) {
      if (!counts[c]) continue
      totals[c] += counts[c]
      byArea[area] ??= Object.fromEntries(COUNTERS.map((k) => [k, 0]))
      byArea[area][c] += counts[c]
    }
  }
  const sortedAreas = Object.fromEntries(Object.entries(byArea).sort(([a], [b]) => a.localeCompare(b)))
  return { totals, byArea: sortedAreas }
}

/** Change since the baseline, per counter; areas that moved, largest change first. */
export function diff(current, baseline) {
  const totals = {}
  for (const c of COUNTERS) {
    const was = baseline?.totals?.[c] ?? null
    totals[c] = { now: current.totals[c], was, change: was == null ? null : current.totals[c] - was }
  }
  const areas = []
  const names = new Set([...Object.keys(current.byArea), ...Object.keys(baseline?.byArea ?? {})])
  for (const area of names) {
    for (const c of COUNTERS) {
      const now = current.byArea[area]?.[c] ?? 0
      const was = baseline?.byArea?.[area]?.[c] ?? 0
      if (now !== was) areas.push({ area, counter: c, now, was, change: now - was })
    }
  }
  areas.sort((a, b) => Math.abs(b.change) - Math.abs(a.change) || a.area.localeCompare(b.area))
  return { totals, areas }
}

function signed(n) {
  if (n == null) return 'no baseline'
  return n > 0 ? `+${n}` : String(n)
}

/** A short plain-text table, or Markdown for a step summary. */
export function render(d, { markdown = false, baselineDate = null } = {}) {
  const lines = []
  const since = baselineDate ? `since ${baselineDate}` : 'since the baseline'
  if (markdown) {
    lines.push('## Unknown knowns (advisory)', '', `Counts in the repository, and the change ${since}. Never fails the run.`, '')
    lines.push('| What | Now | Change |', '|---|---:|---:|')
    for (const c of COUNTERS) lines.push(`| ${LABELS[c]} | ${d.totals[c].now} | ${signed(d.totals[c].change)} |`)
    if (d.areas.length) {
      lines.push('', `Largest moves ${since}:`, '')
      for (const a of d.areas.slice(0, 10)) lines.push(`- \`${a.area}\` ${LABELS[a.counter]}: ${a.was} → ${a.now} (${signed(a.change)})`)
    }
  } else {
    lines.push(`Unknown knowns (advisory), change ${since}`)
    for (const c of COUNTERS) lines.push(`  ${LABELS[c].padEnd(32)} ${String(d.totals[c].now).padStart(6)}  ${signed(d.totals[c].change)}`)
    for (const a of d.areas.slice(0, 10)) lines.push(`  ${a.area}: ${LABELS[a.counter]} ${a.was} -> ${a.now} (${signed(a.change)})`)
  }
  return lines.join('\n')
}

function trackedFiles() {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 }).toString('utf8')
  return out.split('\0').filter(Boolean)
}

function readTracked() {
  const files = []
  for (const path of trackedFiles()) {
    if (!kindOf(path)) continue
    const abs = join(ROOT, path)
    if (!existsSync(abs)) continue // deleted in the working tree
    files.push({ path, text: readFileSync(abs, 'utf8') })
  }
  return files
}

/** The CI metrics ingest body: one code_health.unknown_knowns point per kind (owner's review r7 Q10). */
export function metricsBody(totals, ts = new Date().toISOString()) {
  return { metrics: COUNTERS.map((kind) => ({ metric_name: 'code_health.unknown_knowns', dimension: kind, value: totals?.[kind] ?? 0, ts })) }
}

function main(argv) {
  const current = tally(readTracked())
  if (argv.includes('--metrics')) {
    console.log(JSON.stringify(metricsBody(current.totals)))
    return
  }
  if (argv.includes('--write-baseline')) {
    const doc = { measuredOn: new Date().toISOString().slice(0, 10), ...current }
    writeFileSync(join(ROOT, BASELINE_PATH), `${JSON.stringify(doc, null, 2)}\n`)
    console.log(`unknown-knowns: baseline written to ${BASELINE_PATH}`)
    return
  }
  let baseline = null
  try {
    baseline = JSON.parse(readFileSync(join(ROOT, BASELINE_PATH), 'utf8'))
  } catch {
    baseline = null // no baseline yet: every change reads "no baseline"
  }
  const d = diff(current, baseline)
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ ...current, change: d }, null, 2))
    return
  }
  console.log(render(d, { markdown: argv.includes('--summary'), baselineDate: baseline?.measuredOn ?? null }))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (err) {
    // Advisory: say what went wrong and still exit 0.
    console.log(`unknown-knowns: could not count (${err instanceof Error ? err.message : String(err)})`)
  }
}
