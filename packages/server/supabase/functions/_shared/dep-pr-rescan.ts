/**
 * FILE: packages/server/supabase/functions/_shared/dep-pr-rescan.ts
 * PURPOSE: A pull request merged into the default branch that changed a lockfile or a dependency
 *          manifest (a Dependabot bump, a dependency update, a Mushi fix that pins a version) runs
 *          the vulnerability watch (ADR 0038) again for each app on that repo, once per PR.
 *          Before, the advisories the PR fixed stayed open until the next daily run at 05:25 UTC
 *          (user-walk 2026-12-06).
 *
 *          Once per PR: the run is recorded with `triggered_by = pr#<number>`, and a redelivered
 *          webhook finds it and does nothing; a redelivery while it runs meets vuln-watch's lease.
 *          While the operator's load freeze is on (automation_switches.load_frozen) the re-scan is
 *          skipped with a log line: the daily run checks the app anyway. An unknown freeze answer
 *          lets it run, as the other heavy actions do (load-freeze-gate.ts).
 *
 *          Only webhooks-github-indexer imports this, so `api` (at its deploy size limit) is not
 *          touched.
 */

import { lockfileKindFor } from './lockfiles/index.ts'

/** The manifests vuln-watch reads beside a lockfile (lockfiles/index.ts MANIFEST_FOR). */
const MANIFESTS: ReadonlySet<string> = new Set(['package.json', 'composer.json', 'pyproject.toml', 'go.mod'])
/** The folders vuln-watch never reads (vuln-watch-db.ts SKIP_DIR_RE). */
const SKIP_DIR_RE = /(?:^|\/)(?:node_modules|vendor|\.git|fixtures|__fixtures__|testdata|__mocks__|examples?)\//
/** Apps on one repo re-scanned for one PR; the daily run covers the rest. */
export const DEP_PR_MAX_PROJECTS = 5
/** Pages of 100 changed files read; a dependency PR touches a few. */
export const DEP_PR_FILE_PAGES = 3

/** The changed paths vuln-watch reads: lockfiles and the manifests beside them. */
export function dependencyFilesChanged(paths: readonly string[]): string[] {
  return paths.filter((p) => {
    if (SKIP_DIR_RE.test(p)) return false
    const base = p.slice(p.lastIndexOf('/') + 1)
    return lockfileKindFor(p) != null || MANIFESTS.has(base)
  })
}

/** The vuln-watch trigger (at most 20 characters) and the once-per-PR key. */
export function depPrTrigger(prNumber: number): string {
  return `pr#${prNumber}`
}

export interface DepPrFacts {
  repo: string
  number: number
  merged: boolean
  baseRef: string | null
  defaultBranch: string | null
  projectIds: readonly string[]
}

export interface DepPrRescanDeps {
  /** The PR's changed file paths; null when GitHub could not be read. */
  listFiles: () => Promise<string[] | null>
  loadFrozen: () => Promise<boolean | null>
  /** True when vuln-watch already ran for this project with this trigger. */
  alreadyScanned: (projectId: string, trigger: string) => Promise<boolean>
  invoke: (projectId: string, trigger: string) => void
  log: (message: string, fields: Record<string, unknown>) => void
}

export type DepPrSkip = 'not_merged' | 'not_default_branch' | 'no_project' | 'files_unread' | 'no_dependency_change' | 'load_frozen'

export async function rescanAfterDependencyMerge(
  pr: DepPrFacts,
  deps: DepPrRescanDeps,
): Promise<{ rescanned: string[]; skipped: DepPrSkip | null }> {
  const skip = (skipped: DepPrSkip) => ({ rescanned: [] as string[], skipped })
  if (!pr.merged) return skip('not_merged')
  // vuln-watch reads the default branch's head: a merge elsewhere changes nothing it sees.
  if (!pr.defaultBranch || pr.baseRef !== pr.defaultBranch) return skip('not_default_branch')
  if (pr.projectIds.length === 0) return skip('no_project')
  const files = await deps.listFiles().catch(() => null)
  if (!files) return skip('files_unread')
  const changed = dependencyFilesChanged(files)
  if (changed.length === 0) return skip('no_dependency_change')
  if ((await deps.loadFrozen().catch(() => null)) === true) {
    deps.log('vuln-watch re-scan skipped: load freeze is on; the daily run checks it', { repo: pr.repo, pr: pr.number })
    return skip('load_frozen')
  }
  const trigger = depPrTrigger(pr.number)
  const rescanned: string[] = []
  for (const projectId of pr.projectIds.slice(0, DEP_PR_MAX_PROJECTS)) {
    if (await deps.alreadyScanned(projectId, trigger).catch(() => false)) continue
    deps.invoke(projectId, trigger)
    rescanned.push(projectId)
  }
  if (rescanned.length > 0) deps.log('dependency PR merged: vuln-watch re-scan', { repo: pr.repo, pr: pr.number, files: changed.slice(0, 5), projects: rescanned.length })
  return { rescanned, skipped: null }
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

/** A PR's changed file names, up to DEP_PR_FILE_PAGES pages; null when the first page fails. */
export async function listPrFileNames(fetchFn: FetchLike, token: string, repo: string, prNumber: number): Promise<string[] | null> {
  const names: string[] = []
  for (let page = 1; page <= DEP_PR_FILE_PAGES; page++) {
    const res = await fetchFn(`https://api.github.com/repos/${repo}/pulls/${prNumber}/files?per_page=100&page=${page}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null)
    const body: unknown = res && res.ok ? await res.json().catch(() => null) : null
    if (!Array.isArray(body)) return page === 1 ? null : names
    for (const f of body) if (typeof (f as { filename?: unknown })?.filename === 'string') names.push((f as { filename: string }).filename)
    if (body.length < 100) break
  }
  return names
}

/** Ask vuln-watch to check one project now with this trigger, fire and forget (vuln-watch-invoke.ts). */
export function invokeVulnWatchWithTrigger(projectId: string, trigger: string, fetchFn: FetchLike = fetch): Promise<unknown> | null {
  const env = (globalThis as { Deno?: { env: { get(k: string): string | undefined } } }).Deno?.env
  const supabaseUrl = env?.get('SUPABASE_URL')
  const internalSecret = env?.get('MUSHI_INTERNAL_CALLER_SECRET') ?? env?.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !internalSecret) return null
  return fetchFn(`${supabaseUrl}/functions/v1/vuln-watch`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${internalSecret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId, trigger }),
  })
}
