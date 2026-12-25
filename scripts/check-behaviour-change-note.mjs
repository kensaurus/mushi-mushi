#!/usr/bin/env node
/**
 * check-behaviour-change-note.mjs
 *
 * Mushi Mushi's hosted server is not versioned: a merge to master changes
 * behaviour for every hosted project at once. When a PR changes what Mushi
 * does to customers' apps and repos (dispatching fixes, merging, reverting,
 * the quality gate, autofix defaults, safety stops, the SDK config every
 * installed widget reads) or changes a project_settings default, customers
 * need an upgrade note they can read in the console (What's new), saying:
 *   - what changes for them,
 *   - whether the new behaviour is safer by default, opt-in, unchanged for
 *     existing apps, or applies to apps that use the feature already (owner
 *     rule 2026-12-05: never a silent riskier default),
 *   - how to turn it off.
 *
 * A PR that touches one of those paths must add an entry to
 * apps/admin/public/changelog.json (an id not on the base) with an `upgrade`
 * block: { "change": "...", "default": "safer" | "opt-in" | "unchanged" | "applies",
 * "turnOff": "..." }. A PR whose change is not customer-visible says so in its
 * body, on its own line: `Behaviour note: none - <reason of 10+ characters>`
 * (CI passes the body as PR_BODY).
 *
 * Usage: node scripts/check-behaviour-change-note.mjs [--base <ref>]
 * Exit 0 = no behaviour path changed, or a note covers it.
 * Exit 1 = a behaviour path changed without a note (the files are listed).
 * Exit 2 = the base could not be resolved (never a silent pass).
 */

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
export const CHANGELOG = 'apps/admin/public/changelog.json'

const FN = 'packages/server/supabase/functions/'
/** Hosted behaviour that acts on customers' apps and repos, or reaches their sites. */
export const BEHAVIOUR_PATHS = [
  new RegExp(`^${FN}_shared/(auto-decide|gated-merge|autofix-[^/]+|quality-gate[^/]*|quality-rollback|fix-verif[^/]+|merge-queue[^/]*|safety-stops|sdk-config|rollout|rollout-flags|operator-flags|screen-pair|dispatch|pr-check)\\.ts$`),
  new RegExp(`^${FN}(merge-queue|fix-verifier|review-followup)/`),
]
const TEST = /(\.test\.|\.spec\.|__tests__\/|__mocks__\/)/
const MIGRATION = /^packages\/server\/supabase\/migrations\/[^/]+\.sql$/
/** An added migration line that sets a project_settings default. */
const SETTINGS_DEFAULT = /project_settings[\s\S]*\bdefault\b/i

export const DEFAULTS = ['safer', 'opt-in', 'unchanged', 'applies']
export const SKIP_LINE = /^\s*Behaviour note:\s*none\s*[-:–—]\s*(.{10,})$/im

/**
 * The changed files that need a note. `files` is [{ path, added }] where
 * `added` is the text of the file's added lines.
 */
export function behaviourFiles(files) {
  const out = []
  for (const f of files) {
    if (TEST.test(f.path)) continue
    if (BEHAVIOUR_PATHS.some((re) => re.test(f.path))) out.push(f.path)
    else if (MIGRATION.test(f.path) && statementsOf(f.added).some((s) => SETTINGS_DEFAULT.test(s) && /alter\s+table|add\s+column/i.test(s))) out.push(f.path)
  }
  return out
}

/** SQL statements of a diff's added lines, comments dropped. */
function statementsOf(text) {
  return String(text ?? '')
    .split('\n')
    .map((l) => l.replace(/--.*$/, ''))
    .join('\n')
    .split(';')
}

/** Problems with the notes this PR added, or [] when one complete note exists. */
export function noteProblems(baseIds, headEntries) {
  const added = (headEntries ?? []).filter((e) => e && typeof e.id === 'string' && !baseIds.has(e.id))
  if (added.length === 0) return [`add an entry to ${CHANGELOG} (What's new) with an "upgrade" block`]
  const problems = []
  for (const e of added) {
    const u = e.upgrade
    const missing = []
    if (!u || typeof u.change !== 'string' || u.change.trim().length < 10) missing.push('upgrade.change (what changes for customers)')
    if (!u || !DEFAULTS.includes(u.default)) missing.push(`upgrade.default (one of ${DEFAULTS.join(', ')})`)
    if (!u || typeof u.turnOff !== 'string' || u.turnOff.trim().length < 10) missing.push('upgrade.turnOff (how to turn it off)')
    if (missing.length === 0) return []
    problems.push(`${e.id}: missing ${missing.join(', ')}`)
  }
  return problems
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

function changedFiles(base) {
  const names = git(['diff', '--name-only', '--diff-filter=ACMR', base]).split('\n').filter(Boolean)
  return names.map((path) => {
    const added = MIGRATION.test(path)
      ? git(['diff', '--unified=0', base, '--', path]).split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1)).join('\n')
      : ''
    return { path, added }
  })
}

function entriesAt(ref) {
  try {
    const text = ref ? git(['show', `${ref}:${CHANGELOG}`]) : readFileSync(join(ROOT, CHANGELOG), 'utf8')
    return JSON.parse(text).entries ?? []
  } catch {
    return []
  }
}

function main() {
  const i = process.argv.indexOf('--base')
  const baseRef = i > 0 ? process.argv[i + 1] : 'origin/master'
  let base
  try {
    base = git(['merge-base', 'HEAD', baseRef]).trim()
  } catch {
    console.error(`check-behaviour-change-note: cannot resolve the merge-base with ${baseRef} (fetch-depth: 0?)`)
    process.exit(2)
  }
  const files = behaviourFiles(changedFiles(base))
  if (files.length === 0) {
    console.log('check-behaviour-change-note: no hosted behaviour path changed.')
    return
  }
  const skip = SKIP_LINE.exec(process.env.PR_BODY ?? '')
  if (skip) {
    console.log(`check-behaviour-change-note: ${files.length} behaviour file(s) changed; the PR says no note is needed: ${skip[1].trim()}`)
    return
  }
  const problems = noteProblems(new Set(entriesAt(base).map((e) => e.id)), entriesAt(null))
  if (problems.length === 0) {
    console.log(`check-behaviour-change-note: ${files.length} behaviour file(s) changed; the upgrade note covers them.`)
    return
  }
  console.error('check-behaviour-change-note: this PR changes what Mushi does to customers\' apps, repos or sites:')
  for (const f of files) console.error(`  - ${f}`)
  console.error('It needs an upgrade note customers can read:')
  for (const p of problems) console.error(`  - ${p}`)
  console.error('Or, when nothing changes for customers, a PR body line: "Behaviour note: none - <why>".')
  process.exit(1)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
