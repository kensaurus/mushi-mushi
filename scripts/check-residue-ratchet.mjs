#!/usr/bin/env node
/**
 * FILE: scripts/check-residue-ratchet.mjs
 * PURPOSE: Ratchet on debug residue and suppression debt in the product
 *          source (non-test). Counts are call/marker counts, so a file that
 *          has three `console.log(` lines contributes three. The maxima are
 *          the measured baseline from docs/execplans/dead-code-voice-agent-loop.md
 *          (A0, 2026-09-12); lower them as residue is paid down, never raise
 *          them to make a red run green.
 *
 *   pnpm check:residue            # exit 1 when any metric exceeds its max
 *   pnpm check:residue -- --list  # also print every match as file:line
 *
 * Scope: packages/{core,web,mcp,cli}/src + apps/admin/src, excluding tests
 * (*.test.*, *.spec.*, __tests__/, e2e/, test/, tests/). `model-id` also
 * reads the edge functions and packages/ux. `control-char` reads every tracked text file, tests too.
 *
 * It ends with the named imports of the whole repo (check-named-imports.mjs). There is no max: a name
 * the other file does not export is always red.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkNamedImports } from './check-named-imports.mjs'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const LIST = process.argv.includes('--list')

const SCOPE = [
  'packages/core/src',
  'packages/web/src',
  'packages/mcp/src',
  'packages/cli/src',
  'apps/admin/src',
]

/** Holds these markers as text to search for in a diff: the CLI's copy of a server file (upkeep.test.ts compares them). */
const namesTheMarkers = (rel) => rel === 'packages/cli/src/upkeep/shared/diff-analysis.ts'

/** Read for `model-id` only. */
const MODEL_SCOPES = ['packages/server/supabase/functions', 'packages/ux/src']

/** Read for `control-char` only: tracked files, so no build output. */
const TEXT_EXT = /\.(ts|tsx|js|jsx|mts|cts|mjs|cjs|css|json|sql|md|mdx|ya?ml|sh|html|toml|py)$/

const SOURCE_EXT = /\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/
const TEST_FILE = /\.(test|spec)\.[^/]+$/
const TEST_DIR = /(^|\/)(__tests__|e2e|test|tests)\//

/**
 * @typedef {{ id: string, label: string, pattern: RegExp, max: number, models?: boolean, everywhere?: boolean, exclude?: (rel: string) => boolean, skipLine?: (line: string) => boolean, skipText?: (text: string) => boolean }} Metric
 */

