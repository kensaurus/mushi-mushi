#!/usr/bin/env node
/**
 * FILE: scripts/npm-soak.mjs
 * PURPOSE: The staged npm release (ADR 0062 amendment 2026-12-05). Mushi's packages reach public
 *          users, so a version reaches `latest` only after the same code ran as a prerelease on
 *          the `next` dist-tag for SOAK_HOURS.
 *
 *   node scripts/npm-soak.mjs --check
 *     Before a stable publish (the merged "chore: version packages" PR). For every publishable
 *     package whose version npm does not have yet and that is not a prerelease, npm must already
 *     hold a `<version>-next.<datetime>` snapshot, and the newest one must be SOAK_HOURS old.
 *     Otherwise exit 1, before anything publishes. NPM_SOAK_OVERRIDE (a repo variable holding the
 *     reason: a security fix, a broken install) lets one release through with a warning.
 *     Writes `ready=true` to GITHUB_OUTPUT only when everything may go to `latest`; the publish step
 *     runs on nothing else. On a push whose only reason is a -next build still under SOAK_HOURS old,
 *     it says when the wait ends and exits 0 without `ready`: a planned wait is not a failure. A run
 *     that a person started, a version that never ran as -next and an unreadable npm still exit 1.
 *
 *   node scripts/npm-soak.mjs --published
 *     Right after `pnpm release:next`. Every package the snapshot gave a -next version must be
 *     readable on npm within 10 minutes, else exit 1 (a publish that "succeeded" but never landed).
 *
 *   node scripts/npm-soak.mjs --changed <before-sha>
 *     Prints "yes" when this push changed a publishable package or a changeset since <before-sha>
 *     (or <before-sha> is unknown), else "no". release.yml publishes a new snapshot only on "yes",
 *     so a docs or server push does not restart the soak clock.
 *
 * The prerelease suffix comes from .changeset/config.json `snapshot` (`{tag}.{datetime}`).
 */

import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

export const SOAK_HOURS = 48
const ROOT = process.cwd()

/** Every package changesets would publish: under packages/, not private, not in config `ignore`. */
export function publishablePackages(root = ROOT) {
  const config = JSON.parse(readFileSync(join(root, '.changeset', 'config.json'), 'utf8'))
  const ignored = new Set(config.ignore ?? [])
  const found = []
  const walk = (dir) => {
    for (const dirent of readdirSync(dir, { withFileTypes: true })) {
      const entry = dirent.name
      if (entry === 'node_modules' || entry === 'dist' || entry === '.turbo') continue
      const full = join(dir, entry)
      if (dirent.isDirectory()) walk(full)
      else if (entry === 'package.json' && dirent.isFile()) {
        let pkg
        try { pkg = JSON.parse(readFileSync(full, 'utf8')) } catch { continue }
        if (pkg.private === true || !pkg.name || !pkg.version || ignored.has(pkg.name)) continue
        found.push({ name: pkg.name, version: pkg.version, dir: relative(root, dir).split(sep).join('/') })
      }
    }
  }
  walk(join(root, 'packages'))
  return found
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Pure. What the soak says about publishing `version` of one package, given npm's `time` map
 * (version -> ISO date) or null when npm has never seen the package.
 * `readyAt` is set only when the one thing missing is time.
 * @returns {{ ok: boolean, reason: string, readyAt?: number }}
 */
export function soakVerdict(name, version, time, now = Date.now(), hours = SOAK_HOURS) {
  if (time && Object.hasOwn(time, version)) return { ok: true, reason: `${name}@${version} is already on npm` }
  if (version.includes('-')) return { ok: true, reason: `${name}@${version} is a prerelease` }
  if (!time) return { ok: false, reason: `${name} is not on npm yet, so ${version} never ran as a -next build` }
  const pattern = new RegExp(`^${escape(version)}-next\\.\\d+$`)
  const builds = Object.keys(time).filter((v) => pattern.test(v)).sort((a, b) => Date.parse(time[b]) - Date.parse(time[a]))
  if (builds.length === 0) return { ok: false, reason: `${name}@${version} never ran as a -next build (publish one to next first)` }
  const newest = builds[0]
  const ageHours = (now - Date.parse(time[newest])) / 3_600_000
  if (ageHours < hours) {
    return { ok: false, readyAt: Date.parse(time[newest]) + hours * 3_600_000, reason: `${name}@${version}: its newest -next build ${newest} is ${ageHours.toFixed(1)} h old; the soak is ${hours} h (${(hours - ageHours).toFixed(1)} h left)` }
  }
  return { ok: true, reason: `${name}@${version}: ${newest} soaked ${ageHours.toFixed(1)} h` }
}

/**
 * Pure. True when a changed path is a changeset or inside a publishable package's folder.
 * A package's own README.md does not count: it changes no code a user runs, and
 * docs-stats rewrites the monorepo counts in every package README whenever a
 * migration lands, which restarted the 48 h soak twice on 2026-12-10 (review r7).
 * The next build that changes code ships the README too.
 */
export function touchesPublishable(paths, packageDirs) {
  return paths.some(
    (p) =>
      (p.startsWith('.changeset/') && p.endsWith('.md')) ||
      packageDirs.some((d) => p === d || (p.startsWith(`${d}/`) && p !== `${d}/README.md`)),
  )
}

async function npmTime(name) {
  const url = `https://registry.npmjs.org/${name.replaceAll('/', '%2f')}`
  let last = ''
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { accept: 'application/json' } })
      if (res.status === 404) { await res.body?.cancel(); return null }
      if (res.ok) return (await res.json()).time ?? {}
      await res.body?.cancel()
      last = `HTTP ${res.status}`
    } catch (err) {
      last = err instanceof Error ? err.message : String(err)
    }
    await new Promise((r) => setTimeout(r, attempt * 2000))
  }
  throw new Error(`could not read ${name} from npm (${last})`)
}

