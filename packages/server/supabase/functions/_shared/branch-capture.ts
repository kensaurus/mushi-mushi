/**
 * FILE: packages/server/supabase/functions/_shared/branch-capture.ts
 * PURPOSE: A fix's branch capture (ADR 0112), pure: which pages to take, the
 *          queued run's plan (`current_progress.kind = 'branch_capture'`), and
 *          the worker's claim target. Light on purpose: `api-ext` serves the
 *          claim and must not load the scorecard rubric (its upload budget).
 *
 *          The worker serves the fix's merge-base and its head in its sandbox
 *          with the app's own serve command, takes `pages` from both, and
 *          uploads them into the one run as /__base__/<path> and
 *          /__head__/<path> (screen-pair-db.ts reads them back).
 */

export const BRANCH_CAPTURE_TAKE = 'screens_branch'
/** Pages one branch capture takes per side: each is one judge call per side, and two on a drop. */
export const BRANCH_CAPTURE_MAX_PAGES = 8
/** A branch capture no worker took within this long ends: the fix row says so and offers Score again. */
export const BRANCH_CAPTURE_QUEUED_MS = 3 * 60 * 60_000
/** The viewport the default branch's checks use when the app sets none. */
export const BRANCH_CAPTURE_VIEWPORT = { width: 1280, height: 800 }

const ROUTE_SEG = /^[A-Za-z0-9._~-]+$/
const ROUTE_RE = /^\/[A-Za-z0-9._~\/-]{0,300}$/

/** Pure: a page route a file defines (Next.js app or pages router), or null. Dynamic segments cannot be opened. */
export function routeOfFile(filename: string): string | null {
  const f = filename.replace(/\\/g, '/')
  const app = /(?:^|\/)app\/(?:(.*)\/)?page\.(?:tsx|jsx|ts|js|mdx)$/.exec(f)
  const pages = !app ? /(?:^|\/)pages\/(.+)\.(?:tsx|jsx)$/.exec(f) : null
  let segs: string[]
  if (app) segs = (app[1] ?? '').split('/').filter(Boolean)
  else if (pages) {
    if (/(^|\/)(_app|_document|_error|api\/.*)$/.test(pages[1]!) || pages[1]!.startsWith('api/')) return null
    segs = pages[1]!.split('/').filter(Boolean)
    if (segs[segs.length - 1] === 'index') segs.pop()
  } else return null
  // Route groups "(marketing)" and parallel slots "@modal" are not in the URL.
  segs = segs.filter((s) => !/^\(.*\)$/.test(s) && !s.startsWith('@'))
  if (segs.some((s) => s.startsWith('[') || !ROUTE_SEG.test(s))) return null
  return `/${segs.join('/')}`
}

/** "SettingsPage.tsx" -> "settings"; "billing-panel.vue" -> "billing". */
function fileStem(filename: string): string {
  const base = filename.replace(/\\/g, '/').split('/').pop() ?? ''
  return base
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/(Page|View|Screen|Panel|Section|Card|Layout)$/i, '')
    .replace(/[-_](page|view|screen|panel|section|card|layout)$/i, '')
    .toLowerCase()
}

/**
 * Pure: the pages a fix's changed files touch, most likely first. A file that
 * defines a route gives that route; otherwise a known page whose last segment
 * names the file ("SettingsPage.tsx" -> /settings). The start page is always
 * taken (a layout or a shared component shows there). Then the app's most
 * visited pages fill the plan, so a shared change is still seen.
 */
export function pagesForDiff(files: readonly string[], knownPaths: readonly string[], max = BRANCH_CAPTURE_MAX_PAGES): string[] {
  const out: string[] = ['/']
  const add = (p: string | null) => {
    if (p && ROUTE_RE.test(p) && !out.includes(p) && out.length < max) out.push(p)
  }
  for (const f of files) add(routeOfFile(f))
  const known = knownPaths.filter((p) => ROUTE_RE.test(p))
  for (const f of files) {
    const stem = fileStem(f)
    if (stem.length < 3) continue
    for (const p of known) {
      const last = p.split('/').filter(Boolean).pop()?.toLowerCase() ?? ''
      if (last === stem || last.replace(/-/g, '') === stem.replace(/-/g, '')) add(p)
    }
  }
  for (const p of known) add(p)
  return out
}

/** Visited addresses this capture would have opened, but which are screens of a phone app in the same repository. */
export interface LeftOutAddresses {
  /** The phone app's folder. */
  app: string
  paths: string[]
  /** The change touches files of that app: its screens may have changed, and nobody looked at them. */
  changed: boolean
}

/**
 * Pure: the pages to take, without the phone app's screens, and which of those would have been taken.
 * `phone`: address to the folder of the app it belongs to (code-routes.ts phoneAppAddresses).
 */
export function planPages(files: readonly string[], knownPaths: readonly string[], phone: ReadonlyMap<string, string>, max = BRANCH_CAPTURE_MAX_PAGES): { paths: string[]; leftOut: LeftOutAddresses | null } {
  const dropped = pagesForDiff(files, knownPaths, max).filter((p) => p !== '/' && phone.has(p) && !files.some((f) => routeOfFile(f) === p))
  const paths = pagesForDiff(files, knownPaths.filter((p) => !phone.has(p)), max)
  if (dropped.length === 0) return { paths, leftOut: null }
  const app = phone.get(dropped[0]!)!
  return { paths, leftOut: { app, paths: dropped, changed: files.some((f) => (app ? f.startsWith(`${app}/`) : true)) } }
}

