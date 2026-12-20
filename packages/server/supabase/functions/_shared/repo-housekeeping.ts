/**
 * FILE: packages/server/supabase/functions/_shared/repo-housekeeping.ts
 * PURPOSE: Which branches and pull requests a repo clean-up may touch (ADR
 *          0051, console ops plan P4). Pure: the routes read the database and
 *          GitHub, this file decides.
 *
 * Branches. Only a branch Mushi itself recorded (fix_attempts, release_trains,
 * ux_runs, sdk_upgrade_jobs, ci_cost_fix_jobs), never one picked by its name.
 * It is a candidate when all of these hold:
 *   - its pull request (the recorded number, head = this branch in this repo)
 *     is merged or closed;
 *   - the branch still points at that pull request's last commit (nothing was
 *     pushed after it closed);
 *   - it is not the default branch, not protected, not the head or the base
 *     of any open pull request;
 *   - no Mushi row on it is still running (an agent about to push);
 *   - it is not already in a clean-up waiting for a decision.
 *
 * Pull requests. Only open PRs of Mushi's fix attempts (they have a report to
 * keep the reason on, and an AI review). A candidate when any of:
 *   - superseded: a newer attempt for the same report has an open or merged PR;
 *   - hold: the latest AI review said hold about the PR's current head
 *     (a hold about an older head is stale and does not count);
 *   - stale: its newest commit is older than `staleDays` (the commit date,
 *     not the push date: GitHub does not list pushes).
 *   Never one riding a release train, or whose fix is still running or has a
 *   cloud review follow-up or a merge-queue conflict agent working on it.
 *
 * The item each preview lists carries the commit it was decided on; the
 * approval covers that exact list, and the run refuses an item whose commit
 * moved (repo-housekeeping-run.ts).
 *
 * No imports: vitest loads this file directly.
 */

/**
 * At most this many items in one clean-up action. It was 50: glot.it had 336
 * branches to delete, four presses each round (live walk 2026-12-01). The run
 * deletes in checked batches (repo-housekeeping-run.ts), so 200 fit its time.
 */
export const MAX_HOUSEKEEPING_ITEMS = 200
/** At most this many clean-up actions an hour per app (asked, and run). */
export const HOUSEKEEPING_ACTIONS_PER_HOUR = 5
export const DEFAULT_STALE_DAYS = 14
export const MIN_STALE_DAYS = 7
export const MAX_STALE_DAYS = 90

