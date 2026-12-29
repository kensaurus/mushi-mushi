/**
 * FILE: apps/admin/src/lib/repoCleanup.ts
 * PURPOSE: Wire types and plain-words labels for the Repo → Clean up tab
 *          (ADR 0051). Data: GET /v1/admin/projects/:id/repo-cleanup.
 */

import type { BadgeTone } from '../components/ui'

interface CleanupBranch {
  key: string
  branch: string
  headSha: string
  prNumber: number
  prState: 'merged' | 'closed'
  closedAt: string | null
  reason: string
  /** Its own PR was closed, and its change shipped in this merged PR (a release PR). */
  shippedIn?: number | null
}

export interface CleanupPr {
  key: string
  prNumber: number
  headSha: string
  branch: string
  fixAttemptId: string
  reportId: string | null
  why: Array<'superseded' | 'hold' | 'stale'>
  reason: string
  draft: boolean
  /** CI on its head commit (absent from older servers). */
  ci?: 'success' | 'failure' | 'pending' | 'none' | null
  updatedAt?: string | null
}

export interface CleanupRepo {
  repo: string
  error: string | null
  defaultBranch: string | null
  deleteBranchOnMerge: boolean | null
  canChangeSetting: boolean
  settingPending: boolean
  branches: CleanupBranch[]
  prs: CleanupPr[]
  kept: Array<{ key: string; reason: string }>
  keptCount: number
  gone: number
  truncated: boolean
}

type CleanupActionName = 'delete_branches' | 'close_prs' | 'set_delete_branch_on_merge' | 'restore_branches'
export type CleanupStatus = 'pending_approval' | 'approved' | 'rejected' | 'executing' | 'executed' | 'failed' | 'expired'

export interface CleanupItemResult {
  key: string
  outcome: 'done' | 'refused' | 'skipped' | 'failed' | 'not_run'
  detail: string
  branch?: string
  prNumber?: number
}

export interface CleanupAction {
  id: string
  action: CleanupActionName
  repo: string | null
  itemCount: number
  payload: { items?: Array<{ key: string; branch?: string; prNumber?: number; headSha?: string; sha?: string; reason?: string }> }
  payloadSha256: string
  reason: string | null
  status: CleanupStatus
  requestedBy: string
  requestedAt: string
  expiresAt: string | null
  executedAt: string | null
  result: { items?: CleanupItemResult[]; detail?: string; code?: string } | null
  error: string | null
}

interface RestorableItem {
  id: string
  /** The clean-up that deleted it (absent from older servers). */
  action_id?: string
  repo: string
  branch: string
  deleted_sha: string
  created_at: string
}

export interface CleanupView {
  projectId: string
  staleDays: number
  repos: CleanupRepo[]
  /** The bound repos, read one by one after the shell (`?shell=1`); absent from older servers. */
  repoNames?: string[]
  actions: CleanupAction[]
  restorable: RestorableItem[]
  migrationPending: boolean
  canDecide: boolean
  canRequest: boolean
  limits: { maxItems: number; perHour: number; approvalMinutes: number }
  raceNote: string
}

export const CLEANUP_STATUS: Record<CleanupStatus, { label: string; tone: BadgeTone }> = {
  pending_approval: { label: 'Waiting for approval', tone: 'warn' },
  approved: { label: 'Approved, not run', tone: 'info' },
  rejected: { label: 'Rejected', tone: 'neutral' },
  executing: { label: 'Running', tone: 'info' },
  executed: { label: 'Done', tone: 'ok' },
  failed: { label: 'Did not run', tone: 'danger' },
  expired: { label: 'Expired', tone: 'neutral' },
}

export const OUTCOME: Record<CleanupItemResult['outcome'], { label: string; tone: BadgeTone }> = {
  done: { label: 'Done', tone: 'ok' },
  refused: { label: 'Refused', tone: 'warn' },
  skipped: { label: 'Skipped', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'danger' },
  not_run: { label: 'Not run', tone: 'neutral' },
}

