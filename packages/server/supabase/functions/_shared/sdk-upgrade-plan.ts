/**
 * FILE: packages/server/supabase/functions/_shared/sdk-upgrade-plan.ts
 * PURPOSE: Pure bump-plan logic for the `mushi-mushi` package and the scoped
 *          @mushi-mushi/* packages.
 *          Mirrors the CLI's `planUpgrade()` in packages/cli/src/upgrade.ts
 *          so both paths apply identical safety guards.
 *
 * Deno-compatible, no Node APIs.
 */

/** Strict semver guard (same as CLI) — never interpolate a registry version
 *  into a shell command or package.json unless it passes this test. */
const SAFE_SEMVER = /^\d+\.\d+\.\d+(-[\w.]+)?$/

const MUSHI_SCOPE = '@mushi-mushi/'

/** Never auto-bump more than this many majors ahead of the installed version. */
const MAX_MAJOR_JUMP = 1

/** Major-version component of a plain semver core (e.g. "2.3.1" → 2). */
function majorOf(version: string): number {
  const n = Number(version.split('.')[0])
  return Number.isFinite(n) ? n : 0
}

/** Scoped SDK → the `mushi-mushi` subpath that ships the same code. */
export const UMBRELLA_PATHS: Readonly<Record<string, string>> = {
  '@mushi-mushi/web': 'mushi-mushi',
  '@mushi-mushi/core': 'mushi-mushi/core',
  '@mushi-mushi/react': 'mushi-mushi/react',
  '@mushi-mushi/vue': 'mushi-mushi/vue',
  '@mushi-mushi/svelte': 'mushi-mushi/svelte',
  '@mushi-mushi/angular': 'mushi-mushi/angular',
  '@mushi-mushi/node': 'mushi-mushi/node',
}

/**
 * True for a `mushi-mushi` dependency below 1.0. Before ADR 0060 that package
 * was only the `npx mushi-mushi` setup command; the SDK ships in it from 1.x.
 * A host that lists `mushi-mushi@^0.8` to run the wizard has no SDK from it,
 * so detection, health and upgrade PRs ignore it. A spec with no version
 * (`workspace:`, `latest`, git) is not judged here.
 */
export function isUmbrellaLauncherOnly(name: string, spec: string | null | undefined): boolean {
  if (name !== 'mushi-mushi' || !spec) return false
  const m = /^[\^~>=<\sv]*(\d+)\./.exec(spec)
  return m ? Number(m[1]) === 0 : false
}

/** Package names the bump plan considers. */
export const UPGRADEABLE_PACKAGES = [
  // The one package users install (ADR 0060). Hosts that installed the scoped
  // packages below before keep getting them bumped.
  'mushi-mushi',
  '@mushi-mushi/core',
  '@mushi-mushi/web',
  '@mushi-mushi/react',
  '@mushi-mushi/vue',
  '@mushi-mushi/svelte',
  '@mushi-mushi/angular',
  '@mushi-mushi/react-native',
  '@mushi-mushi/capacitor',
  '@mushi-mushi/cli',
  '@mushi-mushi/mcp',
  '@mushi-mushi/node',
] as const

export type UpgradeablePackage = (typeof UPGRADEABLE_PACKAGES)[number]

export interface BumpEntry {
  package: string
  from: string
  to: string
  /**
   * Set for a scoped SDK whose code also ships in `mushi-mushi`: the umbrella
   * import path (e.g. `mushi-mushi/react`) the PR body points to. A pointer,
   * not a migration: the scoped package keeps working.
   */
  umbrellaPath?: string
  /** package.json the bump was made in. Set by the runner, not computeBumpPlan. */
  path?: string
}

export interface BumpPlan {
  /** Packages that will be bumped. */
  bumps: BumpEntry[]
  /** Parsed package.json with bumped deps applied. */
  updatedPkg: Record<string, unknown>
}

/** Directories a repo marks retired with an `ARCHIVED.md`. */
export function archivedDirsFrom(paths: string[]): Set<string> {
  const dirs = new Set<string>()
  for (const p of paths) {
    const m = /^(.*)\/ARCHIVED\.md$/i.exec(p)
    if (m) dirs.add(m[1])
  }
  return dirs
}

/**
 * True when a file sits in an archived directory. glot.it's retired
 * apps/mobile (no lockfile, not a workspace) was getting bump commits.
 */
export function isUnderArchivedDir(path: string, archived: Set<string>): boolean {
  for (const dir of archived) {
    if (path.startsWith(`${dir}/`)) return true
  }
  return false
}

/** Return true when `version` is a plain semver specifier (not workspace:/file:/git). */
function isRegistrySpecifier(version: string): boolean {
  const core = version.replace(/^[\^~>=<\s*]+/, '').trim()
  return /^\d/.test(core)
}