/** @type {Metric[]} */
const METRICS = [
  {
    id: 'console',
    label: 'console.(log|debug|warn)( outside packages/cli',
    pattern: /console\.(log|debug|warn)\(/g,
    max: 21,
    exclude: (rel) => rel.startsWith('packages/cli/'),
  },
  {
    id: 'ts-suppress',
    label: '@ts-ignore + @ts-expect-error',
    pattern: /@ts-(ignore|expect-error)\b/g,
    max: 0,
    exclude: namesTheMarkers,
  },
  {
    id: 'eslint-disable',
    label: 'eslint-disable',
    pattern: /eslint-disable/g,
    max: 18,
    exclude: namesTheMarkers,
  },
  {
    id: 'any',
    label: ': any | as any',
    pattern: /:\s*any\b|\bas any\b/g,
    max: 6,
  },
  {
    // DC4 (console-design, 2026-12-07): a table that sorts or selects rows is DataTable; every
    // other table sits inside ResponsiveTable (row density, scroll shadow, sticky columns). This
    // counts <table> tags in admin files that use neither. Move a table in, then lower the max.
    id: 'bare-table',
    label: '<table> outside ResponsiveTable / DataTable',
    pattern: /<table[\s>]/g,
    max: 72,
    exclude: (rel) => !rel.startsWith('apps/admin/'),
    skipText: (text) => /\b(ResponsiveTable|DataTable)\b/.test(text),
  },
  {
    // DC4: the empty state is EmptyState (ui/forms.tsx). EmptySectionMessage is the older dashed,
    // tinted box; its uses move over with before/after shots per page, then this max falls.
    id: 'empty-section-message',
    label: '<EmptySectionMessage> (use EmptyState)',
    pattern: /<EmptySectionMessage\b/g,
    max: 42,
  },
  {
    // ADR 0039, amendment 2026-12-23: a new model needs no code change, so a model id in the source
    // is debt. Read ids from the model registry (known-models.ts, claude-catalog.ts), the shared
    // routes, or a constant of _shared/models.ts. Not counted: the offline list in llm-cost.ts,
    // files vendored from the shared spine, comments, and scripts/ (the cost importer's dated price
    // table is a record a person re-reads by hand, ADR 0098).
    id: 'model-id',
    label: 'hard-coded AI model id',
    pattern: /['"`](?:[a-z-]+[/|])?(?:claude-(?:[a-z]+-)?\d|gpt-\d|o[1-9](?:-mini|-pro)?['"`]|gemini-\d|grok-\d|text-embedding-\d)/g,
    max: 58,
    models: true,
    exclude: (rel) => rel.endsWith('/_shared/llm-cost.ts') || /\/_shared\/kensaurus-/.test(rel),
    skipLine: (line) => /^\s*(\/\/|\/?\*|\{\/\*)/.test(line),
  },
  {
    // A script that writes "\b" can leave a real backspace in the file. A pattern with one never
    // matches, so six `not.toMatch` tests could not fail (2026-12-25). Write the escape: \b, \0,
    // \x1f. The 2 left are real separators in published code (packages/mcp/src/server.ts and
    // packages/plugin-cursor-cloud/src/index.ts): escape them with those files' next change.
    id: 'control-char',
    label: 'raw control character (tests too)',
    pattern: /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,
    max: 2,
    everywhere: true,
  },
]

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue
    const abs = join(dir, name)
    const st = statSync(abs)
    if (st.isDirectory()) walk(abs, out)
    else if (SOURCE_EXT.test(name)) out.push(abs)
  }
  return out
}

function toRel(abs) {
  return relative(ROOT, abs).split(sep).join('/')
}

const files = []
for (const scope of [...SCOPE, ...MODEL_SCOPES]) {
  const abs = join(ROOT, scope)
  try {
    statSync(abs)
  } catch {
    console.error(`✗ residue: scope directory missing: ${scope}`)
    process.exit(2)
  }
  walk(abs, files)
}

const inScope = files
  .map((abs) => ({ abs, rel: toRel(abs) }))
  .filter(({ rel }) => !TEST_FILE.test(rel) && !TEST_DIR.test(rel))

/** @type {Map<string, { count: number, hits: string[] }>} */
const results = new Map(METRICS.map((m) => [m.id, { count: 0, hits: [] }]))

function count(metric, rel, text) {
  metric.pattern.lastIndex = 0
  let match
  while ((match = metric.pattern.exec(text))) {
    const before = text.slice(0, match.index).split('\n')
    const line = before.length
    if (metric.skipLine?.(before.at(-1) + match[0])) continue
    const entry = results.get(metric.id)
    entry.count += 1
    if (LIST || metric.everywhere) entry.hits.push(`${rel}:${line}`)
  }
}

for (const { abs, rel } of inScope) {
  const text = readFileSync(abs, 'utf8')
  for (const metric of METRICS) {
    if (metric.everywhere) continue
    if (!metric.models && MODEL_SCOPES.some((s) => rel.startsWith(`${s}/`))) continue
    if (metric.exclude?.(rel) || metric.skipText?.(text)) continue
    count(metric, rel, text)
  }
}

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  .split('\0')
  .filter((rel) => TEXT_EXT.test(rel) && existsSync(join(ROOT, rel)))
for (const rel of tracked) {
  const text = readFileSync(join(ROOT, rel), 'utf8')
  for (const metric of METRICS) if (metric.everywhere) count(metric, rel, text)
}

let failed = false
const rows = METRICS.map((metric) => {
  const { count } = results.get(metric.id)
  const over = count > metric.max
  if (over) failed = true
  return { metric: metric.label, current: count, max: metric.max, status: over ? 'OVER' : 'ok' }
})

console.log(`residue ratchet (${inScope.length} non-test files in scope, ${tracked.length} tracked files for control characters)`)
for (const row of rows) {
  const flag = row.status === 'OVER' ? '✗' : '✓'
  console.log(`  ${flag} ${row.metric.padEnd(44)} ${String(row.current).padStart(4)} / max ${row.max}`)
}

if (LIST) {
  for (const metric of METRICS) {
    const { hits } = results.get(metric.id)
    if (hits.length === 0) continue
    console.log(`\n${metric.label}:`)
    for (const hit of hits) console.log(`  ${hit}`)
  }
}

for (const metric of METRICS) {
  const { count: found, hits } = results.get(metric.id)
  if (metric.everywhere && found > metric.max) console.error(`\n${metric.label}:\n  ${[...new Set(hits)].join('\n  ')}`)
}

if (failed) {
  console.error(
    '\n✗ residue ratchet exceeded. Remove the new residue (or the debt it replaced); do not raise the max.',
  )
}

const imports = checkNamedImports()
console.log(`\nnamed imports (${imports.checked} read)`)
for (const m of imports.missing) console.error(`  ✗ ${m.file}: "${m.name}" is not exported by ${m.target}`)
for (const key of imports.unused) console.error(`  ✗ no longer needed, drop it from NOT_AN_IMPORT in scripts/check-named-imports.mjs: ${key}`)
if (imports.missing.length || imports.unused.length) failed = true
else console.log('  ✓ every name exists in the file it comes from')

if (failed) process.exit(1)
console.log('\n✓ residue ratchet within limits')
