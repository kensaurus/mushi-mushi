#!/usr/bin/env node
/**
 * FILE: scripts/npm-next.mjs
 * PURPOSE: The previews on npm's `next` dist-tag. While changesets are pending, release.yml publishes
 *          what the version PR would release as `X.Y.Z-next.<datetime>`, for trying it out. Nothing
 *          waits for a preview: a version goes to `latest` as soon as the version PR merges (ADR 0062
 *          amendment 2026-12-30).
 *
 *   node scripts/npm-next.mjs --published
 *     Right after `pnpm release:next`. Every package the snapshot gave a -next version must be
 *     readable on npm within 10 minutes, else exit 1 (a publish that "succeeded" but never landed).
 *
 *   node scripts/npm-next.mjs --changed <before-sha>
 *     Prints "yes" when this push changed a publishable package or a changeset since <before-sha>
 *     (or <before-sha> is unknown), else "no". release.yml publishes a new snapshot only on "yes",
 *     so a docs or server push publishes nothing. Also "no" while a finished version is not on npm
 *     yet: `changeset publish --tag next` would upload that one too, and it would never be `latest`.
 *
 * The prerelease suffix comes from .changeset/config.json `snapshot` (`{tag}.{datetime}`).
 */

import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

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

/**
 * Pure. True when a changed path is a changeset or inside a publishable package's folder.
 * A package's own README.md does not count: it changes no code a user runs, and
 * docs-stats rewrites the monorepo counts in every package README whenever a
 * migration lands, which published two needless previews on 2026-12-10 (review r7).
 * The next build that changes code ships the README too.
 */
export function touchesPublishable(paths, packageDirs) {
  return paths.some(
    (p) =>
      (p.startsWith('.changeset/') && p.endsWith('.md')) ||
      packageDirs.some((d) => p === d || (p.startsWith(`${d}/`) && p !== `${d}/README.md`)),
  )
}

/** Pure. The packages whose workspace version is a preview (after `changeset version --snapshot next`). */
export function nextBuilds(packages) {
  return packages.filter((p) => /-next\.\d+$/.test(p.version))
}

/**
 * Wait until npm serves every preview. npm answers "published" before every registry mirror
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

/**
 * The finished versions npm does not have yet, as name@version. On 2026-12-30 a release was stopped,
 * the next push made a preview, and web, core and react-native went to `next` as finished versions:
 * the real release then found them "already published" and `latest` stayed old.
 */
export async function unreleased(packages, exists) {
  const previews = new Set(nextBuilds(packages))
  const found = await Promise.all(packages.filter((p) => !previews.has(p)).map(async (p) => (await exists(p.name, p.version)) ? [] : [`${p.name}@${p.version}`]))
  return found.flat()
}

/** True when npm can install the version: it is listed AND its file is there (2027-01-02: listed minutes before the file was). */
export async function npmHasVersion(name, version, fetch = globalThis.fetch) {
  try {
    const res = await fetch(`https://registry.npmjs.org/${name.replaceAll('/', '%2f')}/${encodeURIComponent(version)}`, { headers: { accept: 'application/json' }, cache: 'no-store' })
    if (!res.ok) {
      await res.body?.cancel()
      return false
    }
    const { dist } = await res.json()
    return (await fetch(dist.tarball, { method: 'HEAD', cache: 'no-store' })).ok
  } catch {
    return false
  }
}

async function published() {
  const builds = nextBuilds(publishablePackages())
  if (builds.length === 0) {
    console.log('npm-next: no -next build in this workspace, nothing to verify.')
    return 0
  }
  const missing = await waitPublished(builds, npmHasVersion)
  for (const b of builds) {
    const id = `${b.name}@${b.version}`
    console.log(missing.includes(id) ? `::error::${id} is not on npm after 10 minutes` : `npm-next: ${id} is on npm`)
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
  if (args[0] === '--published') process.exit(await published())
  else if (args[0] === '--changed') {
    const waiting = changed(args[1]) === 'yes' ? await unreleased(publishablePackages(), npmHasVersion) : null
    if (waiting?.length) console.error(`::warning::No preview: ${waiting.join(', ')} is finished and not on npm yet. Merge the version PR first.`)
    console.log(waiting?.length === 0 ? 'yes' : 'no')
  } else {
    console.error('usage: npm-next.mjs --published | --changed <before-sha>')
    process.exit(2)
  }
}