export const WHY_LABEL: Record<CleanupPr['why'][number], string> = {
  superseded: 'Replaced by a newer fix',
  hold: 'The AI review said hold',
  stale: 'No new commits',
}

/** A PR's CI in the row, so nobody closes a fix without seeing it. */
export const CI_LABEL: Record<NonNullable<CleanupPr['ci']>, { label: string; tone: BadgeTone }> = {
  success: { label: 'CI passing', tone: 'ok' },
  failure: { label: 'CI failing', tone: 'danger' },
  pending: { label: 'CI running', tone: 'info' },
  none: { label: 'No CI', tone: 'neutral' },
}

export function actionTitle(a: Pick<CleanupAction, 'action' | 'itemCount' | 'repo'>): string {
  const n = a.itemCount
  const s = n === 1 ? '' : 'es'
  switch (a.action) {
    case 'delete_branches':
      return `Delete ${n} branch${s} in ${a.repo ?? 'the repo'}`
    case 'close_prs':
      return `Close ${n} pull request${n === 1 ? '' : 's'} in ${a.repo ?? 'the repo'}`
    case 'restore_branches':
      return `Restore ${n} branch${s} in ${a.repo ?? 'the repo'}`
    default:
      return `Turn on automatic branch deletion in ${a.repo ?? 'the repo'}`
  }
}

export const shortSha = (sha: string | null | undefined) => (sha ? sha.slice(0, 7) : '')

export interface CleanupBlocker {
  /** The server's message, said once for every repo it applies to. */
  message: string
  repos: string[]
  /** The fix is a stored GitHub token (offer "Add token"). */
  needsToken: boolean
}

/**
 * The repos' errors grouped by message, so "No GitHub token is stored..." is
 * said once at the top of the tab with its fix, not as an amber box inside each
 * repository card under the explainer (fresh-eyes 2026-11-18).
 */
export function cleanupBlockers(repos: ReadonlyArray<Pick<CleanupRepo, 'repo' | 'error'>>): CleanupBlocker[] {
  const byMessage = new Map<string, string[]>()
  for (const r of repos) {
    if (!r.error) continue
    byMessage.set(r.error, [...(byMessage.get(r.error) ?? []), r.repo])
  }
  return [...byMessage.entries()].map(([message, list]) => ({
    message,
    repos: list,
    needsToken: /\btoken\b/i.test(message),
  }))
}

/** Where the app's GitHub token is stored. */
export const GITHUB_TOKEN_SETTINGS_PATH = '/integrations/config#platform-card-github'

const DONE_VERB: Record<CleanupActionName, string> = {
  delete_branches: 'deleted',
  close_prs: 'closed',
  restore_branches: 'restored',
  set_delete_branch_on_merge: 'turned on',
}

/**
 * One line for a clean-up's state, from its result when it ran: "Done · 2
 * deleted · 1 refused". A run's card said "Approved, not run" with a live
 * "Run now" until a reload (live walk 2026-12-01).
 */
export function runSummary(a: Pick<CleanupAction, 'action' | 'status' | 'result' | 'error'>): string {
  if (a.status === 'executing') return 'Running…'
  // Cut off part-way (the server ends it after ten minutes): some of it may have run.
  if (a.status === 'failed' && a.result?.code === 'RUN_STOPPED') return 'Stopped part-way'
  if (a.status === 'failed') return a.error ? `Did not run · ${a.error}` : 'Did not run'
  if (a.status !== 'executed') return CLEANUP_STATUS[a.status]?.label ?? a.status
  const items = a.result?.items ?? []
  if (items.length === 0) return 'Done'
  const n = (o: CleanupItemResult['outcome']) => items.filter((i) => i.outcome === o).length
  const parts = ['Done', `${n('done')} ${DONE_VERB[a.action] ?? 'done'}`]
  if (n('refused')) parts.push(`${n('refused')} refused`)
  if (n('skipped')) parts.push(`${n('skipped')} skipped`)
  if (n('failed')) parts.push(`${n('failed')} failed`)
  if (n('not_run')) parts.push(`${n('not_run')} not run`)
  return parts.join(' · ')
}

