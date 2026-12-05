#!/usr/bin/env node
/**
 * FILE: scripts/mushi-check-diff.mjs
 * PURPOSE: Run "Mushi check"'s static rules (ADR 0116) on a local diff, the
 *          same code the server runs on every pull request: design rules,
 *          easy to understand (a sentence twice, raw ids, two words for one
 *          status, a box in a box) and destructive actions. Screens are
 *          compared on the app's worker, never here, so a screen change reads
 *          Not checked from this script.
 *
 *          A release that ships a change to the check itself is checked by the
 *          code it ships before it merges (ADR 0116, point 9).
 *
 * Usage:
 *   node scripts/mushi-check-diff.mjs origin/master..HEAD        compare the merge-base with HEAD
 *   node scripts/mushi-check-diff.mjs origin/master..HEAD --json  the result as JSON
 * Exit, as block mode reads it: 0 Pass; 1 Hold; 3 Not checked (a screen change this script
 * cannot compare: in block mode it needs a person's recorded override or a real before/after);
 * 2 usage error.
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// The rules are TypeScript shared with the edge functions: Node strips the types (22.6+ behind a flag).
if (!process.features?.typescript && !process.execArgv.includes('--experimental-strip-types')) {
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' })
  process.exit(r.status ?? 2)
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const shared = (f) => pathToFileURL(resolve(root, 'packages/server/supabase/functions/_shared', f)).href

const args = process.argv.slice(2)
const range = args.find((a) => !a.startsWith('--'))
const asJson = args.includes('--json')
const m = /^([^.\s]+)\.\.\.?([^.\s]+)$/.exec(range ?? '')
if (!m) {
  console.error('Usage: node scripts/mushi-check-diff.mjs <base>..<head> [--json]')
  process.exit(2)
}
const [, base, head] = m

const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 })

/** Pure: split `git diff` output into one GitHub-style file entry each (patch from its first hunk; null for binary). */
export function splitDiff(text) {
  const files = []
  const parts = text.split(/^diff --git /m).slice(1)
  for (const part of parts) {
    const header = /^a\/(.+?) b\/(.+?)\n/.exec(part)
    if (!header) continue
    const filename = header[2]
    const removed = /^deleted file mode/m.test(part)
    const hunk = part.indexOf('\n@@')
    const binary = /^Binary files /m.test(part)
    files.push({ filename, status: removed ? 'removed' : 'modified', patch: binary || hunk < 0 ? null : part.slice(hunk + 1).replace(/\n$/, '') })
  }
  return files
}

const { evaluatePrCheck, OUTCOME_WORD } = await import(shared('pr-check.ts'))
const { isScreenCode } = await import(shared('pr-check-rules.ts'))
const { QUALITY_POLICY_DEFAULTS } = await import(shared('quality-gate.ts'))

const mergeBase = git('merge-base', base, head).trim()
const listed = splitDiff(git('diff', '--no-color', '--no-ext-diff', '-U3', '--find-renames', `${mergeBase}..${head}`))
const files = listed.map((f) => {
  let headText = null
  if (f.patch !== null && f.status !== 'removed' && isScreenCode(f.filename)) {
    try {
      headText = git('show', `${head}:${f.filename}`)
    } catch {
      headText = null
    }
  }
  return { filename: f.filename, patch: f.patch, head: headText }
})

const result = evaluatePrCheck({
  files,
  filesComplete: true,
  screens: { state: 'none', why: "Screens are compared on the app's worker (base and head), not by this script." },
  policy: { ...QUALITY_POLICY_DEFAULTS, prCheckMode: 'block' },
})

if (asJson) {
  console.log(JSON.stringify({ base, head, mergeBase, files: files.length, ...result }, null, 2))
} else {
  console.log(`Mushi check on ${base}..${head} (merge-base ${mergeBase.slice(0, 9)}, ${files.length} files): ${OUTCOME_WORD[result.outcome]}`)
  if (result.outcome === 'not_checked') console.log('  Block mode: this commit needs an override with a reason, or its screens compared before and after.')
  for (const c of result.checks) {
    console.log(`  ${c.label}`)
    if (c.status !== 'pass' && c.status !== 'not_needed') console.log(`    ${c.detail}`)
    for (const h of c.hits ?? []) console.log(`    - ${h.file}:${h.line} [${h.rule}] ${h.message}`)
  }
}
process.exit(result.outcome === 'hold' ? 1 : result.outcome === 'not_checked' ? 3 : 0)