/**
 * Pure. What the release does with the packages that are not ready: 'ready' (nothing is held),
 * 'wait' (a push, and time is the one thing missing for every held package) or 'refuse'.
 * @param {Array<{ readyAt?: number }>} held
 * @returns {{ outcome: 'ready' | 'wait' | 'refuse', readyAt?: number }}
 */
export function soakOutcome(held, event) {
  if (held.length === 0) return { outcome: 'ready' }
  if (event !== 'push' || !held.every((h) => Number.isFinite(h.readyAt))) return { outcome: 'refuse' }
  return { outcome: 'wait', readyAt: Math.max(...held.map((h) => h.readyAt)) }
}

const tell = (file, line) => { if (file) appendFileSync(file, `${line}\n`) }

async function check() {
  const held = []
  for (const pkg of publishablePackages()) {
    const verdict = soakVerdict(pkg.name, pkg.version, await npmTime(pkg.name))
    if (!verdict.ok) held.push(verdict)
  }
  const { outcome, readyAt } = soakOutcome(held, process.env.GITHUB_EVENT_NAME)
  if (outcome === 'ready') {
    tell(process.env.GITHUB_OUTPUT, 'ready=true')
    console.log(`npm-soak: every version to publish to latest soaked ${SOAK_HOURS} h on next (or is already published).`)
    return 0
  }
  const override = (process.env.NPM_SOAK_OVERRIDE ?? '').trim()
  const mark = override ? '::warning::' : outcome === 'wait' ? '::notice::' : '::error::'
  for (const h of held) console.log(`${mark}${h.reason}`)
  if (override) {
    tell(process.env.GITHUB_OUTPUT, 'ready=true')
    console.log(`::warning::Publishing to latest without the full soak. Reason given (NPM_SOAK_OVERRIDE): ${override}. Delete the variable after this release.`)
    return 0
  }
  if (outcome === 'wait') {
    const words = `Nothing was published to latest. The 48 h wait ends at ${new Date(readyAt).toISOString()}; start the Release workflow by hand after that.`
    console.log(`::notice::${words}`)
    tell(process.env.GITHUB_STEP_SUMMARY, words)
    return 0
  }
  console.log('Wait for the soak (docs/DEPLOYMENT.md "Staged npm release"), or for an urgent fix set the repo variable NPM_SOAK_OVERRIDE to the reason for this one release.')
  return 1
}

/** Pure. The packages whose workspace version is a soak build (after `changeset version --snapshot next`). */
export function nextBuilds(packages) {
  return packages.filter((p) => /-next\.\d+$/.test(p.version))
}

/**
 * Wait until npm serves every soak build. npm answers "published" before every registry mirror
 * has the version (2026-12-05: about 2-5 min), so a check right after publishing reads stale data.
 * @param {Array<{name: string, version: string}>} builds
 * @param {(name: string, version: string) => Promise<boolean>} exists
 * @returns {Promise<string[]>} the builds npm still does not serve, as name@version
 */
export async function waitPublished(builds, exists, { tries = 30, delayMs = 20_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let missing = builds
  for (let attempt = 1; attempt <= tries && missing.length > 0; attempt++) {
    const left = []
    for (const b of missing) if (!(await exists(b.name, b.version))) left.push(b)
    missing = left
    if (missing.length > 0 && attempt < tries) await sleep(delayMs)
  }
  return missing.map((b) => `${b.name}@${b.version}`)
}

export async function npmHasVersion(name, version) {
  try {
    const res = await fetch(`https://registry.npmjs.org/${name.replaceAll('/', '%2f')}/${encodeURIComponent(version)}`, { headers: { accept: 'application/json' }, cache: 'no-store' })
    await res.body?.cancel()
    return res.ok
  } catch {
    return false
  }
}

async function published() {
  const builds = nextBuilds(publishablePackages())
  if (builds.length === 0) {
    console.log('npm-soak: no -next build in this workspace, nothing to verify.')
    return 0
  }
  const missing = await waitPublished(builds, npmHasVersion)
  for (const b of builds) {
    const id = `${b.name}@${b.version}`
    console.log(missing.includes(id) ? `::error::${id} is not on npm after 10 minutes` : `npm-soak: ${id} is on npm`)
  }
  return missing.length === 0 ? 0 : 1
}

function changed(before) {
  const dirs = publishablePackages().map((p) => p.dir)
  if (!before || /^0+$/.test(before)) return 'yes'
  let out
  try {
    // --no-renames: a moved file lists its old path too, so code moved out of a package still counts.
    out = execFileSync('git', ['diff', '--name-only', '--no-renames', before, 'HEAD'], { encoding: 'utf8' })
  } catch {
    return 'yes'
  }
  return touchesPublishable(out.split('\n').filter(Boolean), dirs) ? 'yes' : 'no'
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2)
  if (args[0] === '--check') process.exit(await check())
  else if (args[0] === '--published') process.exit(await published())
  else if (args[0] === '--changed') console.log(changed(args[1]))
  else {
    console.error('usage: npm-soak.mjs --check | --published | --changed <before-sha>')
    process.exit(2)
  }
}
