#!/usr/bin/env node
/**
 * docs/BACKLOG.md: the counts at its top come from its tables, and an id stands in one table only.
 *
 *   node scripts/check-backlog-counts.mjs           fails when they differ
 *   node scripts/check-backlog-counts.mjs --write   writes the counts (run it after the last merge)
 *
 * Branches that each add or close a row merge without a conflict in the tables but not in the counts, so nobody
 * counts by hand. CI runs it through check-backlog-counts.test.mjs (`pnpm test:scripts`).
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const BACKLOG = resolve(import.meta.dirname, '../docs/BACKLOG.md')
const LISTS = ['Index', 'Not planned', 'Recently closed']

/** The cells of one table line; `\|` inside a cell is text. */
const cells = (line) => line.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim())

/** The rows of each list, as cells. */
function rowsOf(text) {
  const rows = {}
  let list = null
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('## ')) list = LISTS.find((l) => line === `## ${l}`) ?? null
    else if (list && /^\| BL-\d+[a-z]? \|/.test(line)) (rows[list] ??= []).push(cells(line))
  }
  for (const l of LISTS) if (!rows[l]) throw new Error(`docs/BACKLOG.md has no rows under "## ${l}".`)
  return rows
}

/** Ids that stand in the lists more than once. */
export function doubles(text) {
  const ids = Object.values(rowsOf(text)).flat().map((r) => r[0])
  return [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))]
}

const countBy = (rows, column) => rows.reduce((m, r) => m.set(r[column], (m.get(r[column]) ?? 0) + 1), new Map())

/** A small count table with the numbers of `counts`: known lines keep their order, new ones follow, empty classes go. */
function countTable(text, head, counts, keepEmpty = false) {
  const at = text.indexOf(`| ${head} | Open |\n|---|---|\n`)
  if (at < 0) throw new Error(`docs/BACKLOG.md has no "${head} | Open" table.`)
  const start = at + `| ${head} | Open |\n|---|---|\n`.length
  const end = text.indexOf('\n\n', start) + 1
  const left = new Map(counts)
  const lines = []
  for (const line of text.slice(start, end).trimEnd().split('\n')) {
    const [label] = cells(line)
    const key = label.split(' ')[0]
    const n = left.get(key) ?? 0
    left.delete(key)
    if (n || keepEmpty) lines.push(`| ${label} | ${n} |`)
  }
  for (const [key, n] of left) lines.push(`| ${key} | ${n} |`)
  return `${text.slice(0, start)}${lines.join('\n')}\n${text.slice(end)}`
}

/** The same text with the counts of its own tables. */
export function counted(text) {
  const rows = rowsOf(text)
  const line = /^- \*\*Open items:\*\* .*$/m
  if (!line.test(text)) throw new Error('docs/BACKLOG.md has no "Open items" line.')
  const head = `- **Open items:** ${rows.Index.length} · **Not planned:** ${rows['Not planned'].length} · **Recently closed:** ${rows['Recently closed'].length}`
  const out = countTable(text.replace(line, head), 'Class', countBy(rows.Index, 1))
  return countTable(out, 'Status', countBy(rows.Index, 3), true)
}

/** What is wrong with the file, in words; empty when nothing is. */
export function problems(text) {
  const twice = doubles(text)
  return [
    ...(twice.length ? [`These ids stand in the backlog more than once: ${twice.join(', ')}. Keep one row of each.`] : []),
    ...(counted(text) === text ? [] : ['The counts at the top of docs/BACKLOG.md differ from its tables. Run: node scripts/check-backlog-counts.mjs --write']),
  ]
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let text = readFileSync(BACKLOG, 'utf8').replaceAll('\r\n', '\n')
  if (process.argv.includes('--write')) {
    text = counted(text)
    writeFileSync(BACKLOG, text)
  }
  const wrong = problems(text)
  for (const w of wrong) console.error(`✗ ${w}`)
  if (wrong.length) process.exit(1)
  console.log('✓ The backlog counts match its tables.')
}
