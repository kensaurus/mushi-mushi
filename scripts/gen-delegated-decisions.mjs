#!/usr/bin/env node
/**
 * FILE: scripts/gen-delegated-decisions.mjs
 * PURPOSE: Turn docs/experience/delegated-decisions.md (the decisions the lead took on the
 *          owner's delegation, D1…) into apps/admin/src/lib/delegatedDecisions.generated.json,
 *          one row per decision: { id, title, date, status, anchor }.
 *
 *          Home's "Needs you" reads it for the platform operator only: a decision still
 *          "proposed" more than 14 days after its date shows as one row that links to the entry
 *          on GitHub (review r4 R4-3, 2026-12-10: the owner is shown it again; nothing is
 *          reverted). The markdown stays the source of truth; this file is a copy of it.
 *
 * RULES (fail the run, both modes):
 *   - every `### D<n>.` entry needs a `- **Status:**` line inside its own block, whose first
 *     word is proposed, accepted, changed or rejected;
 *   - every entry needs a date: the first YYYY-MM-DD in its heading, else the first on its
 *     `- **Decision-makers:**` line ("2026-12-08/09" counts as 2026-12-08). D1–D11 carry their
 *     date only there;
 *   - ids are unique.
 *
 * Usage:
 *   node scripts/gen-delegated-decisions.mjs           # write the JSON
 *   node scripts/gen-delegated-decisions.mjs --check   # CI: exit 1 when stale or malformed
 *                                                      # (part of `pnpm check:narrative`)
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
export const SOURCE = 'docs/experience/delegated-decisions.md'
export const OUT = 'apps/admin/src/lib/delegatedDecisions.generated.json'
const STATUSES = new Set(['proposed', 'accepted', 'changed', 'rejected'])

/**
 * GitHub's heading anchor (github-slugger): lower case, drop every character that is not a
 * letter, mark, number, `_`, `-` or space, then each space becomes `-`. Runs of hyphens are not
 * collapsed, as on GitHub. Decision ids are unique, so the `-1` duplicate suffix never applies.
 */
export function githubAnchor(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replace(/ /g, '-')
}

const DATE = /\b(\d{4})-(\d{2})-(\d{2})\b/

/** The first real calendar date in `text`, as YYYY-MM-DD, or null. */
function firstDate(text) {
  const m = DATE.exec(text ?? '')
  if (!m) return null
  const iso = `${m[1]}-${m[2]}-${m[3]}`
  const d = new Date(`${iso}T00:00:00Z`)
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : iso
}

/** The heading without a trailing "(2026-12-09; …)" note, for the row's title. */
function titleOf(rest) {
  return rest.replace(/\s*\([^()]*\d{4}-\d{2}-\d{2}[^()]*\)\s*$/, '').trim()
}

/**
 * Parse the decisions. Returns { decisions, errors }; errors name the entry and what is missing.
 * A block runs from its `### D<n>.` heading to the next heading of level 1–3.
 */
export function parseDecisions(markdown) {
  const decisions = []
  const errors = []
  let cur = null
  const close = () => {
    if (!cur) return
    const date = firstDate(cur.heading) ?? firstDate(cur.makers)
    if (!cur.statusWord) errors.push(`${cur.id}: no "- **Status:**" line`)
    else if (!STATUSES.has(cur.statusWord)) errors.push(`${cur.id}: Status "${cur.statusWord}" is not one of ${[...STATUSES].join(', ')}`)
    if (!date) errors.push(`${cur.id}: no date in its heading or on its "- **Decision-makers:**" line`)
    if (decisions.some((d) => d.id === cur.id)) errors.push(`${cur.id}: listed twice`)
    decisions.push({ id: cur.id, title: titleOf(cur.rest), date, status: cur.statusWord ?? null, anchor: githubAnchor(cur.heading) })
    cur = null
  }
  for (const line of markdown.split(/\r?\n/)) {
    const entry = /^###\s+(D\d+)\.\s*(.*)$/.exec(line)
    if (entry) {
      close()
      cur = { id: entry[1], rest: entry[2], heading: `${entry[1]}. ${entry[2]}`, statusWord: null, makers: null }
      continue
    }
    if (/^#{1,3}\s/.test(line)) {
      close()
      continue
    }
    if (!cur) continue
    const status = /^\s*-\s+\*\*Status:\*\*\s*([A-Za-z]+)/.exec(line)
    if (status && !cur.statusWord) cur.statusWord = status[1].toLowerCase()
    const makers = /^\s*-\s+\*\*Decision-makers:\*\*(.*)$/.exec(line)
    if (makers && cur.makers == null) cur.makers = makers[1]
  }
  close()
  if (decisions.length === 0) errors.push(`no "### D<n>." entries found in ${SOURCE}`)
  return { decisions, errors }
}

/** The file's text: stable key order, two-space indent, LF and a trailing newline. */
export function render(decisions) {
  const rows = decisions.map(({ id, title, date, status, anchor }) => ({ id, title, date, status, anchor }))
  return `${JSON.stringify(rows, null, 2)}\n`
}

function main() {
  const check = process.argv.includes('--check')
  const { decisions, errors } = parseDecisions(readFileSync(join(ROOT, SOURCE), 'utf8'))
  if (errors.length) {
    console.error(`✗ ${SOURCE}: ${errors.length} problem(s)`)
    for (const e of errors) console.error(`  - ${e}`)
    process.exit(1)
  }
  const next = render(decisions)
  let current = null
  try {
    current = readFileSync(join(ROOT, OUT), 'utf8').replace(/\r\n/g, '\n')
  } catch {
    current = null
  }
  if (check) {
    if (current !== next) {
      console.error(`✗ ${OUT} is out of date with ${SOURCE}. Run: pnpm gen:delegated-decisions`)
      process.exit(1)
    }
    console.log(`✓ ${OUT} matches ${SOURCE} (${decisions.length} decisions)`)
    return
  }
  if (current === next) {
    console.log(`  unchanged → ${OUT} (${decisions.length} decisions)`)
    return
  }
  writeFileSync(join(ROOT, OUT), next, 'utf8')
  console.log(`  wrote → ${OUT} (${decisions.length} decisions)`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
