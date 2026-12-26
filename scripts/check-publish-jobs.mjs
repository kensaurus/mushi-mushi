#!/usr/bin/env node
/**
 * FILE: scripts/check-publish-jobs.mjs
 * PURPOSE: Keep cached files and movable actions out of every GitHub Actions
 *          job that can publish to npm or an extension marketplace.
 *
 * WHY: a cache entry written by another run (one that ran a compromised
 *      dependency, say) is unpacked into the publish job and runs next to its
 *      publish identity. An action pinned to a tag can be swapped the same way.
 *
 * A job can publish when
 *   - it may mint an OIDC token (`id-token: write`) in a workflow that
 *     publishes. Every such job counts, not only the publishing one: npm's
 *     trusted publisher rule names the workflow file, not the job;
 *   - it can read an npm, VS Code Marketplace or Open VSX token; or
 *   - it hands either of them to a reusable workflow, which is not read here.
 *
 * Such a job must
 *   - say `cache-mode: none`, so GitHub gives it no cache token at all;
 *   - not ask for a cache anyway (cache actions, `cache:` inputs, Turborepo's
 *     remote cache, registry build caches);
 *   - pin every action to a full commit.
 *
 * Runs as scripts/check-publish-jobs.test.mjs in `pnpm test:scripts`; by hand:
 *   node scripts/check-publish-jobs.mjs
 * Docs: docs/DEPLOYMENT.md § 1.4.
 */

import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
// packages/server declares `yaml`; pnpm does not hoist it to the root.
const { parse } = createRequire(join(ROOT, 'packages/server/package.json'))('yaml')

const PUBLISH = /(?:^|[\s/@])(?:changeset|npm|pnpm|yarn|mcp-publisher)\b[^\n|;&]*\bpublish\b|\bpublish-in-order\.mjs\b/m
const PUBLISH_TOKEN = /\bsecrets\b[^}]*\b\w*(?:NPM|VSCE|OVSX)\w*|\bNODE_AUTH_TOKEN\b|toJSON\(\s*secrets\s*\)/i
const REMOTE_CACHE = /\bTURBO_(?:TOKEN|API|TEAM\w*|REMOTE\w*)\b|--cache-(?:from|to)\b/
const PINNED = /@[0-9a-f]{40}$|^docker:\/\/[^@]+@sha256:[0-9a-f]{64}$/

/** The text of a step, with `pnpm <script>` followed into package.json. */
function commandText(step, scripts) {
  const seen = new Set()
  const expand = (text) => {
    let out = text
    for (const [, name] of text.matchAll(/\b(?:pnpm|npm|yarn)\s+(?:run\s+)?([\w:.-]+)/g)) {
      if (!Object.hasOwn(scripts, name) || seen.has(name)) continue
      seen.add(name)
      out += `\n${expand(scripts[name])}`
    }
    return out
  }
  return expand([step.run, ...Object.values(step.with ?? {})].filter(Boolean).join('\n'))
}

function mintsOidcToken(job, workflow) {
  const permissions = job.permissions ?? workflow.permissions
  return permissions === 'write-all' || permissions?.['id-token'] === 'write'
}

/** Ids of the jobs in this workflow that can publish. */
export function publisherJobs(workflow, scripts = {}) {
  const jobs = Object.entries(workflow.jobs ?? {})
  const publishes = jobs.some(([, job]) =>
    (job.steps ?? []).some((step) => PUBLISH.test(commandText(step, scripts))),
  )
  return jobs
    .filter(([, job]) => {
      if (PUBLISH_TOKEN.test(JSON.stringify([workflow.env ?? {}, job]))) return true
      if (job.uses && job.secrets === 'inherit') return true
      return mintsOidcToken(job, workflow) && (publishes || Boolean(job.uses))
    })
    .map(([id]) => id)
}

const isOff = (value) => value === false || value === 'false' || value === '' || value == null

/** Everything in one job that lets a cache or a movable action in. */
export function jobProblems(job, workflow = {}) {
  const problems = []
  const mode = job['cache-mode'] ?? workflow['cache-mode']
  if (mode !== 'none') problems.push(`needs \`cache-mode: none\` (now: ${mode ?? 'not set'})`)
  if (REMOTE_CACHE.test(JSON.stringify([workflow.env ?? {}, job]))) {
    problems.push('uses a remote build cache (TURBO_* or --cache-from/--cache-to)')
  }
  for (const step of [job, ...(job.steps ?? [])]) {
    const uses = step.uses
    if (!uses) continue
    if (!PINNED.test(uses)) problems.push(`\`${uses}\` is not pinned to a full commit`)
    if (/cache/i.test(uses.split('@')[0])) problems.push(`\`${uses}\` restores a cache`)
    for (const [key, value] of Object.entries(step.with ?? {})) {
      if (/cache/i.test(key) && !/^no-cache/i.test(key) && !isOff(value)) {
        problems.push(`\`${uses}\` has \`${key}: ${value}\``)
      }
    }
  }
  return problems
}

/** Reads .github/workflows. `publishers` lets a caller see nothing was missed. */
export function checkRepo(root = ROOT) {
  const dir = join(root, '.github/workflows')
  const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const publishers = []
  const problems = []
  for (const file of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort()) {
    const workflow = parse(readFileSync(join(dir, file), 'utf8'))
    for (const id of publisherJobs(workflow, scripts)) {
      publishers.push(`${file}#${id}`)
      for (const p of jobProblems(workflow.jobs[id], workflow)) problems.push(`${file}#${id}: ${p}`)
    }
  }
  return { publishers, problems }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { publishers, problems } = checkRepo()
  for (const p of problems) console.error(`✗  ${p}`)
  if (problems.length > 0) process.exitCode = 1
  else console.log(`✓  ${publishers.length} publishing job(s), no cache, every action pinned: ${publishers.join(', ')}`)
}