/**
 * Given a parsed `package.json` and a map of `package → latestVersion`,
 * return the list of bumps and the updated package.json content.
 *
 * Non-registry specifiers (workspace:, file:, link:, git URLs, dist-tags)
 * are never replaced — same guard as the CLI.
 */
export function computeBumpPlan(
  pkg: Record<string, unknown>,
  latestVersions: Record<string, string>,
): BumpPlan {
  const deps = (pkg.dependencies ?? {}) as Record<string, string>
  const devDeps = (pkg.devDependencies ?? {}) as Record<string, string>

  const bumps: BumpEntry[] = []
  const newDeps = { ...deps }
  const newDevDeps = { ...devDeps }

  const processSection = (section: Record<string, string>, target: Record<string, string>) => {
    for (const name of UPGRADEABLE_PACKAGES) {
      if (!(name in section)) continue
      const current = section[name]
      if (!isRegistrySpecifier(current)) continue
      // The pre-1.0 launcher is a wizard devDependency, not the SDK: bumping it
      // to the umbrella would add the whole SDK to the host (ADR 0060).
      if (isUmbrellaLauncherOnly(name, current)) continue

      const currentCore = current.replace(/^[\^~>=<\s*]+/, '').trim()
      const latest = latestVersions[name]
      if (!latest || !SAFE_SEMVER.test(latest)) continue

      // Only bump if latest is strictly newer.
      if (!isNewerSemver(latest, currentCore)) continue

      // Supply-chain guard: never auto-bump more than one major ahead of the
      // installed version. A poisoned/compromised npm `latest` (e.g. a hijacked
      // 1.x → 99.0.0) is quarantined here so it can never be written into an
      // automated upgrade PR. Mirrors shouldQuarantineCatalogVersion's policy.
      if (majorOf(latest) - majorOf(currentCore) > MAX_MAJOR_JUMP) continue

      // Preserve the specifier prefix (^, ~, etc.) when present.
      const prefix = current.match(/^([\^~>=<]+)/)?.[1] ?? ''
      target[name] = `${prefix}${latest}`

      bumps.push({
        package: name,
        from: currentCore,
        to: latest,
        ...(UMBRELLA_PATHS[name] ? { umbrellaPath: UMBRELLA_PATHS[name] } : {}),
      })
    }
  }

  processSection(deps, newDeps)
  processSection(devDeps, newDevDeps)

  // A root `overrides` / `resolutions` pin left behind makes `npm install`
  // fail with EOVERRIDE (solo-boss-cloud-documentation#677). Move a pin only
  // when this plan bumps the same package, so a deliberate pin on a package
  // we are not touching stays put.
  const bumped = new Map(bumps.map((b) => [b.package, b.to]))
  const bumpPins = (section: unknown): Record<string, unknown> | null => {
    if (!section || typeof section !== 'object' || Array.isArray(section)) return null
    const next = { ...(section as Record<string, unknown>) }
    let changed = false
    for (const [name, to] of bumped) {
      const current = next[name]
      if (typeof current !== 'string' || !isRegistrySpecifier(current)) continue
      const prefix = current.match(/^([\^~>=<]+)/)?.[1] ?? ''
      next[name] = `${prefix}${to}`
      changed = true
    }
    return changed ? next : null
  }
  const overrides = bumpPins(pkg.overrides)
  const resolutions = bumpPins(pkg.resolutions)
  const pnpmSection = pkg.pnpm as Record<string, unknown> | undefined
  const pnpmOverrides = bumpPins(pnpmSection?.overrides)

  const updatedPkg = {
    ...pkg,
    ...(Object.keys(deps).length > 0 ? { dependencies: newDeps } : {}),
    ...(Object.keys(devDeps).length > 0 ? { devDependencies: newDevDeps } : {}),
    ...(overrides ? { overrides } : {}),
    ...(resolutions ? { resolutions } : {}),
    ...(pnpmOverrides ? { pnpm: { ...pnpmSection, overrides: pnpmOverrides } } : {}),
  }

  return { bumps, updatedPkg }
}

/**
 * Compare two plain semver strings (no range prefix).
 * Returns true when `candidate` is strictly greater than `current`.
 * Falls back to false on any parse error so a malformed registry entry
 * never triggers a bump.
 */
export function isNewerSemver(candidate: string, current: string): boolean {
  try {
    const parse = (v: string) => v.split('.').map(Number)
    const [caMaj, caMin, caPat] = parse(candidate)
    const [cuMaj, cuMin, cuPat] = parse(current)
    if (isNaN(caMaj) || isNaN(cuMaj)) return false
    if (caMaj !== cuMaj) return caMaj > cuMaj
    if (caMin !== cuMin) return caMin > cuMin
    return caPat > cuPat
  } catch {
    return false
  }
}

