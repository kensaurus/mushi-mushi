#!/usr/bin/env node
/**
 * bootstrap-new-packages.mjs
 *
 * PROBLEM: release.yml publishes with GitHub OIDC, and npm accepts that only
 * from a package's Trusted Publisher rule. A rule can only be added to a
 * package that exists, so the first version has to come from a person.
 *
 * SOLUTION: the person stages it from their own npm login and approves it with
 * 2FA (https://docs.npmjs.com/staged-publishing). No npm token is created.
 * Steps: docs/DEPLOYMENT.md §1.3.
 *
 * USAGE (cwd = repo root):
 *   node scripts/bootstrap-new-packages.mjs --check   # list new packages, exit 1 if any
 *   node scripts/bootstrap-new-packages.mjs --stage   # stage them; build them first
 *
 * --check is the guard in release.yml: it needs no login and stops the release
 * before `changeset publish` gets a misleading 404 for a new package.
 *
 * EXIT CODE:
 *   0 — every new package was staged (with --check: there is none)
 *   1 — nothing was staged, or a package failed (with --check: there is one)
 */

import { execSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = process.cwd()
const PUBLISH_ROOTS = ['packages']

/** npm makes this public the moment a new package is staged, before any approval. */
const PLACEHOLDER = '0.0.0-stage'

const checkOnly = process.argv.includes('--check')
if (!checkOnly && !process.argv.includes('--stage')) {
  console.error('Usage: node scripts/bootstrap-new-packages.mjs --check | --stage')
  process.exit(1)
}

/** Started by hand to stage, so a run that staged nothing is a failure. */
function nothingStaged(why) {
  console.error(`Nothing was staged: ${why}`)
  process.exit(1)
}

/** Walk a directory, yielding every package.json (skipping node_modules/dist). */
function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === '.turbo') continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) yield* walk(full)
    else if (entry === 'package.json') yield full
  }
}

/**
 * Whether npm has a real version of the package. Reads the public registry
 * directly (no npm CLI, no auth), so --check works in a job whose .npmrc only
 * carries setup-node's placeholder token.
 */
async function packageExistsOnNpm(name) {
  const url = `https://registry.npmjs.org/${name.replaceAll('/', '%2f')}`
  let last = ''
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { accept: 'application/vnd.npm.install-v1+json' } })
      if (res.status === 200) {
        const { versions = {} } = await res.json()
        return Object.keys(versions).some((v) => v !== PLACEHOLDER)
      }
      await res.body?.cancel()
      if (res.status === 404) return false
      last = `HTTP ${res.status}`
    } catch (err) {
      last = err instanceof Error ? err.message : String(err)
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 2000))
  }
  if (!checkOnly) nothingStaged(`npm gave no clear answer about ${name} (${last}).`)
  // Only a definite answer means "new". A registry hiccup must not block a
  // release over 33 lookups; a package that really is new still fails loudly
  // at the OIDC publish.
  console.log(`::warning::could not confirm ${name} on npm (${last}); assuming it exists`)
  return true
}

// Collect publishable package names that are NOT on npm yet.
const newPackages = []
for (const root of PUBLISH_ROOTS) {
  const absRoot = join(ROOT, root)
  try { statSync(absRoot) } catch { continue }
  for (const pkgPath of walk(absRoot)) {
    let pkg
    try { pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) } catch { continue }
    if (pkg.private === true) continue
    if (!pkg.version) continue
    if (!pkg.name?.match(/^(@[a-z0-9-]+\/)?[a-z0-9-]+/)) continue
    if (await packageExistsOnNpm(pkg.name)) continue
    newPackages.push({ pkgPath, pkg, dir: join(pkgPath, '..') })
  }
}

if (newPackages.length === 0) {
  if (!checkOnly) nothingStaged('npm already has every publishable package.')
  console.log('bootstrap-new-packages: all publishable packages already exist on npm.')
  process.exit(0)
}

if (checkOnly) {
  for (const { pkg } of newPackages) {
    console.log(`::error::${pkg.name} is not on npm yet, so the OIDC publish in release.yml cannot create it.`)
  }
  console.log(
    'A person has to stage and approve the first version, then add the Trusted Publisher rule: ' +
      'docs/DEPLOYMENT.md §1.3. Then re-run the release.',
  )
  process.exit(1)
}

const [major, minor] = execSync('npm --version', { encoding: 'utf8' }).trim().split('.').map(Number)
if (major < 11 || (major === 11 && minor < 15)) nothingStaged('npm 11.15.0 or later is needed; Node 24 brings one.')
try {
  execSync('npm whoami', { stdio: 'ignore' })
} catch {
  nothingStaged('nobody is logged in to npm. Run `npm login` first.')
}

let staged = 0
for (const { pkg, dir } of newPackages) {
  const out = mkdtempSync(join(tmpdir(), 'mushi-stage-'))
  try {
    // pnpm packs, because npm ships `workspace:^` as it stands: that broke
    // `npx @mushi-mushi/mcp` in 0.10.0.
    execSync(`pnpm pack --pack-destination "${out}"`, { cwd: dir, stdio: 'inherit' })
    const tarball = readdirSync(out).find((f) => f.endsWith('.tgz'))
    // Provenance needs CI. The flag wins over `publishConfig.provenance`.
    execSync(`npm stage publish ./${tarball} --access public --provenance=false`, { cwd: out, stdio: 'inherit' })
    staged++
  } catch (err) {
    console.error(`${pkg.name}@${pkg.version} was not staged: ${err.message}`)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

if (staged === 0) nothingStaged('see the errors above.')
console.log(
  `\nStaged ${staged} of ${newPackages.length}. They are not public until you approve them: ` +
    'npmjs.com → Staged Packages, or `npm stage approve <stage-id>`. Next steps: docs/DEPLOYMENT.md §1.3.',
)
if (staged < newPackages.length) process.exit(1)