export interface BranchCaptureProgress {
  kind: 'branch_capture'
  /** The subject: a fix (ADR 0112) or a pull request's Mushi check (ADR 0116). Exactly one is set. */
  fix_attempt_id: string | null
  pr_check_id: string | null
  /** The fix's head commit: the gate reads the pair by it. */
  head_sha: string
  /** The branch the fix targets (its base); the worker serves the merge-base of it and the head. Null: the repo's default. */
  base_ref: string | null
  /** owner/repo */
  repo: string
  branch: string | null
  pages: Array<{ key: string; path: string; label: string }>
  viewport: { width: number; height: number }
  serve_command: string
  /** How the capture may sign in: a person pressed Score (ADR 0110 grant), the app's standing grant, or not at all. */
  sign_in: 'pressed' | 'standing' | null
  /** Why fewer pages were taken than the app has visits for; absent when none was left out. */
  left_out?: LeftOutAddresses | null
  /** The merge-base the worker served, written back with the upload. */
  base_sha?: string | null
}

const SHA_RE = /^[0-9a-f]{40}$/
const REPO_RE = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/
const REF_RE = /^[A-Za-z0-9._\/-]{1,200}$/

/** Pure: a queued run's plan, or null when it is not a branch capture (or is malformed: never claimed). */
export function readBranchCaptureProgress(raw: unknown): BranchCaptureProgress | null {
  const p = (raw ?? null) as Record<string, unknown> | null
  if (!p || p.kind !== 'branch_capture') return null
  const fix = typeof p.fix_attempt_id === 'string' && p.fix_attempt_id ? p.fix_attempt_id : null
  const pr = typeof p.pr_check_id === 'string' && p.pr_check_id ? p.pr_check_id : null
  // One subject, never both and never none.
  if ((fix === null) === (pr === null)) return null
  if (typeof p.head_sha !== 'string' || !SHA_RE.test(p.head_sha)) return null
  if (typeof p.repo !== 'string' || !REPO_RE.test(p.repo)) return null
  if (p.base_ref != null && (typeof p.base_ref !== 'string' || !REF_RE.test(p.base_ref))) return null
  if (typeof p.serve_command !== 'string' || !p.serve_command.trim() || p.serve_command.length > 300) return null
  if (!Array.isArray(p.pages) || p.pages.length < 1 || p.pages.length > BRANCH_CAPTURE_MAX_PAGES) return null
  const pages = (p.pages as Array<Record<string, unknown>>).filter((x) => typeof x?.path === 'string' && ROUTE_RE.test(x.path as string))
  if (pages.length !== p.pages.length) return null
  const v = (p.viewport ?? {}) as Record<string, unknown>
  const viewport = typeof v.width === 'number' && typeof v.height === 'number' ? { width: v.width, height: v.height } : BRANCH_CAPTURE_VIEWPORT
  return {
    kind: 'branch_capture',
    fix_attempt_id: fix,
    pr_check_id: pr,
    head_sha: p.head_sha,
    base_ref: (p.base_ref as string | null) ?? null,
    repo: p.repo,
    branch: typeof p.branch === 'string' ? p.branch : null,
    pages: pages.map((x) => ({ key: String(x.path), path: String(x.path), label: typeof x.label === 'string' && x.label ? x.label : String(x.path) })),
    viewport,
    serve_command: p.serve_command,
    sign_in: p.sign_in === 'pressed' || p.sign_in === 'standing' ? p.sign_in : null,
  }
}

/** Pure: the queued run's plan for a fix's head, or a pull request's (ADR 0116). */
export function newBranchCaptureProgress(input: {
  subject: { fixAttemptId: string } | { prCheckId: string }
  headSha: string
  baseRef: string | null
  repo: string
  branch: string | null
  paths: readonly string[]
  viewport?: { width: number; height: number } | null
  serveCommand: string
  signIn: 'pressed' | 'standing' | null
  leftOut?: LeftOutAddresses | null
}): BranchCaptureProgress {
  return {
    kind: 'branch_capture',
    fix_attempt_id: 'fixAttemptId' in input.subject ? input.subject.fixAttemptId : null,
    pr_check_id: 'prCheckId' in input.subject ? input.subject.prCheckId : null,
    head_sha: input.headSha,
    base_ref: input.baseRef,
    repo: input.repo,
    branch: input.branch,
    pages: input.paths.slice(0, BRANCH_CAPTURE_MAX_PAGES).map((path) => ({ key: path, path, label: path === '/' ? 'Start page' : path })),
    viewport: input.viewport ?? BRANCH_CAPTURE_VIEWPORT,
    serve_command: input.serveCommand,
    sign_in: input.signIn,
    ...(input.leftOut ? { left_out: input.leftOut } : {}),
  }
}

export interface BranchCaptureClaimTarget {
  runId: string
  platform: 'branch'
  repo: string
  headSha: string
  baseRef: string | null
  pages: Array<{ key: string; path: string; label: string }>
  viewport: { width: number; height: number }
  serveCommand: string
  account: { email: string; password: string; name: string } | null
}

/** Pure: what the worker's claim answer carries (the account only when a grant allowed one; never stored). */
export function branchCaptureClaimTarget(row: { local_run_id: string }, p: BranchCaptureProgress, account: BranchCaptureClaimTarget['account']): BranchCaptureClaimTarget {
  return { runId: row.local_run_id, platform: 'branch', repo: p.repo, headSha: p.head_sha, baseRef: p.base_ref, pages: p.pages, viewport: p.viewport, serveCommand: p.serve_command, account }
}
