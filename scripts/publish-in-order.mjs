#!/usr/bin/env node
/**
 * FILE: scripts/publish-in-order.mjs
 * PURPOSE: `changeset publish` in two rounds (BL-409). The CLI starts other packages of ours through npx,
 *          one of them (ux) at the exact version of its own release, and changesets publishes in no fixed
 *          order: ux came up to 217 seconds after the CLI, and until then `mushi ux` failed for everybody
 *          who updated. So the first round publishes everything else, then npm has to serve all of it, and
 *          only then come the CLI and the packages that install it.
 *
 *   node scripts/publish-in-order.mjs [arguments of `changeset publish`]
 *
 * changesets has no option to publish some packages. It skips one that says `"private": true`, so the
 * packages of the other round say that while it runs, and get their file back right after. Both rounds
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
import { npmHasVersion, publishablePackages, waitPublished } from './npm-soak.mjs'

/** The package that starts others of the same release. */
export const LAST = '@mushi-mushi/cli'

/** Pure. The packages in the order npm gets them: [first round, second round]. */
export function rounds(packages) {
  const last = new Set([LAST])
  for (let size = 0; size !== last.size;) {
    size = last.size
    for (const p of packages) if (Object.keys({ ...p.dependencies, ...p.peerDependencies }).some((d) => last.has(d))) last.add(p.name)
  }
  return [packages.filter((p) => !last.has(p.name)), packages.filter((p) => last.has(p.name))]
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

/** Exit code. A first round that failed, or that npm does not serve, stops before the CLI: an old CLI with an old ux works. */
export async function publishInOrder(packages, { publish, served, root, log = console.log }) {
  const [first, second] = rounds(packages)
  const code = without(second, publish, root)
  if (code !== 0) return code
  const missing = await served(first)
  if (missing.length > 0) {
    log(`::error::npm does not serve ${missing.join(', ')} yet, so ${second.map((p) => p.name).join(', ')} was not published. Run the release again.`)
    return 1
  }
  return without(first, publish, root)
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
