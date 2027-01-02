#!/usr/bin/env node
/**
 * FILE: scripts/publish-in-order.mjs
 * PURPOSE: `changeset publish` in rounds (BL-409). The CLI starts other packages of ours through npx,
 *          one of them (ux) at the exact version of its own release, and changesets publishes in no fixed
 *          order: ux came up to 217 seconds after the CLI, and until then `mushi ux` failed for everybody
 *          who updated. So the first round publishes everything else, then npm has to serve all of it, and
 *          only then comes the CLI, and after npm serves that, the packages that install it: on 2027-01-02
 *          `mushi-mushi` was there minutes before the CLI it needs, and `npx mushi-mushi` failed for everybody.
 *
 *   node scripts/publish-in-order.mjs [arguments of `changeset publish`]
 *
 * changesets has no option to publish some packages. It skips one that says `"private": true`, so the
 * packages of the other rounds say that while it runs, and get their file back right after. All rounds
 * print changesets' own "New tag:" lines, which the release action reads.
 *
 * A run that is killed in the middle (the time limit of the job) leaves those files private. A runner that is
 * thrown away does not care; on a machine that is used again the next run would silently publish less, so it
 * refuses to start while a package is private in the working tree and not in git.
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { npmHasVersion, publishablePackages, waitPublished } from './npm-next.mjs'

/** The package that starts others of the same release. */
export const LAST = '@mushi-mushi/cli'

/** Pure. The packages in the order npm gets them, in rounds: everything else, the CLI, then what installs it, level by level. */
export function rounds(packages) {
  const last = new Set([LAST])
  for (let size = 0; size !== last.size;) {
    size = last.size
    for (const p of packages) if (Object.keys({ ...p.dependencies, ...p.peerDependencies }).some((d) => last.has(d))) last.add(p.name)
  }
  const out = [packages.filter((p) => !last.has(p.name))]
  const waits = (p, left) => Object.keys({ ...p.dependencies, ...p.peerDependencies }).some((d) => left.some((q) => q.name === d))
  for (let left = packages.filter((p) => last.has(p.name)); left.length > 0;) {
    const now = left.filter((p) => !waits(p, left))
    if (now.length === 0) throw new Error(`These packages install each other: ${left.map((p) => p.name).join(', ')}`)
    out.push(now)
    left = left.filter((p) => !now.includes(p))
  }
  return out
}

/** Runs `publish` while every package of `others` is private; their files are as before afterwards, whatever happens. */
export function without(others, publish, root = process.cwd()) {
  const before = others.map((p) => [join(root, p.dir, 'package.json'), readFileSync(join(root, p.dir, 'package.json'), 'utf8')])
  try {
    for (const [file, text] of before) writeFileSync(file, `${JSON.stringify({ ...JSON.parse(text), private: true }, null, 2)}\n`)
    return publish()
  } finally {
    for (const [file, text] of before) writeFileSync(file, text)
  }
}

/** The package files that are private in the working tree and not in the last commit: a killed run left them. */
export function leftPrivate(root = process.cwd()) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const isPrivate = (text) => JSON.parse(text).private === true
  return git('diff', '--name-only', '--relative', '--diff-filter=M', 'HEAD', '--', 'packages').split('\n')
    .filter((f) => f.endsWith('package.json') && existsSync(join(root, f)) && isPrivate(readFileSync(join(root, f), 'utf8')) && !isPrivate(git('show', `HEAD:./${f}`)))
}

/** Exit code. A round that failed, or that npm does not serve, stops the ones after it: old versions work with each other. */
export async function publishInOrder(packages, { publish, served, root, log = console.log }) {
  const all = rounds(packages)
  for (const [i, round] of all.entries()) {
    const code = without(packages.filter((p) => !round.includes(p)), publish, root)
    if (code !== 0) return code
    const rest = all.slice(i + 1).flat()
    const missing = rest.length > 0 ? await served(round) : []
    if (missing.length > 0) {
      log(`::error::npm does not serve ${missing.join(', ')} yet, so ${rest.map((p) => p.name).join(', ')} was not published. Run the release again.`)
      return 1
    }
  }
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const left = leftPrivate()
  if (left.length > 0) {
    console.error(`::error::An earlier run was stopped and left these packages private, so they would not be published: ${left.join(', ')}. Restore them with git checkout, then run this again.`)
    process.exit(1)
  }
  const packages = publishablePackages().map((p) => {
    const { dependencies, peerDependencies } = JSON.parse(readFileSync(join(p.dir, 'package.json'), 'utf8'))
    return { ...p, dependencies, peerDependencies }
  })
  process.exit(await publishInOrder(packages, {
    publish: () => spawnSync('pnpm', ['exec', 'changeset', 'publish', ...process.argv.slice(2)], { stdio: 'inherit' }).status ?? 1,
    served: (some) => waitPublished(some, npmHasVersion),
  }))
}