/** Keys of the items a run finished (outcome done). */
export function doneKeys(a: Pick<CleanupAction, 'result'>): string[] {
  return (a.result?.items ?? []).filter((i) => i.outcome === 'done').map((i) => i.key)
}

/**
 * The clean-up as the execute call answered it: the result at once (200), or
 * "running" from now (202), so the card follows the run without a reload.
 */
export function afterExecute(a: CleanupAction, answer: unknown, now: Date): CleanupAction | null {
  const d = (answer ?? {}) as { status?: string; result?: CleanupAction['result']; detail?: string }
  if (d.status === 'executing') return { ...a, status: 'executing', executedAt: now.toISOString(), result: null, error: null }
  if (d.result && typeof d.result === 'object') return { ...a, status: 'executed', executedAt: now.toISOString(), result: { ...d.result, detail: d.detail }, error: null }
  return null
}

/** Item keys whose PR closed or merged at least `days` days before `now` (closedAt; a shipped branch's is its release's merge). */
export function olderThanDays(items: ReadonlyArray<{ key: string; closedAt: string | null }>, days: number, now: Date): string[] {
  const cutoff = now.getTime() - days * 24 * 3600_000
  return items.filter((i) => i.closedAt && Date.parse(i.closedAt) <= cutoff).map((i) => i.key)
}

/**
 * The list the server stored is the one the person saw: same keys, same
 * commits. Approving anything else would approve a list nobody read.
 */
export function payloadMatches(
  shown: ReadonlyArray<{ key: string; headSha: string }>,
  stored: ReadonlyArray<{ key: string; headSha?: string }> | null | undefined,
): boolean {
  if (!stored || stored.length !== shown.length) return false
  const want = new Map(shown.map((s) => [s.key, s.headSha]))
  return stored.every((s) => want.has(s.key) && want.get(s.key) === s.headSha)
}

const TICKS_PREFIX = 'mushi.repoCleanup.ticks.'

/** @internal Exported for tests. sessionStorage key for one repo's ticks in one app. */
export function ticksStorageKey(projectId: string, repo: string): string {
  return `${TICKS_PREFIX}${projectId}.${repo}`
}

/**
 * Every ticked `repo|key` of this app kept in this tab (a browser reload wiped
 * them, live walk 2026-12-01). Empty when storage is blocked or broken.
 */
export function loadTicks(projectId: string, storage: Storage | null = safeSession()): Map<string, boolean> {
  const out = new Map<string, boolean>()
  if (!storage) return out
  try {
    const prefix = `${TICKS_PREFIX}${projectId}.`
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i)
      if (!k || !k.startsWith(prefix)) continue
      const repo = k.slice(prefix.length)
      const keys = JSON.parse(storage.getItem(k) ?? '[]') as unknown
      if (Array.isArray(keys)) for (const key of keys) if (typeof key === 'string') out.set(`${repo}|${key}`, true)
    }
  } catch {
    // Storage blocked or a broken value: start with nothing ticked.
  }
  return out
}

/** Write one app's ticks, one entry per repo; a repo with none is removed. Never throws. */
export function saveTicks(projectId: string, choices: ReadonlyMap<string, boolean>, storage: Storage | null = safeSession()): void {
  if (!storage) return
  try {
    const byRepo = new Map<string, string[]>()
    for (const [k, on] of choices) {
      const at = k.indexOf('|')
      if (at < 0) continue
      const repo = k.slice(0, at)
      if (!byRepo.has(repo)) byRepo.set(repo, [])
      if (on) byRepo.get(repo)!.push(k.slice(at + 1))
    }
    for (const [repo, keys] of byRepo) {
      const key = ticksStorageKey(projectId, repo)
      if (keys.length === 0) storage.removeItem(key)
      else storage.setItem(key, JSON.stringify(keys))
    }
  } catch {
    // Full or blocked storage: the ticks still work for this page.
  }
}

function safeSession(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null
  } catch {
    return null
  }
}
