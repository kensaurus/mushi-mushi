#!/usr/bin/env node
/**
 * FILE: scripts/check-promise-map.mjs
 * PURPOSE: Keep the experience promise (ADR 0131) load-bearing. Fails when:
 *   - docs/experience/promise-map.md lacks a section for N1..N7, or a section has no Rule, Check
 *     or Metric line ("a promise that cannot be checked is not a promise");
 *   - the map cites a file path (in backticks) that does not exist, or an ADR number with no file;
 *   - an ADR numbered 0131 or later has no `Serves promise:` line.
 *
 * WHY: by 2026-12-08 there were 130 ADRs and ~40 guards with nothing saying what they were for,
 * so each page answered its own question and the same breakage (a "fixed" that was not live, one
 * count worked out four ways) kept reappearing. The map ties each guard to a promise; this check
 * stops the map rotting into a list of files that moved.
 *
 * Run: node scripts/check-promise-map.mjs   (part of `pnpm check:narrative`)
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
export const PROMISES = ['N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'N7']
export const REQUIRED_FIELDS = ['Rule', 'Check', 'Metric']
/** ADRs from this number on must name the promise they serve. */
export const FIRST_ADR_WITH_PROMISE = 131

/** Split the map into { N1: text, ... } by its `## N#` headings. */
export function sections(markdown) {
  const out = {}
  const parts = markdown.split(/^## /m).slice(1)
  for (const part of parts) {
    const id = part.slice(0, 2)
    if (/^N\d$/.test(id)) out[id] = part
  }
  return out
}

/** Backticked tokens that look like repository paths (contain a slash and a file extension). */
export function citedPaths(text) {
  const out = new Set()
  for (const m of text.matchAll(/`([^`\s]+)`/g)) {
    const t = m[1]
    if (t.includes('/') && /\.[a-z]{1,5}$/i.test(t) && !t.includes('*') && !t.startsWith('http')) out.add(t)
  }
  return [...out]
}

/** ADR numbers cited as "ADR 0123". */
export function citedAdrs(text) {
  return [...new Set([...text.matchAll(/\bADR (\d{4})\b/g)].map((m) => m[1]))]
}

/** All problems for a map text, a set of existing paths and ADR files. */
export function checkPromiseMap({ map, pathExists, adrFiles }) {
  const problems = []
  const secs = sections(map)
  for (const n of PROMISES) {
    const s = secs[n]
    if (!s) { problems.push(`promise-map.md: no "## ${n} ..." section`); continue }
    for (const f of REQUIRED_FIELDS) {
      // [ \t]* not \s*: \s would cross the newline and let an empty line borrow the next one's text.
      const line = s.match(new RegExp(`^- \\*\\*${f}:\\*\\*[ \\t]*(.*)$`, 'm'))
      if (!line || line[1].trim().length < 10) problems.push(`promise-map.md ${n}: missing or empty **${f}:** line`)
    }
  }
  for (const p of citedPaths(map)) if (!pathExists(p)) problems.push(`promise-map.md cites \`${p}\`, which does not exist`)
  const numbers = new Set(adrFiles.map((f) => f.slice(0, 4)))
  for (const n of citedAdrs(map)) if (!numbers.has(n)) problems.push(`promise-map.md cites ADR ${n}, which has no file in docs/adr`)
  return problems
}

/** ADR files from FIRST_ADR_WITH_PROMISE on that do not say which promise they serve. */
export function adrsWithoutPromise(adrFiles, read) {
  return adrFiles
    .filter((f) => /^\d{4}-.+\.md$/.test(f) && Number(f.slice(0, 4)) >= FIRST_ADR_WITH_PROMISE)
    .filter((f) => !/^Serves promise:\s*\S/m.test(read(f)))
    .map((f) => `docs/adr/${f}: add a "Serves promise: N#" line under the Status/Date lines (ADR 0131)`)
}

function main() {
  const adrDir = join(ROOT, 'docs', 'adr')
  const adrFiles = readdirSync(adrDir).filter((f) => /^\d{4}-.+\.md$/.test(f))
  const map = readFileSync(join(ROOT, 'docs', 'experience', 'promise-map.md'), 'utf8')
  const problems = [
    ...checkPromiseMap({ map, pathExists: (p) => existsSync(join(ROOT, p)), adrFiles }),
    ...adrsWithoutPromise(adrFiles, (f) => readFileSync(join(adrDir, f), 'utf8')),
  ]
  if (problems.length) {
    console.error(`check-promise-map: ${problems.length} problem(s)`)
    for (const p of problems) console.error(`  - ${p}`)
    process.exit(1)
  }
  console.log(`check-promise-map: ok (${PROMISES.length} promises, ${citedPaths(map).length} files, ${citedAdrs(map).length} ADRs cited)`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