export const SHA_RE = /^[0-9a-f]{40}$/
/** owner/name, as GitHub allows them. */
export const REPO_FULL_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
/** A branch name Mushi will put in a URL path or a ref: git's rules, minus anything odd. */
export const BRANCH_RE = /^(?!\/)(?!.*\/\/)(?!.*\.\.)(?!.*@\{)(?!.*\/$)(?!.*\.lock$)[A-Za-z0-9._/+-]{1,255}$/

export type RecordedSource = 'fix_attempt' | 'release_train' | 'ux_run' | 'sdk_upgrade' | 'ci_cost_fix'

export interface RecordedBranch {
  source: RecordedSource
  sourceId: string
  /** owner/name, lower case. */
  repo: string
  branch: string
  prNumber: number | null
  /** The row is still working (an agent or job may push to this branch). */
  active: boolean
  /**
   * The fix's own PR was closed, and its change shipped in this merged PR (a
   * release PR; fix_attempts.merged_via_pr_number). The branch is then as
   * done as a merged one.
   */
  shippedIn?: number | null
  /** When that PR merged (the fix's merged_at). */
  shippedAt?: string | null
}

export interface GhBranch {
  name: string
  sha: string
  protected: boolean
}

export interface GhPull {
  number: number
  state: 'open' | 'closed'
  merged: boolean
  draft: boolean
  headRef: string
  /** owner/name of the head repository, lower case; null when the fork is gone. */
  headRepo: string | null
  headSha: string
  baseRef: string
  closedAt: string | null
  mergedAt: string | null
  /** Last activity on the PR (GitHub's updated_at); absent on older reads. */
  updatedAt?: string | null
  /** GitHub login that opened it. */
  author?: string | null
}

/** CI on a PR's head commit (GitHub's status check rollup): every check, required or not. */
export type PrCiState = 'success' | 'failure' | 'pending' | 'none'

export interface FixAttemptPr {
  id: string
  reportId: string | null
  repo: string
  prNumber: number
  createdAt: string
  /** pending / running: the agent may still push. */
  active: boolean
  merged: boolean
}

export interface ReviewRow {
  fixAttemptId: string
  verdict: string | null
  headSha: string | null
  summary: string | null
  at: string
}

export interface RepoFacts {
  repo: string
  defaultBranch: string
  /** Every branch GitHub listed, with its tip. */
  branches: GhBranch[]
  /** Every open pull request (all heads, Mushi's or not). */
  openPulls: GhPull[]
  /** Closed pull requests by number, for the recorded ones. */
  closedPulls: Map<number, GhPull>
  /** Recorded PR numbers Mushi did not look up this time (past its read cap). */
  unreadPulls?: Set<number>
  /** Recorded PR numbers GitHub did not find, or did not answer for. */
  missingPulls?: Set<number>
  /** Head commit date of each open PR, by number (null when not read). */
  headCommitAt: Map<number, string | null>
  /** CI of each open PR's head commit, by number (absent when not read). */
  ciState?: Map<number, PrCiState>
  /** The listing stopped at its page cap: some branches may be missing. */
  truncated: boolean
}

export interface BranchCandidate {
  key: string
  branch: string
  headSha: string
  prNumber: number
  prState: 'merged' | 'closed'
  closedAt: string | null
  sources: Array<{ source: RecordedSource; id: string }>
  reason: string
  /** The merged PR that shipped this branch's change, when its own PR was closed (release flow). */
  shippedIn?: number | null
}

export interface PrCandidate {
  key: string
  prNumber: number
  headSha: string
  branch: string
  fixAttemptId: string
  reportId: string | null
  why: Array<'superseded' | 'hold' | 'stale'>
  reason: string
  draft: boolean
  /** CI on its head commit; null when GitHub did not say. Nothing is ticked for the person: they choose. */
  ci: PrCiState | null
  updatedAt: string | null
}

export interface KeptItem {
  key: string
  reason: string
}

export const branchKey = (branch: string) => `branch:${branch}`
export const prKey = (n: number) => `pr:${n}`
export const SETTING_KEY = 'setting:delete_branch_on_merge'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/**
 * The console's date format in a reason: "9 Nov", or "9 Nov 2025" in another
 * year (re-check 2026-12-01, N7: Clean up said "2026-11-09" beside Screens'
 * "1 Dec 22:07"). UTC: the reason is written on the server, before anyone
 * reads it in their own time zone.
 * @internal Exported for tests.
 */
export function reasonDay(iso: string | null, now: Date = new Date()): string {
  const d = iso ? new Date(iso) : null
  if (!d || Number.isNaN(d.getTime())) return 'an unknown date'
  const year = d.getUTCFullYear() === now.getUTCFullYear() ? '' : ` ${d.getUTCFullYear()}`
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${year}`
}

const day = (iso: string | null) => reasonDay(iso)

/** Repo-qualified head check: a fork's PR with the same branch name is not this branch's PR. */
export function isHeadOf(pull: GhPull, repo: string, branch: string): boolean {
  return pull.headRef === branch && (pull.headRepo ?? '').toLowerCase() === repo.toLowerCase()
}

/**
 * Why this branch may not be deleted now, or null. The same rules run at
 * preview and again at execute, on fresh reads.
 */
export function branchRefusal(
  input: { repo: string; branch: string; defaultBranch: string; protectedBranch: boolean; openPulls: GhPull[] },
): string | null {
  const { repo, branch } = input
  if (branch === input.defaultBranch) return 'It is the default branch.'
  if (input.protectedBranch) return 'It is a protected branch.'
  const head = input.openPulls.find((p) => isHeadOf(p, repo, branch))
  if (head) return `It is the head of open pull request #${head.number}.`
  const base = input.openPulls.find((p) => p.baseRef === branch)
  if (base) return `Open pull request #${base.number} targets it; deleting it would close that pull request.`
  return null
}

export function branchCandidates(
  facts: RepoFacts,
  recorded: RecordedBranch[],
  pending: Set<string>,
): { candidates: BranchCandidate[]; kept: KeptItem[]; gone: number } {
  const repo = facts.repo.toLowerCase()
  const tips = new Map(facts.branches.map((b) => [b.name, b]))
  const byBranch = new Map<string, RecordedBranch[]>()
  for (const r of recorded) {
    if (r.repo.toLowerCase() !== repo || !BRANCH_RE.test(r.branch)) continue
    byBranch.set(r.branch, [...(byBranch.get(r.branch) ?? []), r])
  }
  const candidates: BranchCandidate[] = []
  const kept: KeptItem[] = []
  let gone = 0
  for (const [branch, rows] of [...byBranch.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const key = branchKey(branch)
    const tip = tips.get(branch)
    if (!tip) {
      gone++
      continue
    }
    const refused = branchRefusal({ repo, branch, defaultBranch: facts.defaultBranch, protectedBranch: tip.protected, openPulls: facts.openPulls })
    if (refused) {
      kept.push({ key, reason: refused })
      continue
    }
    if (rows.some((r) => r.active)) {
      kept.push({ key, reason: 'A Mushi Mushi run on this branch is still going.' })
      continue
    }
    if (pending.has(key)) {
      kept.push({ key, reason: 'Already in a clean-up waiting for a decision.' })
      continue
    }
    // The newest recorded PR whose head is this branch and that GitHub reports closed.
    const numbers = [...new Set(rows.map((r) => r.prNumber).filter((n): n is number => typeof n === 'number' && n > 0))].sort((a, b) => b - a)
    const pull = numbers.map((n) => facts.closedPulls.get(n)).find((p): p is GhPull => !!p && isHeadOf(p, repo, branch))
    if (!pull) {
      kept.push({ key, reason: whyNoClosedPull(facts, numbers, branch) })
      continue
    }
    if (pull.headSha !== tip.sha) {
      kept.push({ key, reason: `It has commits pushed after pull request #${pull.number} closed.` })
      continue
    }
    // Closed on GitHub, but its change shipped in a release PR: as done as a merged one.
    const shipped = pull.merged ? null : rows.find((r) => r.prNumber === pull.number && r.shippedIn) ?? null
    candidates.push({
      key,
      branch,
      headSha: tip.sha,
      prNumber: pull.number,
      prState: pull.merged || shipped ? 'merged' : 'closed',
      closedAt: shipped?.shippedAt ?? pull.mergedAt ?? pull.closedAt,
      sources: rows.map((r) => ({ source: r.source, id: r.sourceId })),
      reason: pull.merged
        ? `Pull request #${pull.number} was merged on ${day(pull.mergedAt)}; the branch still points at its last commit.`
        : shipped
          ? `Pull request #${pull.number} shipped in #${shipped.shippedIn} on ${day(shipped.shippedAt ?? pull.closedAt)}; the branch still points at its last commit.`
          : `Pull request #${pull.number} was closed without merging on ${day(pull.closedAt)}; the branch still points at its last commit.`,
      ...(shipped ? { shippedIn: shipped.shippedIn } : {}),
    })
  }
  return { candidates, kept, gone }
}

/**
 * Why a recorded branch has no closed PR to go by, one reason per case. It
 * was one sentence for two cases ("not closed on GitHub, or Mushi could not
 * read it") on 307 rows (live walk 2026-12-01).
 */
function whyNoClosedPull(facts: RepoFacts, numbers: number[], branch: string): string {
  if (numbers.length === 0) return 'Mushi Mushi recorded no pull request for it.'
  const open = facts.openPulls.find((p) => numbers.includes(p.number))
  if (open) return `Its pull request #${open.number} is still open on GitHub.`
  const other = numbers.map((n) => facts.closedPulls.get(n)).find((p): p is GhPull => !!p)
  if (other && other.headRef === branch) return `Pull request #${other.number} came from a fork with the same branch name, so this branch is not its own.`
  if (other) return `Pull request #${other.number} was opened from another branch (${other.headRef}), so this branch is not its own.`
  const unread = numbers.find((n) => facts.unreadPulls?.has(n))
  if (unread) return `Not checked this time: pull request #${unread} is older than the ones Mushi Mushi reads in one go. Refresh after a clean-up to check more.`
  const missing = numbers.find((n) => facts.missingPulls?.has(n))
  if (missing) return `GitHub did not find pull request #${missing}, or did not answer.`
  return `Pull request #${numbers[0]} is not closed on GitHub.`
}

export function prCandidates(
  facts: RepoFacts,
  attempts: FixAttemptPr[],
  reviews: ReviewRow[],
  opts: { staleDays: number; now: Date; riding: Set<number>; pending: Set<string>; activeBranches: Set<string> },
): { candidates: PrCandidate[]; kept: KeptItem[] } {
  const repo = facts.repo.toLowerCase()
  const open = new Map(facts.openPulls.map((p) => [p.number, p]))
  const mine = attempts.filter((a) => a.repo.toLowerCase() === repo)
  const latestReview = new Map<string, ReviewRow>()
  for (const r of reviews) {
    const cur = latestReview.get(r.fixAttemptId)
    if (!cur || Date.parse(r.at) > Date.parse(cur.at)) latestReview.set(r.fixAttemptId, r)
  }
  const staleBefore = opts.now.getTime() - opts.staleDays * 24 * 3600_000
  const candidates: PrCandidate[] = []
  const kept: KeptItem[] = []
  const seen = new Set<number>()
  for (const a of [...mine].sort((x, y) => x.prNumber - y.prNumber)) {
    const pull = open.get(a.prNumber)
    if (!pull || seen.has(a.prNumber)) continue
    seen.add(a.prNumber)
    if (!isHeadOf(pull, repo, pull.headRef)) continue
    const key = prKey(a.prNumber)
    if (a.active || opts.activeBranches.has(pull.headRef)) {
      kept.push({ key, reason: 'A Mushi Mushi run on this pull request is still going.' })
      continue
    }
    if (opts.riding.has(a.prNumber)) {
      kept.push({ key, reason: 'It is riding a release train.' })
      continue
    }
    if (opts.pending.has(key)) {
      kept.push({ key, reason: 'Already in a clean-up waiting for a decision.' })
      continue
    }
    const ci = facts.ciState?.get(a.prNumber) ?? null
    // A fix whose CI passes may still be merged: never offer to close it.
    if (ci === 'success') {
      kept.push({ key, reason: 'Its CI passes, so it may still be merged.' })
      continue
    }
    const why: PrCandidate['why'] = []
    const words: string[] = []
    const newer = mine
      .filter((b) => b.id !== a.id && a.reportId && b.reportId === a.reportId && Date.parse(b.createdAt) > Date.parse(a.createdAt) && b.prNumber !== a.prNumber && (b.merged || open.has(b.prNumber)))
      .sort((x, y) => Date.parse(y.createdAt) - Date.parse(x.createdAt))[0]
    if (newer) {
      why.push('superseded')
      words.push(`a newer fix for the same report is ${newer.merged ? 'merged' : 'open'} as #${newer.prNumber}`)
    }
    const review = latestReview.get(a.id)
    if (review?.verdict === 'hold' && review.headSha && review.headSha === pull.headSha) {
      why.push('hold')
      words.push(`the AI review said hold about this commit${review.summary ? ` (${review.summary.slice(0, 160)})` : ''}`)
    }
    const at = facts.headCommitAt.get(a.prNumber) ?? null
    if (at && Date.parse(at) < staleBefore) {
      why.push('stale')
      words.push(`no new commit since ${day(at)}`)
    }
    if (why.length === 0) continue
    candidates.push({
      key,
      prNumber: a.prNumber,
      headSha: pull.headSha,
      branch: pull.headRef,
      fixAttemptId: a.id,
      reportId: a.reportId,
      why,
      draft: pull.draft,
      reason: `Close #${a.prNumber}: ${words.join('; ')}.`,
      ci,
      updatedAt: pull.updatedAt ?? null,
    })
  }
  return { candidates, kept }
}

// ─────────────────────────────────────────────────────────────────────────────
// Payloads: what an approval covers. Built by the server from a fresh preview
// (never from the client), checked again before anything runs.
// ─────────────────────────────────────────────────────────────────────────────

export interface DeleteBranchesPayload {
  repo: string
  defaultBranch: string
  items: Array<{ key: string; branch: string; headSha: string; prNumber: number; prState: 'merged' | 'closed'; reason: string }>
}

export interface ClosePrsPayload {
  repo: string
  staleDays: number
  items: Array<{ key: string; prNumber: number; headSha: string; branch: string; fixAttemptId: string; reason: string }>
}

export interface SettingPayload {
  repo: string
  setting: 'delete_branch_on_merge'
  value: true
  expected: false
}

export interface RestorePayload {
  repo: string
  restoreOf: string
  items: Array<{ key: string; itemId: string; branch: string; sha: string }>
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)

/** The reason a stored payload cannot run, or null. Defence in depth: the routes build these. */
export function housekeepingPayloadProblem(action: string, payload: unknown): string | null {
  if (!isObj(payload) || typeof payload.repo !== 'string' || !REPO_FULL_RE.test(payload.repo)) return 'The payload names no repository.'
  if (action === 'set_delete_branch_on_merge') {
    return payload.setting === 'delete_branch_on_merge' && payload.value === true ? null : 'Mushi Mushi only turns on "Automatically delete head branches".'
  }
  const items = payload.items
  if (!Array.isArray(items) || items.length === 0) return 'The payload has no items.'
  if (items.length > MAX_HOUSEKEEPING_ITEMS) return `At most ${MAX_HOUSEKEEPING_ITEMS} items in one clean-up.`
  const keys = new Set<string>()
  for (const it of items) {
    if (!isObj(it) || typeof it.key !== 'string' || keys.has(it.key)) return 'The payload has a broken or repeated item.'
    keys.add(it.key)
    if (action === 'delete_branches') {
      if (typeof it.branch !== 'string' || !BRANCH_RE.test(it.branch) || typeof it.headSha !== 'string' || !SHA_RE.test(it.headSha)) return 'A branch item has no valid name or commit.'
      if (it.branch === payload.defaultBranch) return 'The default branch is never deleted.'
    } else if (action === 'close_prs') {
      if (typeof it.prNumber !== 'number' || !(it.prNumber > 0) || typeof it.headSha !== 'string' || !SHA_RE.test(it.headSha) || typeof it.fixAttemptId !== 'string') return 'A pull request item has no valid number, head or fix.'
    } else if (action === 'restore_branches') {
      if (typeof it.branch !== 'string' || !BRANCH_RE.test(it.branch) || typeof it.sha !== 'string' || !SHA_RE.test(it.sha) || typeof it.itemId !== 'string') return 'A restore item has no valid branch or commit.'
    } else {
      return `Unknown clean-up action "${action}".`
    }
  }
  return null
}

export function clampStaleDays(raw: unknown): number {
  const n = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : NaN
  if (!Number.isFinite(n)) return DEFAULT_STALE_DAYS
  return Math.min(MAX_STALE_DAYS, Math.max(MIN_STALE_DAYS, Math.round(n)))
}
