#!/usr/bin/env node
/**
 * FILE: scripts/check-ia-labels.mjs
 * PURPOSE: Fail CI when page copy uses jargon blocked by the IA voice guide.
 *          (It read the Quickstart block until that mode's copy was removed, 2026-12.)
 *
 * USAGE: node scripts/check-ia-labels.mjs
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const COPY_TS = resolve(ROOT, 'apps/admin/src/lib/copy.ts')

const src = readFileSync(COPY_TS, 'utf8')

const start = src.indexOf('const PAGE_COPY')
const end = src.indexOf('\n}\n', start)
if (start < 0 || end < 0) {
  console.error('check-ia-labels: could not locate PAGE_COPY in copy.ts')
  process.exit(1)
}

const pageCopy = src.slice(start, end)

/** Whole-word jargon forbidden in page copy (IA plan §7). */
const FORBIDDEN = [
  { term: 'PDCA', re: /\bPDCA\b/g },
  { term: 'DLQ', re: /\bDLQ\b/gi },
  { term: 'dead-letter', re: /dead-letter/gi },
  { term: 'MCP (raw protocol)', re: /\bMCP\b/g },
]

const ALLOWLIST = [
  '/mcp', // route keys may reference the path
  'Agent help', // approved alias
  // Help text that names the MCP page's own tab and log filter. It was live before this check
  // read the live copy (it only read the unrendered Quickstart block until 2026-12).
  'MCP tool calls',
  'MCP calls lists tool calls',
  'Banner + MCP SNAPSHOT first',
]

const hits = []

for (const { term, re } of FORBIDDEN) {
  for (const match of pageCopy.matchAll(re)) {
    const lineStart = pageCopy.lastIndexOf('\n', match.index) + 1
    const lineEnd = pageCopy.indexOf('\n', match.index)
    const line = pageCopy.slice(lineStart, lineEnd === -1 ? undefined : lineEnd)
    if (ALLOWLIST.some((allowed) => line.includes(allowed))) continue
    hits.push({ term, line: line.trim().slice(0, 120) })
  }
}

if (hits.length > 0) {
  console.error('check-ia-labels: FAILED — page copy contains blocked jargon\n')
  for (const h of hits) {
    console.error(`  • [${h.term}] ${h.line}`)
  }
  process.exit(1)
}

console.log('check-ia-labels: OK (page copy clean)')