/**
 * Fetch the latest stable version of a single npm package.
 * Calls the public npm registry; returns null on any failure.
 */
export async function fetchLatestNpmVersion(
  packageName: string,
  timeoutMs = 5000,
): Promise<string | null> {
  try {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    const res = await fetch(
      `https://registry.npmjs.org/${encodeURIComponent(packageName)}/latest`,
      {
        headers: { Accept: 'application/json' },
        signal: ac.signal,
      },
    )
    clearTimeout(timer)
    if (!res.ok) return null
    const body = (await res.json()) as { version?: string }
    const version = body.version
    return version && SAFE_SEMVER.test(version) ? version : null
  } catch {
    return null
  }
}

/**
 * Fetch latest versions for `mushi-mushi` and every known @mushi-mushi/* package in parallel.
 * Returns a map of package name → latest version (omits failures).
 */
export async function fetchAllLatestVersions(): Promise<Record<string, string>> {
  const results = await Promise.allSettled(
    UPGRADEABLE_PACKAGES.map(async (name) => {
      const v = await fetchLatestNpmVersion(name)
      return { name, version: v }
    }),
  )

  const map: Record<string, string> = {}
  for (const r of results) {
    if (r.status === 'fulfilled' && r.value.version) {
      map[r.value.name] = r.value.version
    }
  }
  return map
}

/** One `mushi-mushi` / `@mushi-mushi/*` dependency a package.json declares. */
export interface DeclaredSdkDep {
  package: string
  spec: string
  path: string
}

/** Every Mushi dependency a package.json lists, bumpable or not (for the no-PR reason). */
export function declaredMushiDeps(pkg: Record<string, unknown>, path: string): DeclaredSdkDep[] {
  const out: DeclaredSdkDep[] = []
  for (const key of ['dependencies', 'devDependencies'] as const) {
    const section = pkg[key]
    if (!section || typeof section !== 'object') continue
    for (const name of UPGRADEABLE_PACKAGES) {
      const spec = (section as Record<string, unknown>)[name]
      if (typeof spec !== 'string' || isUmbrellaLauncherOnly(name, spec)) continue
      out.push({ package: name, spec, path })
    }
  }
  return out
}

export interface NoBumpScan {
  declared: DeclaredSdkDep[]
  latest: Record<string, string>
  /** package.json files read. */
  scanned: number
  /** package.json files found but not read (the per-run file cap). */
  notRead: number
  /** Folders skipped because they carry an ARCHIVED.md. */
  archivedSkipped: number
}

/**
 * The true reason an upgrade run opened no PR, in one line a person can act
 * on. It used to be "already at the latest version" for every case, and the
 * console guessed "often a workspace:* monorepo" on top of it, even when the
 * repo was current and only the live app was behind.
 */
export function describeNoBumpReason(scan: NoBumpScan): string {
  const atLatest: string[] = []
  const heldBack: string[] = []
  const notRegistry: string[] = []
  const unknownLatest: string[] = []
  for (const d of scan.declared) {
    const core = d.spec.replace(/^[\^~>=<\s*]+/, '').trim()
    const where = `${d.package} ${d.spec} (${d.path})`
    if (!isRegistrySpecifier(d.spec)) {
      notRegistry.push(where)
      continue
    }
    const latest = scan.latest[d.package]
    if (!latest) unknownLatest.push(where)
    else if (isNewerSemver(latest, core)) heldBack.push(`${where}, latest ${latest}`)
    else atLatest.push(where)
  }
  const parts: string[] = []
  if (atLatest.length) parts.push(`The repo already declares the latest: ${atLatest.join('; ')}.`)
  if (heldBack.length) {
    parts.push(`Held back by the one-major-at-a-time guard: ${heldBack.join('; ')}.`)
  }
  if (notRegistry.length) {
    parts.push(`Not a version number, so never rewritten: ${notRegistry.join('; ')}.`)
  }
  if (unknownLatest.length) {
    parts.push(`npm did not answer with a latest version for: ${unknownLatest.join('; ')}. Try again later.`)
  }
  if (!scan.declared.length) {
    parts.push(`No mushi-mushi package was found in the ${scan.scanned} package.json file${scan.scanned === 1 ? '' : 's'} read.`)
  }
  const unchecked: string[] = []
  if (scan.notRead > 0) unchecked.push(`${scan.notRead} more package.json file${scan.notRead === 1 ? '' : 's'} not read (limit per run)`)
  if (scan.archivedSkipped > 0) {
    unchecked.push(`${scan.archivedSkipped} archived folder${scan.archivedSkipped === 1 ? '' : 's'} skipped`)
  }
  if (unchecked.length) parts.push(`Not checked: ${unchecked.join('; ')}.`)
  return parts.join(' ')
}
