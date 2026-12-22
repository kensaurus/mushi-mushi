#!/usr/bin/env node
/**
 * The comparison table on the two front-door READMEs, written from the checked facts in
 * apps/docs/content/compare/_facts.ts (README_COMPARISON). Nobody types a competitor fact into a README.
 *
 *   pnpm gen:readme-comparison
 *   pnpm check:readme-comparison   # part of check:narrative
 *
 * The check also keeps both pages readable: a line budget, alt text on every image, and a ?src= tag on
 * every link to our own site so clicks from GitHub and npm can be told apart.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createJiti } from 'jiti'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const START = '<!-- comparison:start (generated: pnpm gen:readme-comparison) -->'
const END = '<!-- comparison:end -->'
const DOCS = 'https://kensaur.us/mushi-mushi/docs'

export const PAGES = [
  { file: 'README.md', src: 'github-readme', maxLines: 180, maxBytes: 16_384 },
  { file: 'packages/launcher/README.md', src: 'npm-readme', maxLines: 120, maxBytes: 16_384 },
]

/** Cells whose numbers are not in the fact they rest on. */
export function unsupportedNumbers(comparison) {
  const problems = []
  for (const row of comparison.rows) {
    if (row.cells.length !== comparison.columns.length) problems.push(`"${row.label}" has ${row.cells.length} cells for ${comparison.columns.length} columns`)
    row.cells.forEach((cell, i) => {
      const known = new Set(cell.basis.match(/\d+(?:[.,]\d+)*k?/gi) ?? [])
      for (const n of cell.text.match(/\d+(?:[.,]\d+)*k?/gi) ?? []) {
        if (!known.has(n)) problems.push(`"${row.label}" / ${comparison.columns[i]}: ${n} is not in the checked fact`)
      }
    })
  }
  return problems
}

export function renderComparison(comparison, dates, src) {
  const line = (cells) => `| ${cells.join(' | ')} |`
  return [
    START,
    line(['', ...comparison.columns]),
    line(Array(comparison.columns.length + 1).fill('---')),
    ...comparison.rows.map((r) => line([`**${r.label}**`, ...r.cells.map((c) => c.text)])),
    '',
    `Pick another tool when it fits better: ${comparison.pickInstead.map((p) => `[${p.name}](${DOCS}${p.path}?src=${src}) if ${p.when}`).join('; ')}.`,
    '',
    `<sub>Facts checked ${dates.main} (Sentry: ${dates.sentry}; Marker.io, BugHerd and Userback: ${dates.agency}) on each vendor's own pages. Every source is on the [comparison pages](${DOCS}/compare?src=${src}).</sub>`,
    END,
  ].join('\n')
}

export function pageProblems(text, page) {
  const problems = []
  const lines = text.trimEnd().split('\n').length
  if (lines > page.maxLines) problems.push(`${lines} lines (limit ${page.maxLines})`)
  if (Buffer.byteLength(text) > page.maxBytes) problems.push(`${Buffer.byteLength(text)} bytes (limit ${page.maxBytes})`)
  for (const [img] of text.matchAll(/<img\b[^>]*>/g)) if (!/\balt="[^"]+"/.test(img)) problems.push(`image without alt text: ${img.slice(0, 90)}`)
  for (const m of text.matchAll(/!\[\]\(([^)]+)\)/g)) problems.push(`image without alt text: ${m[1]}`)
  for (const [url] of text.matchAll(/https:\/\/kensaur\.us\/mushi-mushi\/(?!hosted-mcp)[^\s)"'<>]*/g)) {
    if (!url.includes(`src=${page.src}`)) problems.push(`link without ?src=${page.src}: ${url}`)
  }
  return problems
}

function withTable(text, table, file) {
  const a = text.indexOf(START)
  const b = text.indexOf(END)
  if (a < 0 || b < a) throw new Error(`${file}: comparison markers are missing`)
  return text.slice(0, a) + table + text.slice(b + END.length)
}

async function main() {
  const check = process.argv.includes('--check')
  const facts = await createJiti(import.meta.url).import(path.join(ROOT, 'apps/docs/content/compare/_facts.ts'))
  const problems = unsupportedNumbers(facts.README_COMPARISON)
  for (const page of PAGES) {
    const full = path.join(ROOT, page.file)
    const before = readFileSync(full, 'utf8').replace(/\r\n/g, '\n')
    const table = renderComparison(facts.README_COMPARISON, { main: facts.FACTS_REVIEWED_AT, sentry: facts.SENTRY_FACTS_REVIEWED_AT, agency: facts.AGENCY_FACTS_REVIEWED_AT }, page.src)
    const after = withTable(before, table, page.file)
    if (check && after !== before) problems.push(`${page.file}: the comparison table differs from _facts.ts. Run: pnpm gen:readme-comparison`)
    if (!check) writeFileSync(full, after, 'utf8')
    problems.push(...pageProblems(after, page).map((p) => `${page.file}: ${p}`))
  }
  if (problems.length) {
    console.error(`README comparison: ${problems.length} problem(s)`)
    for (const p of problems) console.error(`  - ${p}`)
    process.exit(1)
  }
  console.log(`README comparison ${check ? 'in sync with' : 'written from'} _facts.ts (${PAGES.length} pages).`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
