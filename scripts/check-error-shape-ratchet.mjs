#!/usr/bin/env node
/**
 * FILE: scripts/check-error-shape-ratchet.mjs
 * PURPOSE: Ratchet on error answers in the old shapes. The API answers an error as
 *          `{ ok: false, error: { code, message } }`. Older routes still answer `{ error: '…' }`
 *          or `{ ok: false, error: '…' }`, which a client can't branch on and which tempt a route to
 *          put details in the text. The maxima are the counts measured on 2027-01-01; lower them as
 *          routes move to the code shape, never raise them to make a red run green.
 *          It also counts log lines that turn an error into text on their own instead of through
 *          `errorForLog` (`_shared/log-error.ts`), which keeps the error's kind and code and cleans it.
 *
 *   pnpm check:error-shapes            # exit 1 when a count is above its max
 *   pnpm check:error-shapes -- --list  # also print every match as file:line
 *
 * Scope: packages/server/supabase/functions, excluding tests (*.test.*, __tests__/).
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const SCOPE = 'packages/server/supabase/functions'

/** @type {Array<{ id: string, label: string, pattern: RegExp, max: number }>} */
export const METRICS = [
  {
    id: 'bare',
    label: "c.json({ error: '…' }): no ok, no code",
    pattern: /c\.json\(\s*\{\s*error:\s*['"`]/g,
    max: 80,
  },
  {
    id: 'string',
    label: "c.json({ ok: false, error: '…' }): an error with no code",
    pattern: /c\.json\(\s*\{\s*ok:\s*false,\s*error:\s*['"`]/g,
    max: 25,
  },
  {
    id: 'log',
    label: "log line with String(err) or err.message: use errorForLog(err)",
    // One line at a time: a call spread over several lines is not counted.
    pattern: /\b(?:console|\w*log)\.(?:debug|info|warn|error)\(.*?(?:String\((?:e|\w*err|\w*error)\)|\b(?:e|\w*err|\w*error)\??\.message\b).*/gi,
    max: 235,
  },
]

function* sourceFiles(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules' || name === '__tests__') continue
      yield* sourceFiles(full)
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.[^.]+$/.test(name)) {
      yield full
    }
  }
}

/** Count every metric over the given files. @returns {Record<string, Array<{ file: string, line: number }>>} */
export function countShapes(files, read = (f) => readFileSync(f, 'utf8'), rel = (f) => f) {
  const hits = Object.fromEntries(METRICS.map((m) => [m.id, []]))
  for (const file of files) {
    const text = read(file)
    for (const m of METRICS) {
      for (const match of text.matchAll(m.pattern)) {
        hits[m.id].push({ file: rel(file), line: text.slice(0, match.index).split('\n').length })
      }
    }
  }
  return hits
}

function main() {
  const files = [...sourceFiles(join(ROOT, SCOPE))]
  const hits = countShapes(files, undefined, (f) => relative(ROOT, f).split(sep).join('/'))
  let failed = false
  for (const m of METRICS) {
    const n = hits[m.id].length
    const over = n > m.max
    failed ||= over
    console.log(`${over ? '✗' : '✓'} ${m.label}: ${n} (max ${m.max})${n < m.max ? ` — lower the max to ${n}` : ''}`)
    if (process.argv.includes('--list') || over) for (const h of hits[m.id]) console.log(`    ${h.file}:${h.line}`)
  }
  if (failed) {
    console.error('\nA route answers an error in an old shape: answer { ok: false, error: { code, message } } instead. A log line: errorForLog(err).')
    process.exit(1)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
