/**
 * FILE: packages/server/supabase/functions/_shared/pipeline-view.ts
 * PURPOSE: The bug-to-merge pipeline as one picture (console /pipeline):
 *          Reported → Triaged → Fix PR → Reviewed → CI → Release train →
 *          Merged → Deployed. Every open item sits in exactly one stage, in
 *          a group whose reason is said in plain words ("12 PRs: their own
 *          CI is red"), with the time it entered that stage.
 *
 *          Pure: the route reads the rows, this file decides. Time in stage
 *          never comes from `updated_at`, which the workers touch on every
 *          tick; it comes from the moment the item entered the stage
 *          (queued_at, agent_started_at, the review's completed_at, the
 *          PR's created_at, the report's created_at).
 *
 *          Order matters. A PR's own CI decides before its place in the
 *          merge queue: a red PR "waiting for the next train" only makes the
 *          next train red too (2026-10-26: 43 queued PRs of one app were red
 *          on their own head, and its trains failed 37 times in 5 days).
 *          A test machine stop is not a code failure (ADR 0033), and
 *          `skipped` is not green.
 */

import { scopeIsOnlyObjection } from './scope-decision.ts'
import { shortDay } from './agent-credits.ts'
import { RESOLVED_REPORT_STATUSES } from './fix-report-truth.ts'
import { ciHeadState, ciHeadStateWithChecks, followupTrigger, FOLLOWUP_REASONS, type CiHeadState, type CiJobForRepair, type PriorFollowup } from './review-followup.ts'
import { LOCAL_FIX_AGENT, localHandoff } from './local-followup.ts'
import { parseCheckNameList } from './merge-queue.ts'
import { ROOT_CAUSE_OF_GROUP } from './health-checks.ts'
import { isEndUserReport } from './close-notice.ts'
import { hookCheckNames, PERSON_WROTE_IT, waitingCause, type ReportHistory, type WaitingCause } from './stuck-causes.ts'
import { MAX_PR_ATTEMPTS_PER_REPORT } from './auto-decide.ts'
import { isFeatureRequest } from './report-category.ts'
import { isHeldByLimit, limitLine } from './diagnosis-limit.ts'
import { deploysSinceMerge, unconfirmedDeployIsSettled } from './live-observation.ts'
import { UPKEEP_AGENT, UPKEEP_CONFLICT } from './upkeep-link.ts'
import { reportTitle } from './report-display-title.ts'

export const PIPELINE_STAGES = [
  { id: 'reported', label: 'Reported' },
  { id: 'triaged', label: 'Diagnosed' },
  // Attempts with no PR yet (an agent writing, or failed before a PR) and draft PRs: not "Fix PR",
  // which read 44 beside "3 fix PRs open" (live walk 2026-12-01).
  { id: 'pr', label: 'Fix being written' },
  { id: 'review', label: 'In review' },
  { id: 'ci', label: 'Tests' },
  { id: 'train', label: 'Waiting to merge' },
  { id: 'merged', label: 'Merged' },
  { id: 'deployed', label: 'Deployed' },
] as const
export type PipelineStageId = (typeof PIPELINE_STAGES)[number]['id']

/** What the console can do for a group's items (each maps to one route). */
export type PipelineAction =
  | 're_review'
  | 'rerun_ci'
  | 'ci_repair'
  | 'update_branch'
  | 'conflict_agent'
  | 'mark_ready'
  | 'queue_merge'
  | 'remove'
  | 'close'
  | 'followup'
  /** Close the report with a reason (the console's report dismiss route). */
  | 'dismiss'
  /** Close the report as fixed: the agent found the fix already in the code (same route, status fixed). */
  | 'mark_fixed'
  /** Put a report a local worker could not run (the machine failed, ADR 0048) back in its lane. Item ids are work_claims ids. */
  | 'requeue'
  /**
   * Set a stale report aside (status dismissed, close reason expired_no_progress,
   * its old status kept in custom_metadata.expired): no reporter is told, and
   * Undo puts it back. Item ids are report ids (stuck-causes.ts).
   */
  | 'expire'
  /** Undo an expiry: the report gets its old status back. Item ids are report ids. */
  | 'unexpire'
  /** Close a stale revert PR Mushi opened (the fix stays on main; the branch is kept). Item ids are fix_regressions ids. */
  | 'close_revert'
  /** Undo of close_revert: reopen the revert PR. Item ids are fix_regressions ids. */
  | 'reopen_revert'
  /** A revert Mushi held for a person (ADR 0117): the person keeps the fix. Item ids are fix_regressions ids. */
  | 'keep_fix'
  /** Undo of keep_fix: held for a person again. Item ids are fix_regressions ids. */
  | 'unkeep_fix'

/**
 * `failed`: a fix run ended without a PR (an agent error or verdict, AGENT_FAILED_GROUPS). It needs a
 * person like `stuck`, but it is not work waiting with no progress, so it is not counted as stuck (J8b).
 */
export type GroupTone = 'stuck' | 'failed' | 'moving' | 'done'

export interface PipelineItem {
  /** Fix attempt id, report id (reported/triaged) or deploy id. */
  id: string
  projectId: string
  reportId: string | null
  title: string
  repo: string | null
  prNumber: number | null
  prUrl: string | null
  queueId: string | null
  /** When the item entered this stage. */
  since: string
  lastError: string | null
  lastEventAt: string | null
  /** What the latest fix event said ("Release train: this fix breaks CI"). */
  lastEventLabel: string | null
  failingChecks: string[]
  review: { verdict: string | null; summary: string | null; findings: string[] } | null
  queueDetail: string | null
  /**
   * The group's actions the server already knows it would refuse for this
   * item, each with the reason it would give (69fcafcb). The console shows
   * them disabled with that reason. {} when every action can be tried.
   */
  blocked: Partial<Record<PipelineAction, string>>
  /**
   * One repair per Cursor key that cannot start fixes. Set on the automatic-fix
   * outage only, the same lines Set up shows.
   */
  repairs?: string[]
}

export interface PipelineGroup {
  id: string
  stage: PipelineStageId
  tone: GroupTone
  /** With the count: "12 PRs: their own CI is red". */
  label: string
  count: number
  oldestAt: string | null
  actions: PipelineAction[]
  /** The setting that holds this group; `hint` says what it needs. */
  settings: { label: string; to: string; hint?: string } | null
  items: PipelineItem[]
  /**
   * Every item's time in its stage, in four buckets: [0–3 d, 3–7 d, 7–30 d, 30 d+]
   * (`ageBuckets`). Counted over all `count` items before the list is cut to
   * MAX_ITEMS_PER_GROUP, so the console's age bar adds up to the group. Absent on groups
   * built elsewhere (intake, dispatcher): the console buckets their listed items.
   */
  ages?: AgeBuckets
  /**
   * The Health check that explains this stuck group while it is a problem
   * for every item's app (`tagRootCauses`); `count` is how many wait on it.
   * Absent when no check explains it.
   */
  rootCause?: { checkId: string; count: number }
  /**
   * `count` by app, over every item before the list is cut to MAX_ITEMS_PER_GROUP (r8 #3: Apps read
   * its own "stuck" rule, 5, where Home and Fix progress said 12). Absent where every item is listed
   * (one item per app): count the items then (console lib/pipelineSignals.ts stuckByProject).
   */
  byProject?: Record<string, number>
}

export interface PipelineStage {
  id: PipelineStageId
  label: string
  count: number
  stuck: number
  /** Of `count`, fix runs that failed (tone `failed`): not stuck work (J8b). */
  failed?: number
  /**
   * Of `stuck`, items the stage lists but does not count: a held or open revert is a decision about a
   * fix the Merged or Deployed groups already count (NOT_COUNTED_IN_STAGE). `stuck` keeps them, so
   * Pipeline's Stuck total is unchanged; a release station shows them apart ("1 revert stuck"), so
   * "Merged, not deployed yet 0" never reads "all stuck" (lead's walk, 2026-12-10).
   */
  stuckApart?: number
  oldestAt: string | null
  groups: PipelineGroup[]
}

// ── Input rows (columns the route selects) ──────────────────────────────────

export interface ReportRow {
  id: string
  project_id: string
  status: string
  title: string | null
  summary: string | null
  description: string | null
  created_at: string
  processing_error: string | null
  /** When it was last reopened: a fix that shipped before that is history. */
  reopened_at?: string | null
  /** What the reporter called it: an idea waits for a yes or no, not for a fix. */
  user_category?: string | null
  user_intent?: string | null
  /** Who wrote it: an end user's report cannot be set aside (stuck-causes.ts planExpiry). */
  reporter_kind?: string | null
  source?: string | null
}

/** One open revert PR Mushi opened after a regression (revert-prs.ts), with the fix it would undo. */
export interface OpenRevertRow {
  /** The oldest fix_regressions row behind the PR (the action's item id). */
  id: string
  project_id: string
  fix_attempt_id: string
  revert_pr_url: string
  /** When the oldest regression behind it was recorded (the revert PR opened then). */
  created_at: string
  /** The fix it reverts: its report and title. */
  report_id: string | null
  fix_title: string | null
  fix_pr_number: number | null
}

/**
 * A revert Mushi held for a person (revert_state needs_person, ADR 0117): CI
 * failed after the merge but not because of the fix, or Mushi could not tell,
 * or the fix is a security fix. `detail` says which, with the evidence.
 */
export interface HeldRevertRow {
  /** The fix_regressions row. */
  id: string
  project_id: string
  fix_attempt_id: string
  created_at: string
  detail: string | null
  report_id: string | null
  fix_title: string | null
  fix_pr_number: number | null
  fix_pr_url: string | null
}

/** A report an expiry set aside (stuck-causes.ts): dismissed, closed_reason expired_no_progress. */
export interface ExpiredReportRow {
  id: string
  project_id: string
  title: string | null
  summary: string | null
  /** custom_metadata.expired */
  expired: { at: string; from_status: string; cause: string; by: string } | null
}

export interface AttemptRow {
  id: string
  project_id: string
  report_id: string | null
  status: string
  agent: string | null
  pr_url: string | null
  pr_number: number | null
  pr_state: string | null
  commit_sha: string | null
  check_run_conclusion: string | null
  error: string | null
  summary: string | null
  created_at: string
  completed_at: string | null
  merged_at: string | null
  /** Its change reached the default branch: its own merge or a batch PR (ADR 0119). */
  shipped_at?: string | null
  /** Why the run ended without a PR (fix-worker, or a cloud agent's own verdict). */
  failure_category?: string | null
  /** When a production deploy containing the merged fix was first seen (fix-live.ts). */
  live_at?: string | null
}

export interface ReviewRow {
  fix_attempt_id: string
  status: string
  verdict: string | null
  summary: string | null
  findings: unknown
  error: string | null
  completed_at: string | null
  created_at: string
  /** When the review was last asked for (a re-review moves it; created_at does not). */
  queued_at?: string | null
  /** The commit the verdict is about. */
  head_sha?: string | null
  /** Why a skipped review did not run (fix-review.ts REVIEW_SKIP_REASONS). */
  skip_reason?: string | null
  /** A person's decision; scope-decision.ts reads it with the verdict. */
  needs_human_decision?: string | null
}

export interface QueueRow {
  id: string
  fix_attempt_id: string
  project_id: string
  repo: string
  pr_number: number
  state: string
  detail: string | null
  queued_at: string
  agent_started_at: string | null
  conflict_agents: number | null
}

export interface FollowupRow {
  fix_attempt_id: string
  status: string
  kind: string | null
  id?: string
  head_sha_before?: string | null
  cursor_agent_id?: string | null
}

/**
 * What the server's action routes check before they act, read once per
 * pipeline read, so an action the server would refuse is shown disabled
 * with its reason instead of failing on click (69fcafcb). Absent: the read
 * failed, and every action stays offered.
 */
export interface ActionFacts {
  /** Per app: cloud follow-ups can start an agent now (setting on and a usable Cursor key); `why` when not. */
  cloud: Map<string, { ready: boolean; enabled: boolean; why: string | null }>
  /** Per fix: its cloud follow-up rows (fix_review_followups), for the cloud trigger's rules. */
  prior: Map<string, PriorFollowup[]>
  /** Per fix: the heads of earlier follow-up rounds, cloud and local (roundHeadsFor). */
  roundHeads: Map<string, string[]>
  /** Apps whose GitHub token was refused a workflow re-run since the app's settings last changed. */
  rerunRefused: Set<string>
}

export interface EventRow {
  fix_attempt_id: string
  at: string
  label: string | null
}

export interface DeployRow {
  project_id: string
  observed_version: string | null
  ok: boolean | null
  observed_at: string
  /** For the per-app "last deploy seen" (live-observation.ts); absent in older reads. */
  observed_commit?: string | null
  source?: string
  environment?: string | null
}

export interface PipelineInput {
  now: Date
  /** THE open bugs (open-bugs.ts): the only rows the Reported and Triaged stages count. */
  reports: ReportRow[]
  /**
   * Reports behind fix attempts, read for their titles only. They used to be
   * counted as "waiting for a fix" too, machine guesses and test reports
   * included: Pipeline said 114 waiting while Bugs said 107 open (live walk
   * 2026-12-01).
   */
  titleReports?: ReportRow[]
  /**
   * Per open report waiting for a fix: its newest attempt (any age) and its
   * PR count (stuck-causes.ts). Absent: every such report reads "no fix
   * started", as before. The route reads it because `attempts` holds only the
   * open, recent and verdict rows, not the closed PRs that parked 180 reports.
   */
  history?: Map<string, ReportHistory>
  /** Reports set aside by an expiry in the last 30 days, for the "set aside" group and its Undo. */
  expired?: ExpiredReportRow[]
  /** Revert PRs Mushi opened that are still open on GitHub (as far as ci-sync last read). */
  reverts?: OpenRevertRow[]
  /** Reverts Mushi held for a person in the last week (ADR 0117). */
  heldReverts?: HeldRevertRow[]
  attempts: AttemptRow[]
  reviews: ReviewRow[]
  queue: QueueRow[]
  followups: FollowupRow[]
  ciJobs: Map<string, CiJobForRepair[]>
  deploys: DeployRow[]
  /** Apps whose deploys could not be read: nothing is said about them. */
  deploysUnread?: ReadonlySet<string>
  /** Apps their owner marked "No live site" (projects.no_live_site): the merge is the end. */
  noLiveSite?: ReadonlySet<string>
  /** Recent fix events; the latest per attempt is shown. */
  events?: EventRow[]
  /** Apps whose organization has review follow-ups on; their CI-red and fix-first groups drop the setting link. */
  followupsOn?: Set<string>
  /** CI jobs were read (a failed read leaves CI-dependent actions offered). */
  ciReadable?: boolean
  actionFacts?: ActionFacts
  /** Registered local worker lanes already read for this request (ADR 0048). */
  lanes?: DispatcherInput['lanes']
}

// ── Thresholds ──────────────────────────────────────────────────────────────

const HOUR = 3600_000
/** Open statuses still being diagnosed: the Reported stage. */
const TRIAGING_STATUSES: ReadonlySet<string> = new Set(['new', 'queued', 'pending', 'submitted'])
/**
 * Open statuses past diagnosis with no fix yet: the Triaged stage, "bugs wait
 * for a fix". With TRIAGING_STATUSES this is api/shared.ts OPEN_REPORT_STATUSES,
 * the set the Bugs page's Open chip and Home's open-bug bar count.
 */
const WAITING_FOR_FIX_STATUSES: ReadonlySet<string> = new Set(['classified', 'triaged', 'grouped', 'reopened'])

/** A report not triaged after this is stuck (triage normally takes minutes). */
export const TRIAGE_STUCK_MS = HOUR
/** A triaged report with no fix after this is stuck. */
export const FIX_START_STUCK_MS = 3 * 24 * HOUR
/** An agent still running after this is stuck. */
export const AGENT_STUCK_MS = 6 * HOUR
/** A review not finished after this is stuck. */
export const REVIEW_STUCK_MS = 2 * HOUR
/** CI still running after this is stuck. */
export const CI_STUCK_MS = 3 * HOUR
/** A conflict agent (ADR 0041) times out at 90 min; past that nothing moves the row. */
export const CONFLICT_STUCK_MS = 90 * 60_000
/** The merge queue's per-PR conflict-agent cap (`MAX_CONFLICT_AGENTS`). */
export const CONFLICT_AGENT_CAP = 2
/** Merged and no deploy seen after this, on an app that records deploys. */
export const DEPLOY_STUCK_MS = 24 * HOUR
/** Merged/deployed/failed-agent windows. */
export const RECENT_MS = 7 * 24 * HOUR
/** Items listed per group; counts are always whole. */
export const MAX_ITEMS_PER_GROUP = 100

/** [0–3 d, 3–7 d, 7–30 d, 30 d+] items, by time in their stage. */
type AgeBuckets = [number, number, number, number]

const DAY = 24 * HOUR
/** Bucket edges, half-open: exactly 3 days is in 3–7 d. */
const AGE_EDGES = [3 * DAY, 7 * DAY, 30 * DAY] as const

/**
 * @internal Exported for tests.
 * Count `since` timestamps into [0–3 d, 3–7 d, 7–30 d, 30 d+] against `now`. An unreadable
 * timestamp counts as 0–3 d (it is still an item; the bar must add up to the group).
 */
export function ageBuckets(sinces: readonly string[], now: Date): AgeBuckets {
  const out: AgeBuckets = [0, 0, 0, 0]
  const t0 = now.getTime()
  for (const since of sinces) {
    const t = Date.parse(since)
    const age = Number.isFinite(t) ? t0 - t : 0
    const i = age < AGE_EDGES[0] ? 0 : age < AGE_EDGES[1] ? 1 : age < AGE_EDGES[2] ? 2 : 3
    out[i]++
  }
  return out
}

export const FOLLOWUPS_SETTING = {
  label: 'Setting: let agents make review changes',
  to: '/settings?tab=byok#review-followups',
  hint: 'Cloud agents need a Cursor key on this team to make review changes. Without one, the workers on your computer take review changes and CI repairs.',
}
/** Spend-down (ADR 0028) is the server's automatic dispatcher; its on/off switch per Cursor key. */
export const DISPATCH_SETTING = { label: 'Cursor keys and spend-down', to: '/credits#cursor-fix-bugs' }
/** Fix reviews read a Claude key from Settings, AI keys only; the server's own key is never used for them. */
export const CLAUDE_KEY_SETTING = { label: 'AI keys', to: '/settings?tab=byok' }
type GroupSetting = { label: string; to: string; hint?: string }

/** `?project=` when the group holds one app, so the link opens that app and not the one last looked at. */
function forOneApp(to: string, items: readonly Pick<PipelineItem, 'projectId'>[]): string {
  const apps = new Set(items.map((i) => i.projectId))
  return apps.size === 1 ? `${to}?project=${encodeURIComponent([...apps][0]!)}` : to
}

/** Where an app's deploys are set up: the page Home's "Deploy events" gap opens too (setup-gaps.ts FIX_HREFS). */
const deploySetting = (items: readonly PipelineItem[]): GroupSetting => ({
  label: 'Set up deploys under "What it is built from"',
  to: forOneApp('/recipe', items),
  hint: 'Mushi Mushi sees a deploy when a GitHub workflow with "deploy" in its name succeeds on main, master or your repo\'s default branch (develop and staging do not count), or when mushi.recipe.json names your deploy targets.',
})
/** One fix: its bug page, with the pull request and each step. Several: the Releases page lists them beside the deploys. */
const unconfirmedSetting = (items: readonly PipelineItem[]): GroupSetting => {
  const only = items.length === 1 ? items[0]!.reportId : null
  return only
    ? { label: 'Open the fix', to: forOneApp(`/reports/${only}`, items) }
    : { label: 'Open "What went live"', to: forOneApp('/releases', items) }
}
/** Local workers (ADR 0048): their lanes, queues and runs. */
export const WORKERS_SETTING = { label: 'Workers on your computer', to: '/pipeline?tab=workers' }

// ── Helpers ─────────────────────────────────────────────────────────────────

const ACTIVE_QUEUE = new Set(['queued', 'waiting', 'resolving', 'blocked'])
const ACTIVE_FOLLOWUP = new Set(['queued', 'dispatched', 'running'])

/** A conflicts lane that can still claim: online, not paused, not draining, not past its stop date. */
function conflictsLaneServes(lanes: PipelineInput['lanes'], projectId: string, now: Date): boolean {
  return (lanes ?? []).some((l) => l.project_id === projectId && l.mode === 'conflicts' && l.online && !l.paused && !l.drain && !(l.stop_at && Date.parse(l.stop_at) <= now.getTime()))
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

function age(now: Date, iso: string | null): number {
  if (!iso) return 0
  const t = Date.parse(iso)
  return Number.isFinite(t) ? now.getTime() - t : 0
}

function clip(s: string | null | undefined, n = 300): string | null {
  if (!s) return null
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1)}…` : t || null
}

/** The findings' issues, short, for a review's evidence. */
export function findingLines(findings: unknown, max = 5): string[] {
  if (!Array.isArray(findings)) return []
  return findings
    .map((f) => {
      const o = (f ?? {}) as { issue?: unknown; severity?: unknown; file?: unknown }
      const issue = typeof o.issue === 'string' ? o.issue : ''
      if (!issue) return ''
      const sev = typeof o.severity === 'string' ? `${o.severity}: ` : ''
      return clip(`${sev}${issue}`, 220) ?? ''
    })
    .filter(Boolean)
    .slice(0, max)
}

/** `owner/repo` from a PR URL, lower-cased. */
export function repoOfPrUrl(url: string | null): string | null {
  const m = url?.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/\d+/i)
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null
}

/**
 * What a merge-queue row's `detail` says, as a stable group key. The worker
 * writes these sentences (merge-queue/worker.ts, train.ts); unknown text
 * falls into `other` and its own words are shown.
 */
export function queueDetailKind(
  detail: string | null,
): 'followups_off' | 'conflict_person' | 'ci_failed' | 'own_ci_red' | 'base_red' | 'draft' | 'fix_first' | 'hold' | 'train_failed' | 'train_conflict' | 'next_train' | 'other' {
  const d = (detail ?? '').toLowerCase()
  // "review changes are off" since 2026-12-02 (R20); stored rows keep the old words.
  if (d.includes('follow-ups are off') || d.includes('review changes are off')) return 'followups_off'
  // Conflicts no agent will take (merge-queue worker): a person resolves them.
  if ((d.startsWith('merge conflict') && !d.includes('agent is merging')) || d.includes('resolve it on github')) return 'conflict_person'
  if (d.startsWith('ci failed')) return 'ci_failed'
  if (d.startsWith('ci fails on its own commit')) return 'own_ci_red'
  if (d.includes(' is red too')) return 'base_red'
  // Stored rows keep "A draft runs no CI"; new rows start with "Still a draft".
  if (d.startsWith('a draft runs no ci') || d.startsWith('still a draft') || d.startsWith('marked ready for review')) return 'draft'
  if (d.includes('fix first')) return 'fix_first'
  if (d.includes('hold')) return 'hold'
  if (d.includes('release train failed')) return 'train_failed'
  if (d.includes('conflicts with the other fixes')) return 'train_conflict'
  if (d === '' || d.includes('next release train') || d.includes('waits for the next')) return 'next_train'
  return 'other'
}

/** The latest review per fix attempt (PostgREST has no DISTINCT ON). */
export function latestReviews(rows: ReviewRow[]): Map<string, ReviewRow> {
  const out = new Map<string, ReviewRow>()
  for (const r of rows) {
    const prev = out.get(r.fix_attempt_id)
    if (!prev || Date.parse(r.created_at) > Date.parse(prev.created_at)) out.set(r.fix_attempt_id, r)
  }
  return out
}

/**
 * Failing check names in a train or queue detail: "CI failed: a, b.",
 * "Members failed CI: a, b." or "CI fails on its own commit (a, b). …".
 */
export function failedChecksFromDetail(detail: string | null): string[] {
  const d = detail ?? ''
  // Names are quoted since 2026-10-27 (checkNameList); older rows list them bare.
  const m =
    d.match(/^(?:CI failed|Members failed CI):\s*(.+?)\.(?:\s+[A-Z].*)?\s*$/is) ??
    d.match(/^(?:CI failed|Members failed CI):\s*(.+?)\.?\s*$/is) ??
    d.match(/^CI fails on its own commit \((.+)\)(?= and |\.)/i)
  if (!m) return []
  return parseCheckNameList(m[1])
}

// ── Agent failures and action availability ──────────────────────────────────

type AgentFailureKind = 'person' | 'fixed' | 'nothing' | 'error'

/** The cloud agent's own no-PR verdicts (fix-report-truth.ts AGENT_VERDICT_CATEGORIES). */
function agentFailureKind(category: string | null | undefined): AgentFailureKind {
  const c = (category ?? '').toLowerCase()
  if (c === 'needs_human') return 'person'
  if (c === 'already_fixed') return 'fixed'
  if (c === 'not_actionable' || c === 'wrong_repo') return 'nothing'
  return 'error'
}

/**
 * The "agent failed" groups by why. Together they are the Agent failed count
 * (apps/admin/src/lib/countDefinitions.ts); `agent_failed` keeps the agent
 * errors, which a new run may clear.
 */
const AGENT_FAILED_GROUPS: Record<AgentFailureKind, { id: string; text: string }> = {
  person: { id: 'agent_failed_person', text: 'the agent says a person must do it, no PR opened' },
  // Already fixed is not "not a code bug": closing it that way told the reporter the wrong thing.
  fixed: { id: 'agent_said_fixed', text: 'the agent says the bug is already fixed in the code' },
  nothing: { id: 'agent_failed_nothing', text: 'the agent found nothing to change in the code' },
  error: { id: 'agent_failed', text: 'the agent failed, no PR opened' },
}

/**
 * Waiting reports by why (stuck-causes.ts). They all read "diagnosed over 3
 * days ago, no fix started" before 2026-12-01, with no button, while most had
 * fixes behind them. `expire` sets one aside with Undo; a run that stopped for
 * a reason outside the code is meant to run again (the console's "Send to my
 * worker", lib/stuckCauses.ts).
 */
const WAITING_GROUP_IDS = {
  parked: 'parked_after_tries',
  pr_closed: 'pr_closed_no_retry',
  repo_check: 'stopped_repo_check',
  agent_usage: 'stopped_agent_usage',
  run_stopped: 'stopped_on_machine',
  run_failed: 'run_failed_no_retry',
} as const

/** The one spec of an agent's answer, from a recent run or an old one: failed, not stuck (J8b). */
function agentFailedGroup(kind: AgentFailureKind): GroupSpec {
  return { stage: 'pr', tone: 'failed', noun: REPORT, text: AGENT_FAILED_GROUPS[kind].text, actions: kind === 'fixed' ? ['mark_fixed', 'dismiss'] : ['dismiss'] }
}

function waitingGroup(cause: WaitingCause): { id: string; stage: PipelineStageId; text: string; actions: PipelineAction[] } | null {
  switch (cause) {
    case 'parked':
      return { id: WAITING_GROUP_IDS.parked, stage: 'triaged', text: `Mushi Mushi tried ${MAX_PR_ATTEMPTS_PER_REPORT} or more fixes, closed each one and stopped`, actions: ['expire', 'dismiss'] }
    case 'pr_closed':
      return { id: WAITING_GROUP_IDS.pr_closed, stage: 'triaged', text: 'their fix PR was closed and no new fix started', actions: ['expire', 'dismiss'] }
    case 'repo_check':
      return { id: WAITING_GROUP_IDS.repo_check, stage: 'triaged', text: "a check in your repo stopped the fix's commit; nothing ran it again", actions: ['expire', 'dismiss'] }
    case 'agent_usage':
      return { id: WAITING_GROUP_IDS.agent_usage, stage: 'triaged', text: "the coding agent's account ran out of usage; nothing ran it again", actions: ['expire', 'dismiss'] }
    case 'run_stopped':
      return { id: WAITING_GROUP_IDS.run_stopped, stage: 'triaged', text: 'the fix run stopped on the machine; nothing ran it again', actions: ['expire', 'dismiss'] }
    case 'run_failed':
      return { id: WAITING_GROUP_IDS.run_failed, stage: 'triaged', text: 'an earlier fix run failed; nothing ran it again', actions: ['expire', 'dismiss'] }
    default:
      return null
  }
}

const NO_PR = 'This fix has no pull request.'
const RERUN_REFUSED_REASON =
  'The GitHub token cannot re-run workflows: give it Actions: Read and write (fine-grained token) or the workflow scope, in the GitHub connection.'

interface BlockContext {
  attempt: AttemptRow
  review: ReviewRow | null
  queue: QueueRow | null
  ciJobs: Map<string, CiJobForRepair[]>
  ciReadable: boolean
  facts: ActionFacts
}

/**
 * Why the server would refuse a follow-up (AI review findings or a CI repair) for
 * this PR, in the words api/routes/pipeline.ts sendFollowup answers with, or
 * null when it may go through. Same predicates: the cloud trigger when cloud
 * follow-ups can run for the app, else the local lanes' hand-off rules.
 */
function followupBlock(kind: 'findings' | 'ci_repair', ctx: BlockContext): string | null {
  const { attempt: a, review: rv, facts } = ctx
  if (!rv) return 'This PR has no review yet; re-run the review first.'
  const cloud = facts.cloud.get(a.project_id)
  if (!cloud) return null
  let ci: CiHeadState | null = null
  if (kind === 'ci_repair' && rv.head_sha) {
    if (!ctx.ciReadable) return null
    ci = ciHeadState(ctx.ciJobs.get(rv.head_sha) ?? [])
  }
  const head = rv.head_sha ?? null
  // A PR a local lane opened goes to the local lanes even when cloud agents can run
  // (api/routes/pipeline.ts sendFollowup): the cloud trigger would refuse it.
  const localPr = a.agent === LOCAL_FIX_AGENT
  if (cloud.ready && !localPr) {
    const decision = followupTrigger({
      review: { status: rv.status, verdict: rv.verdict, head_sha: head, needs_human_decision: rv.needs_human_decision ?? null },
      attempt: { pr_url: a.pr_url, pr_state: a.pr_state, merged_at: a.merged_at, agent: a.agent },
      prior: facts.prior.get(a.id) ?? [],
      ci,
    })
    return decision.queue ? null : `Not queued. ${FOLLOWUP_REASONS[decision.reason]}`
  }
  const handoff = localHandoff({
    kind,
    attempt: a,
    review: { status: rv.status, verdict: rv.verdict, head_sha: head, findings: Array.isArray(rv.findings) ? rv.findings.length : 0, needs_human_decision: rv.needs_human_decision ?? null },
    roundHeads: facts.roundHeads.get(a.id) ?? [],
    cloudFollowupsOn: cloud.enabled,
    ciCodeRed: kind === 'ci_repair' ? ci?.state === 'code_failure' : undefined,
  })
  if (handoff.ok) return null
  return localPr ? `The apps on your own computer cannot take it: ${handoff.message}` : `${cloud.why}, and the apps on your own computer cannot take it: ${handoff.message}`
}

/** Per action of a group: the refusal the server would give for this item, from facts it already has. */
function blockedActions(actions: readonly PipelineAction[], ctx: BlockContext): Partial<Record<PipelineAction, string>> {
  const { attempt: a, queue: q, facts } = ctx
  const active = q && ACTIVE_QUEUE.has(q.state) ? q : null
  const out: Partial<Record<PipelineAction, string>> = {}
  for (const action of actions) {
    let why: string | null = null
    switch (action) {
      case 'ci_repair':
      case 'followup':
        why = followupBlock(action === 'ci_repair' ? 'ci_repair' : 'findings', ctx)
        break
      case 'rerun_ci':
        why = !a.pr_url ? 'This fix has no pull request to test.' : facts.rerunRefused.has(a.project_id) ? RERUN_REFUSED_REASON : null
        break
      case 'remove':
        why = active ? null : 'Not in the merge queue.'
        break
      case 'conflict_agent': {
        const cloud = facts.cloud.get(a.project_id)
        if (!active) why = 'Not in the merge queue.'
        else if (a.agent === UPKEEP_AGENT) why = UPKEEP_CONFLICT
        else if ((active.conflict_agents ?? 0) >= CONFLICT_AGENT_CAP) why = `Both conflict agents (${CONFLICT_AGENT_CAP} of ${CONFLICT_AGENT_CAP}) were used on this PR. Update the branch, or resolve it on GitHub.`
        else if (active.state !== 'resolving' && active.state !== 'blocked') why = 'Only a conflicted PR gets a conflict agent.'
        else if (cloud && !cloud.ready) why = `Needs a person: resolve the conflict on GitHub (${a.pr_url ?? 'the pull request'}). ${cloud.why}, so no conflict agent can run.`
        break
      }
      case 'update_branch':
      case 'mark_ready':
      case 'close':
        why = a.pr_url ? null : NO_PR
        break
      case 'dismiss':
      case 'mark_fixed':
        why = a.report_id ? null : 'No report to close.'
        break
      default:
        break
    }
    if (why) out[action] = why
  }
  return out
}

// ── Group builder ───────────────────────────────────────────────────────────

interface GroupSpec {
  stage: PipelineStageId
  tone: GroupTone
  noun: [string, string]
  text: string
  actions: PipelineAction[]
  /** A function when the link depends on which apps or fixes are in the group. */
  settings?: GroupSetting | null | ((items: readonly PipelineItem[]) => GroupSetting)
}

/** How many of `items` each app has. */
function countByProject(items: readonly { projectId: string }[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const i of items) out[i.projectId] = (out[i.projectId] ?? 0) + 1
  return out
}

/** Groups listed in a stage but not counted in it (buildPipeline's stage count). */
const NOT_COUNTED_IN_STAGE: ReadonlySet<string> = new Set(['expired', 'revert_held', 'revert_open'])

class Groups {
  private map = new Map<string, { spec: GroupSpec; items: PipelineItem[] }>()
  add(id: string, spec: GroupSpec, item: PipelineItem): void {
    const g = this.map.get(id) ?? { spec, items: [] }
    g.items.push(item)
    this.map.set(id, g)
  }
  build(now: Date): PipelineGroup[] {
    return [...this.map.entries()].map(([id, { spec, items }]) => {
      items.sort((a, b) => a.since.localeCompare(b.since))
      return {
        id,
        stage: spec.stage,
        tone: spec.tone,
        label: `${plural(items.length, spec.noun[0], spec.noun[1])}: ${spec.text}`,
        count: items.length,
        oldestAt: items[0]?.since ?? null,
        actions: spec.actions,
        settings: typeof spec.settings === 'function' ? spec.settings(items) : (spec.settings ?? null),
        items: items.slice(0, MAX_ITEMS_PER_GROUP),
        ages: ageBuckets(items.map((i) => i.since), now),
        byProject: countByProject(items),
      }
    })
  }
}

const PR: [string, string] = ['PR', 'PRs']
const REPORT: [string, string] = ['report', 'reports']

const titleOf = (r: ReportRow): string => reportTitle(r, 140) ?? 'Untitled report'

/**
 * One pull request can fix several reports, with one attempt per report; its review, queue place and
 * follow-up hang on only one of them. The attempt that speaks for the PR (the one with the newest
 * review, else the newest attempt) takes the others' queue row and follow-up. Returns the rest, which
 * are not counted again: on 2026-12-20, 6 reviewed PRs read as "17 PRs: never reviewed".
 */
function sharedPrAttempts(attempts: readonly AttemptRow[], reviews: ReadonlyMap<string, ReviewRow>, queue: Map<string, QueueRow>, followups: Set<string>): ReadonlySet<string> {
  const byPr = new Map<string, AttemptRow[]>()
  for (const a of attempts) {
    if (!a.pr_url || a.merged_at || a.shipped_at || (a.pr_state !== 'open' && a.pr_state !== 'draft')) continue
    const key = `${a.project_id} ${a.pr_url.toLowerCase()}`
    byPr.set(key, [...(byPr.get(key) ?? []), a])
  }
  const rest = new Set<string>()
  for (const group of byPr.values()) {
    if (group.length < 2) continue
    const askedAt = (a: AttemptRow) => { const rv = reviews.get(a.id); return rv ? (rv.queued_at ?? rv.created_at) : '' }
    const [lead, ...others] = [...group].sort((x, y) => askedAt(y).localeCompare(askedAt(x)) || y.created_at.localeCompare(x.created_at))
    for (const o of others) {
      rest.add(o.id)
      const row = queue.get(o.id)
      if (row && !queue.has(lead.id)) queue.set(lead.id, row)
      if (followups.has(o.id)) followups.add(lead.id)
    }
  }
  return rest
}

// ── The classifier ──────────────────────────────────────────────────────────

export function buildPipeline(input: PipelineInput): PipelineStage[] {
  const { now } = input
  const groups = new Groups()
  const reviews = latestReviews(input.reviews)
  const queueByAttempt = new Map(input.queue.filter((q) => ACTIVE_QUEUE.has(q.state)).map((q) => [q.fix_attempt_id, q]))
  const followupActive = new Set(input.followups.filter((f) => ACTIVE_FOLLOWUP.has(f.status)).map((f) => f.fix_attempt_id))
  const countedWithItsPr = sharedPrAttempts(input.attempts, reviews, queueByAttempt, followupActive)
  const reportsById = new Map([...(input.titleReports ?? []), ...input.reports].map((r) => [r.id, r]))
  const lastEvent = new Map<string, EventRow>()
  for (const e of input.events ?? []) {
    const prev = lastEvent.get(e.fix_attempt_id)
    if (!prev || e.at > prev.at) lastEvent.set(e.fix_attempt_id, e)
  }
  // Reports with a fix in flight: not "waiting for a fix", and an older failed attempt is not stuck.
  const liveReports = new Set(
    input.attempts
      .filter((a) => a.report_id && !a.merged_at && (a.status === 'running' || a.status === 'pending' || a.pr_state === 'open' || a.pr_state === 'draft'))
      .map((a) => a.report_id as string),
  )

  // The newest attempt per report: an older failed run on a report that was
  // retried is history, not a second stuck item (report f5575c9e).
  const newestAttempt = new Map<string, AttemptRow>()
  for (const a of input.attempts) {
    if (!a.report_id) continue
    const cur = newestAttempt.get(a.report_id)
    if (!cur || a.created_at > cur.created_at) newestAttempt.set(a.report_id, a)
  }

  const itemOf = (a: AttemptRow, since: string, extra: Partial<PipelineItem> = {}): PipelineItem => {
    const q = queueByAttempt.get(a.id) ?? null
    const rv = reviews.get(a.id) ?? null
    const report = a.report_id ? reportsById.get(a.report_id) : undefined
    const ev = lastEvent.get(a.id)
    return {
      id: a.id,
      projectId: a.project_id,
      reportId: a.report_id,
      title: report ? titleOf(report) : clip(a.summary, 140) ?? (a.pr_number ? `Fix PR #${a.pr_number}` : 'Fix'),
      repo: q?.repo ?? repoOfPrUrl(a.pr_url),
      prNumber: a.pr_number,
      prUrl: a.pr_url,
      queueId: q?.id ?? null,
      since,
      lastError: null,
      lastEventAt: ev?.at ?? null,
      lastEventLabel: clip(ev?.label, 140),
      failingChecks: [],
      // The drawer names the verdict: scope alone reads as a person's decision (scope-decision.ts).
      review: rv ? { verdict: scopeIsOnlyObjection(rv) ? 'person_decides' : rv.verdict, summary: clip(rv.summary, 400), findings: findingLines(rv.findings) } : null,
      queueDetail: q?.detail ?? null,
      blocked: {},
      ...extra,
    }
  }

  // "Agent failed" counts REPORTS (apps/admin/src/lib/countDefinitions.ts):
  // once per report, from its newest attempt, and never a report that is
  // fixed, resolved or dismissed or that has a fix in flight (f5575c9e).
  const isAgentFailedReport = (a: AttemptRow): boolean => {
    if (!a.report_id) return true
    if (liveReports.has(a.report_id)) return false
    if (newestAttempt.get(a.report_id)?.id !== a.id) return false
    const status = reportsById.get(a.report_id)?.status
    return !(status && RESOLVED_REPORT_STATUSES.has(status))
  }

  // An agent's verdict waits for a person, not for time: it stays listed while
  // its report is still open, past the 7-day window an agent error gets
  // (console sweep 2026-10-30). Reports are only loaded while open.
  const verdictStillOpen = (a: AttemptRow): boolean =>
    agentFailureKind(a.failure_category) !== 'error' && !!a.report_id && reportsById.has(a.report_id)

  // Reports already counted under an "agent couldn't fix" group. Their report
  // also waited for a fix, so it counted a second time as "no fix started"
  // (glot.it, 1 Dec 2026: 15 reports twice).
  const inAgentGroup = new Set<string>()

  for (const a of input.attempts) {
    // Merged (last 7 days): Merged, or Deployed when a deploy was seen after it. A fix that
    // shipped inside a batch PR counts too (ADR 0119: what the customer got reads shipped_at); its
    // own PR closed, so merged_at is null. Without it, held reverts (stage merged) were the only
    // place batch-shipped fixes counted, and "Keep the fix" dropped them from the pace (F23).
    if (a.shipped_at || a.merged_at || a.pr_state === 'merged') {
      // Merged upkeep is no fixed bug, and nobody has to do anything about it: its run says that it is in.
      if (a.agent === UPKEEP_AGENT) continue
      const at = a.shipped_at ?? a.merged_at ?? a.completed_at ?? a.created_at
      if (age(now, at) > RECENT_MS) continue
      const fixes: [string, string] = ['fix', 'fixes']
      // Proven live (fix-live.ts: a deploy containing the merge commit) wins. Else a later deploy
      // counts only for an app whose deploys name no commit (live-observation.ts).
      const appDeploys = input.deploys.filter((d) => d.project_id === a.project_id)
      const { last, since, uncheckable } = deploysSinceMerge(appDeploys, at)
      const seen = a.live_at ? { observed_at: a.live_at, observed_version: null } : uncheckable
      if (seen) {
        groups.add('deployed', { stage: 'deployed', tone: 'done', noun: fixes, text: 'deployed', actions: [] }, itemOf(a, seen.observed_at, { lastEventAt: seen.observed_at, queueDetail: seen.observed_version ? `Seen live in ${seen.observed_version}.` : null }))
      } else if (input.noLiveSite?.has(a.project_id)) {
        groups.add('merged_no_site', { stage: 'merged', tone: 'done', noun: fixes, text: 'merged (this app has no live site)', actions: [] }, itemOf(a, at))
      } else if (!last && appDeploys.length > 0) {
        // Only previews or failed deploys: the app does record deploys, none of them counts.
        groups.add('merged_no_production_deploy', { stage: 'merged', tone: 'done', noun: fixes, text: 'merged, and no production deploy that worked has been seen', actions: [], settings: deploySetting }, itemOf(a, at))
      } else if (!last && !input.deploysUnread?.has(a.project_id)) {
        groups.add('merged_no_deploys', { stage: 'merged', tone: 'done', noun: fixes, text: 'merged, but this app records no deploys', actions: [], settings: deploySetting }, itemOf(a, at))
      } else if (last && age(now, at) > DEPLOY_STUCK_MS) {
        const detail = { queueDetail: `Last deploy seen: ${shortDay(last.observed_at)}${last.observed_commit ? ` (${last.observed_commit.slice(0, 7)})` : ''}. Merged: ${shortDay(at)}.` }
        if (since && unconfirmedDeployIsSettled(a.report_id ? reportsById.get(a.report_id)?.status : null, at, now)) {
          groups.add('closed_not_confirmed_live', { stage: 'merged', tone: 'done', noun: fixes, text: 'merged, and no later deploy is confirmed to contain it', actions: [], settings: unconfirmedSetting }, itemOf(a, at, detail))
        } else if (since) {
          groups.add('not_confirmed_live', { stage: 'merged', tone: 'stuck', noun: fixes, text: 'merged over a day ago, and no later deploy is confirmed to contain it', actions: [], settings: unconfirmedSetting }, itemOf(a, at, detail))
        } else {
          groups.add('not_deployed', { stage: 'merged', tone: 'stuck', noun: fixes, text: 'merged over a day ago, no deploy seen since', actions: [], settings: deploySetting }, itemOf(a, at, detail))
        }
      } else {
        groups.add('merged', { stage: 'merged', tone: 'done', noun: fixes, text: 'merged, not seen live yet', actions: [] }, itemOf(a, at))
      }
      continue
    }

    // The agent never opened a PR.
    if (!a.pr_url) {
      if (a.status === 'running' || a.status === 'pending') {
        const stuck = age(now, a.created_at) > AGENT_STUCK_MS
        groups.add(stuck ? 'agent_slow' : 'agent_running', { stage: 'pr', tone: stuck ? 'stuck' : 'moving', noun: ['fix', 'fixes'], text: stuck ? 'agent still running after 6 hours' : 'agent writing the fix', actions: [] }, itemOf(a, a.created_at))
      } else if (a.status === 'failed' && (age(now, a.created_at) <= RECENT_MS || verdictStillOpen(a)) && isAgentFailedReport(a)) {
        // The agent's own verdict is an answer a re-run repeats; an error is not (fix-report-truth.ts).
        const kind = agentFailureKind(a.failure_category)
        if (a.report_id) inAgentGroup.add(a.report_id)
        groups.add(AGENT_FAILED_GROUPS[kind].id, agentFailedGroup(kind), itemOf(a, a.completed_at ?? a.created_at, { lastError: clip(a.error) }))
      }
      continue
    }
    if (a.pr_state !== 'open' && a.pr_state !== 'draft') continue
    if (countedWithItsPr.has(a.id)) continue

    const q = queueByAttempt.get(a.id) ?? null
    const rv = reviews.get(a.id) ?? null
    const jobs = a.commit_sha ? input.ciJobs.get(a.commit_sha) ?? [] : []
    const ci = ciHeadStateWithChecks(jobs, a.check_run_conclusion)
    const failing = ci.state === 'code_failure' ? ci.failing.map((f) => f.name) : []
    const reviewedAt = rv?.completed_at ?? rv?.created_at ?? a.created_at

    // 2. A conflict agent's row: resolving until the agent pushes.
    if (q?.state === 'resolving') {
      const since = q.agent_started_at ?? q.queued_at
      const capped = (q.conflict_agents ?? 0) >= CONFLICT_AGENT_CAP
      // Follow-ups off stops a cloud conflict agent. A conflicts lane still takes the row (ADR 0049).
      const off = queueDetailKind(q.detail) === 'followups_off' && !conflictsLaneServes(input.lanes, a.project_id, now)
      const stuck = off || age(now, since) > CONFLICT_STUCK_MS
      const text = off
        ? 'merge conflict, and agents may not make review changes: resolve it on GitHub'
        : capped && stuck
          ? 'merge conflict, both conflict agents used: needs a person, resolve on GitHub'
          : stuck
            ? `waiting on a conflict agent for over ${Math.round(CONFLICT_STUCK_MS / 60_000)} min`
            : 'a conflict agent is merging the base in'
      groups.add(off ? 'conflict_off' : capped && stuck ? 'conflict_capped' : stuck ? 'conflict_stuck' : 'conflict_running', {
        stage: 'train',
        tone: stuck ? 'stuck' : 'moving',
        noun: PR,
        text,
        actions: stuck ? ['update_branch', ...(capped || off ? [] : (['conflict_agent'] as PipelineAction[])), 'remove'] : [],
        settings: off ? FOLLOWUPS_SETTING : null,
      }, itemOf(a, since, { lastError: clip(q.detail) }))
      continue
    }

    // 3. The review.
    if (!rv || (rv.status !== 'completed' && rv.status !== 'skipped')) {
      const failed = rv?.status === 'failed'
      // A re-review keeps the row: age it from the last request, not from the first review (7426815e).
      const askedAt = rv ? (rv.queued_at ?? rv.created_at) : a.created_at
      const stuck = failed || age(now, askedAt) > REVIEW_STUCK_MS
      groups.add(failed ? 'review_failed' : stuck ? 'review_slow' : 'review_running', {
        stage: 'review',
        tone: stuck ? 'stuck' : 'moving',
        noun: PR,
        text: failed ? 'the review failed' : rv ? (stuck ? 'review not finished after 2 hours' : 'the AI review is running') : stuck ? 'never reviewed' : 'waiting for a review',
        actions: stuck ? ['re_review'] : [],
      }, itemOf(a, askedAt, { lastError: clip(rv?.error) }))
      continue
    }
    // Skipped for want of a key, a PR was silently treated as reviewed and no one
    // was told: reviews stopped for hours on 2026-10-28 while the new Claude key
    // sat only in the server secrets.
    if (rv.status === 'skipped' && rv.skip_reason === 'no_anthropic_key') {
      groups.add('review_no_key', { stage: 'review', tone: 'stuck', noun: PR, text: 'not reviewed: no working Claude key in Settings, AI keys', actions: ['re_review'], settings: CLAUDE_KEY_SETTING }, itemOf(a, rv.completed_at ?? rv.created_at))
      continue
    }
    // No agent may open the repo and there is no AI key: not reviewed, a person checks it.
    if (rv.status === 'skipped' && rv.skip_reason === 'repo_needs_a_person') {
      groups.add('review_no_agent', { stage: 'review', tone: 'stuck', noun: PR, text: 'not reviewed: no agent may open this repo now ("Is it safe to ship?", AI and agents)', actions: ['re_review'], settings: CLAUDE_KEY_SETTING }, itemOf(a, rv.completed_at ?? rv.created_at))
      continue
    }
    // Coding agents are paused or stopped, and there is no AI key.
    if (rv.status === 'skipped' && rv.skip_reason === 'agents_paused') {
      groups.add('review_paused', { stage: 'review', tone: 'stuck', noun: PR, text: 'not reviewed: coding agents are paused or stopped (Mushi Mushi health, Safety stops) and there is no AI key', actions: ['re_review'], settings: CLAUDE_KEY_SETTING }, itemOf(a, rv.completed_at ?? rv.created_at))
      continue
    }
    // Two automatic reviews is the limit, three on a low-risk fix (ADR 0030 amendment 2026-12-17): a newer commit
    // waits for a person to press Re-run, so it is stuck here, never shown as reviewed.
    if (rv.status === 'skipped' && rv.skip_reason === 'round_cap') {
      groups.add('review_capped', { stage: 'review', tone: 'stuck', noun: PR, text: 'automatic reviews used up; the newest commits wait for you to press Re-run', actions: ['re_review', 'close'] }, itemOf(a, rv.completed_at ?? rv.created_at))
      continue
    }
    // The bug's review budget (review r3 P1-2): 6 AI reviews over all of its pull requests.
    if (rv.status === 'skipped' && rv.skip_reason === 'report_review_cap') {
      groups.add('review_report_capped', { stage: 'review', tone: 'stuck', noun: PR, text: 'its bug had 6 AI reviews, the limit; this one waits for you to press Re-run', actions: ['re_review', 'close'] }, itemOf(a, rv.completed_at ?? rv.created_at))
      continue
    }
    if (rv.verdict === 'hold') {
      groups.add('hold', { stage: 'review', tone: 'stuck', noun: PR, text: 'the review says do not merge; you decide', actions: ['re_review', 'close'] }, itemOf(a, reviewedAt))
      continue
    }
    if (scopeIsOnlyObjection(rv)) {
      groups.add('person_decides', { stage: 'review', tone: 'stuck', noun: PR, text: 'the review only says it changes more than the report asked for; you decide', actions: ['re_review', 'close'] }, itemOf(a, reviewedAt))
      continue
    }
    if (rv.verdict === 'fix_first') {
      if (followupActive.has(a.id)) {
        groups.add('fix_first_working', { stage: 'review', tone: 'moving', noun: PR, text: 'an agent is fixing what the review found', actions: [] }, itemOf(a, reviewedAt))
      } else {
        groups.add('fix_first', { stage: 'review', tone: 'stuck', noun: PR, text: 'the review asked for changes; no agent is making them', actions: ['followup', 're_review', 'close'], settings: FOLLOWUPS_SETTING }, itemOf(a, reviewedAt))
      }
      continue
    }

    // A draft after its review: host repos run no CI on drafts (their gate fails
    // on purpose), so a red check here is not a test result. The review marks a
    // PR ready after merge / fix first; one still a draft is stuck until marked ready.
    if (a.pr_state === 'draft') {
      const stuck = age(now, reviewedAt) > HOUR
      groups.add('draft_no_ci', { stage: 'pr', tone: stuck ? 'stuck' : 'moving', noun: ['draft', 'drafts'], text: 'CI never ran', actions: ['mark_ready', 'close'] }, itemOf(a, reviewedAt))
      continue
    }

    // The base branch is red too: nothing on this PR can fix it; the train waits for the base.
    if (q && q.state === 'queued' && queueDetailKind(q.detail) === 'base_red') {
      groups.add('base_red', { stage: 'train', tone: 'stuck', noun: PR, text: 'waiting for the base branch to pass CI', actions: [] }, itemOf(a, q.queued_at, { lastError: clip(q.detail) }))
      continue
    }

    // 4. The PR's own CI, before its place in the queue (unless it rides a train now).
    if (q?.state !== 'waiting') {
      if (ci.state === 'code_failure') {
        const queued = q && q.state !== 'blocked'
        groups.add(queued ? 'ci_red_queued' : 'ci_red', {
          stage: 'ci',
          tone: 'stuck',
          noun: PR,
          text: queued ? 'their own tests fail, yet they wait to merge with others' : 'their own tests fail',
          actions: ['ci_repair', 'rerun_ci', 'update_branch', ...(q ? (['remove'] as PipelineAction[]) : []), 'close'],
          settings: FOLLOWUPS_SETTING,
        }, itemOf(a, reviewedAt, { failingChecks: failing, lastError: clip(q?.detail) }))
        continue
      }
      if (ci.state === 'infra') {
        groups.add('ci_infra', { stage: 'ci', tone: 'stuck', noun: PR, text: 'the test machine stopped; the code was not tested', actions: ['rerun_ci'] }, itemOf(a, reviewedAt))
        continue
      }
      if (ci.state === 'none' && (a.check_run_conclusion ?? '').toLowerCase() === 'failure') {
        // ci_jobs not collected for this head; the PR's check summary says red.
        groups.add(q && q.state !== 'blocked' ? 'ci_red_queued' : 'ci_red', {
          stage: 'ci',
          tone: 'stuck',
          noun: PR,
          text: q && q.state !== 'blocked' ? 'their own tests fail, yet they wait to merge with others' : 'their own tests fail',
          actions: ['ci_repair', 'rerun_ci', 'update_branch', ...(q ? (['remove'] as PipelineAction[]) : []), 'close'],
          settings: FOLLOWUPS_SETTING,
        }, itemOf(a, reviewedAt, { failingChecks: failedChecksFromDetail(q?.detail ?? null), lastError: clip(q?.detail) }))
        continue
      }
      if (ci.state === 'pending') {
        const stuck = age(now, reviewedAt) > CI_STUCK_MS
        groups.add(stuck ? 'ci_slow' : 'ci_running', { stage: 'ci', tone: stuck ? 'stuck' : 'moving', noun: PR, text: stuck ? 'CI still running after 3 hours' : 'CI running', actions: stuck ? ['rerun_ci'] : [] }, itemOf(a, reviewedAt))
        continue
      }
      if (ci.state === 'none' && ['skipped', 'cancelled', ''].includes((a.check_run_conclusion ?? '').toLowerCase())) {
        groups.add('ci_never_ran', { stage: 'ci', tone: 'stuck', noun: PR, text: 'CI never ran on their latest commit', actions: ['update_branch', 'rerun_ci'] }, itemOf(a, reviewedAt))
        continue
      }
    }

    // 5. Approved and green (or riding a train): the merge queue.
    if (!q) {
      groups.add('not_queued', { stage: 'train', tone: 'stuck', noun: PR, text: 'approved and green, not queued to merge', actions: ['queue_merge', 'close'] }, itemOf(a, reviewedAt))
      continue
    }
    const kind = queueDetailKind(q.detail)
    const since = q.queued_at
    if (q.state === 'waiting') {
      groups.add('in_train', { stage: 'train', tone: 'moving', noun: PR, text: 'merging with other fixes now', actions: [] }, itemOf(a, since))
      continue
    }
    if (q.state === 'blocked') {
      // The worker blocks a follow-ups-off conflict; a conflicts lane still claims that row.
      if (kind === 'followups_off' && conflictsLaneServes(input.lanes, a.project_id, now)) {
        groups.add('conflict_running', { stage: 'train', tone: 'moving', noun: PR, text: 'a conflict agent is merging the base in', actions: [] }, itemOf(a, since, { lastError: clip(q.detail) }))
        continue
      }
      const spec: Record<string, Omit<GroupSpec, 'stage' | 'noun'>> = {
        followups_off: { tone: 'stuck', text: 'held: merge conflict, and agents may not make review changes: resolve it on GitHub', actions: ['update_branch', 'remove'], settings: FOLLOWUPS_SETTING },
        conflict_person: { tone: 'stuck', text: 'held: merge conflict, needs a person: resolve on GitHub', actions: ['update_branch', 'remove'] },
        ci_failed: { tone: 'stuck', text: 'held: CI failed', actions: ['ci_repair', 'rerun_ci', 'remove'] },
        own_ci_red: { tone: 'stuck', text: 'held: their own CI is red', actions: ['ci_repair', 'rerun_ci', 'remove'], settings: FOLLOWUPS_SETTING },
        fix_first: { tone: 'stuck', text: 'held: the AI review asked for changes', actions: ['followup', 're_review', 'remove'], settings: FOLLOWUPS_SETTING },
        hold: { tone: 'stuck', text: 'held: the review says do not merge', actions: ['re_review', 'remove', 'close'] },
      }
      const s = spec[kind] ?? { tone: 'stuck' as const, text: 'held by the merge queue', actions: ['update_branch', 'remove'] as PipelineAction[] }
      groups.add(`held_${kind in spec ? kind : 'other'}`, { stage: 'train', noun: PR, ...s }, itemOf(a, since, { lastError: clip(q.detail), failingChecks: failedChecksFromDetail(q.detail) }))
      continue
    }
    if (kind === 'train_failed') {
      groups.add('after_red_train', { stage: 'train', tone: 'stuck', noun: PR, text: 'the batch they merged with failed its tests; waiting for a later one', actions: ['update_branch', 'remove'] }, itemOf(a, since, { lastError: clip(q.detail) }))
    } else if (kind === 'train_conflict') {
      groups.add('train_conflict', { stage: 'train', tone: 'moving', noun: PR, text: 'conflict with other fixes in the batch; next batch', actions: ['update_branch'] }, itemOf(a, since, { lastError: clip(q.detail) }))
    } else {
      groups.add('next_train', { stage: 'train', tone: 'moving', noun: PR, text: 'approved, waiting for the next merge batch', actions: [] }, itemOf(a, since))
    }
  }

  // Reports that have not reached a fix. Every open status, not only
  // `classified`: glot.it's Triaged stage read 35 while 73 open bugs sat in
  // `triaged` and 4 in `reopened` (live walk 2026-12-01; Home said 105).
  for (const r of input.reports) {
    const item: PipelineItem = {
      id: r.id,
      projectId: r.project_id,
      reportId: r.id,
      title: titleOf(r),
      repo: null,
      prNumber: null,
      prUrl: null,
      queueId: null,
      since: r.created_at,
      lastError: clip(limitLine(r.processing_error) ?? r.processing_error),
      lastEventAt: null,
      lastEventLabel: null,
      failingChecks: [],
      review: null,
      queueDetail: null,
      blocked: isEndUserReport(r) ? { expire: PERSON_WROTE_IT } : {},
    }
    if (TRIAGING_STATUSES.has(r.status ?? '')) {
      const held = isHeldByLimit(r)
      const failed = !held && !!r.processing_error
      const stuck = held || failed || age(now, r.created_at) > TRIAGE_STUCK_MS
      groups.add(held ? 'triage_limit' : failed ? 'triage_failed' : stuck ? 'triage_slow' : 'triage_running', {
        stage: 'reported',
        tone: stuck ? 'stuck' : 'moving',
        noun: REPORT,
        text: held ? 'waiting: the plan limit or spend cap is reached' : failed ? 'the diagnosis failed' : stuck ? 'not diagnosed after an hour' : 'being diagnosed',
        actions: [],
      }, item)
    } else if (WAITING_FOR_FIX_STATUSES.has(r.status ?? '') && !liveReports.has(r.id) && !inAgentGroup.has(r.id)) {
      const history = input.history?.get(r.id)
      const cause: WaitingCause = input.history ? waitingCause(history) : 'never_tried'
      if (cause === 'none') continue
      // An idea never expires (stuck-causes.ts planExpiry), so it is listed until a person answers it.
      if (isFeatureRequest(r) && cause !== 'verdict') {
        groups.add('idea_undecided', { stage: 'triaged', tone: 'stuck', noun: REPORT, text: 'an idea waiting for your yes or no', actions: ['dismiss'] }, item)
        continue
      }
      // An answer older than the route's verdict window joins the recent ones' group.
      const answer = cause === 'verdict' ? agentFailureKind(history?.newest.failure_category) : null
      const waits = answer ? null : waitingGroup(cause)
      const spec = answer
        ? { id: AGENT_FAILED_GROUPS[answer].id, ...agentFailedGroup(answer) }
        : waits && { ...waits, tone: 'stuck' as const, noun: REPORT }
      if (spec && history) {
        const a = history.newest
        const at = a.completed_at ?? a.created_at
        groups.add(spec.id, spec, {
          ...item,
          since: at,
          lastError: clip(a.error),
          // The closed PR, for reading why it was closed.
          prUrl: a.pr_url,
          prNumber: a.pr_url ? Number(/\/pull\/(\d+)/.exec(a.pr_url)?.[1]) || null : null,
          repo: repoOfPrUrl(a.pr_url),
          failingChecks: cause === 'repo_check' ? hookCheckNames(a.error) : [],
        })
        continue
      }
      const stuck = age(now, r.created_at) > FIX_START_STUCK_MS
      groups.add(stuck ? 'no_fix_old' : 'no_fix', {
        stage: 'triaged',
        tone: stuck ? 'stuck' : 'moving',
        noun: REPORT,
        text: stuck ? 'diagnosed over 3 days ago, no fix started' : 'diagnosed, waiting for a fix',
        actions: stuck ? ['expire', 'dismiss'] : [],
      }, item)
    }
  }

  // Reverts Mushi held for a person (ADR 0117): a merged fix's CI failed, but the checks were
  // not its doing, or it is a security fix, or it shipped inside a batch PR (any regression).
  // Each row says why; nothing runs until a person reads it.
  for (const h of input.heldReverts ?? []) {
    const fix = clip(h.fix_title, 120) ?? (h.fix_pr_number ? `fix #${h.fix_pr_number}` : 'a Mushi Mushi fix')
    groups.add('revert_held', { stage: 'merged', tone: 'stuck', noun: PR, text: 'Mushi Mushi held a revert: a person decides', actions: ['keep_fix'] }, {
      id: h.id,
      projectId: h.project_id,
      reportId: h.report_id,
      title: fix,
      repo: h.fix_pr_url ? repoOfPrUrl(h.fix_pr_url) : null,
      prNumber: h.fix_pr_number,
      prUrl: h.fix_pr_url,
      queueId: null,
      since: h.created_at,
      lastError: clip(h.detail, 400),
      lastEventAt: null,
      lastEventLabel: null,
      failingChecks: [],
      review: null,
      queueDetail: null,
      blocked: {},
    })
  }

  // Revert PRs Mushi opened after a regression that nobody merged or closed (7 on glot.it open
  // since 7-8 Nov, 2026-12-01). Closing a weeks-old one keeps the fix on main.
  for (const rv of input.reverts ?? []) {
    const n = Number(/\/pull\/(\d+)/.exec(rv.revert_pr_url)?.[1]) || null
    const fix = clip(rv.fix_title, 120) ?? (rv.fix_pr_number ? `fix #${rv.fix_pr_number}` : 'a Mushi Mushi fix')
    groups.add('revert_open', { stage: 'merged', tone: 'stuck', noun: PR, text: 'Mushi Mushi opened a revert and nobody acted', actions: ['close_revert'] }, {
      id: rv.id,
      projectId: rv.project_id,
      reportId: rv.report_id,
      title: `Revert: ${fix}`,
      repo: repoOfPrUrl(rv.revert_pr_url),
      prNumber: n,
      prUrl: rv.revert_pr_url,
      queueId: null,
      since: rv.created_at,
      lastError: null,
      lastEventAt: null,
      lastEventLabel: null,
      failingChecks: [],
      review: null,
      queueDetail: null,
      blocked: {},
    })
  }

  // Set aside by an expiry (last 30 days): done, with Undo, so an automatic expiry is never silent here.
  for (const e of input.expired ?? []) {
    groups.add('expired', { stage: 'triaged', tone: 'done', noun: REPORT, text: 'set aside after 30 days with no progress (Undo puts them back)', actions: ['unexpire'] }, {
      id: e.id,
      projectId: e.project_id,
      reportId: e.id,
      title: reportTitle(e, 140) ?? 'Untitled report',
      repo: null,
      prNumber: null,
      prUrl: null,
      queueId: null,
      since: e.expired?.at ?? now.toISOString(),
      lastError: e.expired ? (e.expired.by === 'auto' ? 'Set aside on its own.' : 'Set aside from the console.') : null,
      lastEventAt: null,
      lastEventLabel: null,
      failingChecks: [],
      review: null,
      queueDetail: null,
      blocked: {},
    })
  }

  const all = groups.build(now)
  if (input.actionFacts) {
    const attemptsById = new Map(input.attempts.map((a) => [a.id, a]))
    const queueById = new Map(input.queue.map((q) => [q.fix_attempt_id, q]))
    for (const g of all) {
      for (const item of g.items) {
        const a = attemptsById.get(item.id)
        if (!a) continue
        item.blocked = blockedActions(g.actions, {
          attempt: a,
          review: reviews.get(a.id) ?? null,
          queue: queueById.get(a.id) ?? null,
          ciJobs: input.ciJobs,
          ciReadable: input.ciReadable !== false,
          facts: input.actionFacts,
        })
      }
    }
  }
  // The follow-ups link helps only where they are off (held / conflict groups say "off" outright and keep it).
  if (input.followupsOn) {
    for (const g of all) {
      if (g.settings === FOLLOWUPS_SETTING && ['ci_red', 'ci_red_queued', 'fix_first', 'held_fix_first', 'held_own_ci_red'].includes(g.id) && g.items.every((i) => input.followupsOn!.has(i.projectId))) {
        g.settings = null
      }
    }
  }
  return PIPELINE_STAGES.map((s) => {
    const mine = all
      .filter((g) => g.stage === s.id)
      .sort((a, b) => toneRank(b.tone) - toneRank(a.tone) || b.count - a.count)
    const stuckGroups = mine.filter((g) => g.tone === 'stuck')
    const oldest = mine.filter((g) => g.tone !== 'done').map((g) => g.oldestAt).filter((x): x is string => !!x).sort()[0] ?? null
    return {
      id: s.id,
      label: s.label,
      // Reports an expiry set aside are listed (with Undo), not counted as in the stage. Held and open
      // reverts are decisions about fixes the Merged and Deployed groups already count: listed and
      // stuck, never a second merge (F23: "Keep the fix" on 5 dropped Merged from 6 to 1).
      count: mine.reduce((n, g) => n + (NOT_COUNTED_IN_STAGE.has(g.id) ? 0 : g.count), 0),
      stuck: stuckGroups.reduce((n, g) => n + g.count, 0),
      stuckApart: stuckGroups.reduce((n, g) => n + (NOT_COUNTED_IN_STAGE.has(g.id) ? g.count : 0), 0),
      failed: mine.filter((g) => g.tone === 'failed').reduce((n, g) => n + g.count, 0),
      oldestAt: oldest,
      groups: mine,
    }
  })
}

/** Groups that need a person first: stuck, then failed runs, then the rest. */
function toneRank(t: GroupTone): number {
  return t === 'stuck' ? 2 : t === 'failed' ? 1 : 0
}

// ── Who opens fixes ─────────────────────────────────────────────────────────

/**
 * Agents that only the server dispatches. Everything else that opens a PR is
 * a person's own lane (`mcp`: `mushi work`, the CLI and the editor).
 */
export const LOCAL_AGENTS: ReadonlySet<string> = new Set(['mcp', 'local'])

export interface AgentKeyRow {
  project_id: string | null
  organization_id: string | null
  owner_user_id: string | null
  status: string | null
  spend_down_enabled: boolean | null
  exhausted_until: string | null
  /** The name the owner gave the key (never key material). */
  label?: string | null
}

/** Why a Cursor key that serves the app cannot start fixes, and its repair. */
export interface OffKey {
  label: string | null
  issue: 'turned_off' | 'used_up' | 'spend_down_off'
  /** For used_up: when Cursor lets it start agents again. */
  until?: string
}

function keyName(k: OffKey): string {
  return k.label ? `Key "${k.label}"` : 'A key without a name'
}

/** "Key "main" is used up until 22 Nov." */
export function offKeyProblem(k: OffKey): string {
  if (k.issue === 'turned_off') return `${keyName(k)} is turned off.`
  if (k.issue === 'used_up') return `${keyName(k)} is used up${k.until ? ` until ${shortDay(k.until)}` : ''}.`
  return `${keyName(k)} has spend-down off.`
}

/** The one repair for that key, on the Credits page. */
export function offKeyRepair(k: OffKey): string {
  const name = keyName(k)
  if (k.issue === 'turned_off') return `${name}: turn it back on, or add a new Cursor key.`
  if (k.issue === 'used_up') return `${name}: wait${k.until ? ` until ${shortDay(k.until)}` : ' for its credits to come back'}, or add another Cursor key.`
  return `${name}: turn on spend-down for it.`
}

/**
 * Automatic fixes are stopped now. Names each key when the list is known,
 * and gives that key's repair. A count with no list stays the generic line.
 */
export function autofixStoppedText(list: OffKey[], offCount: number): { text: string; repairs: string[] } {
  if (list.length > 0) return { text: `Automatic fixes are stopped. ${list.map(offKeyProblem).join(' ')}`, repairs: list.map(offKeyRepair) }
  if (offCount > 0) {
    return {
      text: `Automatic fixes are stopped. ${offCount} key${offCount === 1 ? ' is' : 's are'} off, used up, or have spend-down off.`,
      repairs: [],
    }
  }
  return { text: 'Automatic fixes are stopped. You have no Cursor key for this app.', repairs: ['Add a Cursor key for this app.'] }
}

/** Each serving key that cannot start fixes, with its own reason (first that applies). */
export function offKeyReasons(keys: AgentKeyRow[], now: number): OffKey[] {
  const out: OffKey[] = []
  for (const k of keys) {
    const label = typeof k.label === 'string' && k.label.trim() ? k.label.trim() : null
    if (k.status !== 'active') out.push({ label, issue: 'turned_off' })
    else if (k.exhausted_until && Date.parse(k.exhausted_until) > now) out.push({ label, issue: 'used_up', until: k.exhausted_until })
    else if (!k.spend_down_enabled) out.push({ label, issue: 'spend_down_off' })
  }
  return out
}

export interface DispatcherInput {
  now: Date
  projects: Array<{ id: string; name: string; organization_id: string | null; owner_id: string | null }>
  /** organization id → its owners' user ids (a universal key serves its owner's organizations, ADR 0031). */
  orgOwners: Map<string, Set<string>>
  autofixOn: Set<string>
  cursorKeys: AgentKeyRow[]
  /** fix_dispatch_jobs of the last 48 h. */
  jobs: Array<{ project_id: string; created_at: string }>
  /** fix attempts of the last 7 days: who opened them and when. */
  attempts: Array<{ project_id: string; agent: string | null; status: string; created_at: string }>
  /** Registered local worker lanes (ADR 0048), with whether their machine is online. */
  lanes?: Array<{ project_id: string; online: boolean; paused: boolean; drain: boolean; stop_at: string | null; mode: string; model: string | null }>
}

export interface DispatcherStatus {
  projectId: string
  name: string
  autofixOn: boolean
  /** Who opened fixes in the last 7 days. */
  opener: 'server' | 'local' | 'both' | 'nobody'
  server: { agentKeys: number; offKeys: number; dispatches24h: number; dispatches48h: number; lastAt: string | null; offKeyList?: OffKey[] }
  local: {
    runs24h: number
    running: number
    lastAt: string | null
    /** Registered lanes for this app, and those whose machine is online and that take new reports. */
    lanes: number
    lanesActive: number
    /** The models those lanes run (null = the agent's default). */
    models: string[]
  }
  /** Plain words when auto-fix is on but the server cannot or does not dispatch. */
  problem: string | null
}

/** Whether a Cursor key serves this app: its own, its organization's, or a universal key of an owner (ADR 0031). */
export function keyServes(k: AgentKeyRow, p: DispatcherInput['projects'][number], orgOwners: DispatcherInput['orgOwners']): boolean {
  if (k.project_id) return k.project_id === p.id
  if (k.organization_id) return k.organization_id === p.organization_id
  if (k.owner_user_id) return k.owner_user_id === p.owner_id || (!!p.organization_id && !!orgOwners.get(p.organization_id)?.has(k.owner_user_id))
  return false
}

/** Per app: can the server dispatch fixes, does it, and do local lanes. */
export function buildDispatchers(input: DispatcherInput): DispatcherStatus[] {
  const now = input.now.getTime()
  const within = (iso: string, ms: number) => now - Date.parse(iso) <= ms
  return input.projects.map((p) => {
    const keys = input.cursorKeys.filter((k) => keyServes(k, p, input.orgOwners))
    const usable = keys.filter((k) => k.status === 'active' && !(k.exhausted_until && Date.parse(k.exhausted_until) > now))
    const agentKeys = usable.filter((k) => k.spend_down_enabled).length
    const mine = input.attempts.filter((a) => a.project_id === p.id)
    const serverAttempts = mine.filter((a) => !LOCAL_AGENTS.has(a.agent ?? ''))
    const localAttempts = mine.filter((a) => LOCAL_AGENTS.has(a.agent ?? ''))
    const jobs = input.jobs.filter((j) => j.project_id === p.id)
    const serverTimes = [...jobs.map((j) => j.created_at), ...serverAttempts.map((a) => a.created_at)].sort()
    const dispatches24h = jobs.filter((j) => within(j.created_at, 24 * HOUR)).length
    const dispatches48h = jobs.filter((j) => within(j.created_at, 48 * HOUR)).length
    const server = { agentKeys, offKeys: keys.length - agentKeys, dispatches24h, dispatches48h, lastAt: serverTimes[serverTimes.length - 1] ?? null, offKeyList: offKeyReasons(keys, now) }
    const localTimes = localAttempts.map((a) => a.created_at).sort()
    // Registered lanes, not inferred from runs (ADR 0048): one that is online,
    // not paused or draining, before its stop date and fixing new reports.
    const lanes = (input.lanes ?? []).filter((l) => l.project_id === p.id)
    const taking = lanes.filter((l) => l.online && !l.paused && !l.drain && l.mode === 'fix' && !(l.stop_at && Date.parse(l.stop_at) <= now))
    const local = {
      runs24h: localAttempts.filter((a) => within(a.created_at, 24 * HOUR)).length,
      running: localAttempts.filter((a) => a.status === 'running' || a.status === 'pending').length,
      lastAt: localTimes[localTimes.length - 1] ?? null,
      lanes: lanes.length,
      lanesActive: taking.length,
      models: [...new Set(lanes.map((l) => l.model ?? 'default'))].sort(),
    }
    const byServer = serverAttempts.length > 0 || jobs.length > 0
    const byLocal = localAttempts.length > 0 || taking.length > 0
    const autofixOn = input.autofixOn.has(p.id)
    // "Started a fix" is one fact for Home and Pipeline: a server dispatch OR a
    // local run, the same two the openers line and the pace row count. Home
    // said "auto-fix starts no fixes" while Pipeline said "1 of 1 apps started
    // a fix in 24 h" (server 0, local 1; live walk 2026-12-01).
    const startedLocal48h = localAttempts.filter((a) => within(a.created_at, 48 * HOUR)).length
    let problem: string | null = null
    if (!autofixOn || taking.length > 0 || dispatches48h + startedLocal48h > 0) {
      // Off, a local worker lane takes this app's reports, or someone started a fix: nothing is left unopened.
      problem = null
    } else if (agentKeys === 0) {
      // Present tense, and the key that is actually off: "off or spend-down off"
      // listed every possible problem and did not name the key.
      problem = autofixStoppedText(server.offKeyList ?? [], keys.length - agentKeys).text
    } else {
      problem = 'Auto-fix has a Cursor key but started no fix in the last 2 days'
    }
    return {
      projectId: p.id,
      name: p.name,
      autofixOn,
      opener: byServer && byLocal ? 'both' : byServer ? 'server' : byLocal ? 'local' : 'nobody',
      server,
      local,
      problem,
    }
  })
}

function startedIn2Days(n: number): string {
  return n === 0 ? 'no fix started in the last 2 days' : `${plural(n, 'fix', 'fixes')} started in the last 2 days`
}

/** The "Fix PR" stage's stuck group for apps whose auto-fix cannot or does not dispatch. */
export function dispatcherGroup(dispatchers: DispatcherStatus[], now: Date): PipelineGroup | null {
  const bad = dispatchers.filter((d) => d.problem)
  if (bad.length === 0) return null
  const noKey = bad.every((d) => d.server.agentKeys === 0)
  const items: PipelineItem[] = bad.map((d) => ({
    id: d.projectId,
    projectId: d.projectId,
    reportId: null,
    title: d.name,
    repo: null,
    prNumber: null,
    prUrl: null,
    queueId: null,
    since: d.server.lastAt ?? new Date(now.getTime() - 48 * HOUR).toISOString(),
    lastError: d.problem,
    lastEventAt: d.server.lastAt,
    lastEventLabel: d.server.lastAt ? 'last fix started on the server' : null,
    failingChecks: [],
    review: null,
    blocked: {},
    ...(d.server.agentKeys === 0 ? { repairs: autofixStoppedText(d.server.offKeyList ?? [], d.server.offKeys).repairs } : {}),
    queueDetail:
      d.local.lanes > 0
        ? `${plural(d.local.lanes, 'local worker lane')} registered, none taking new reports (offline, paused, draining or past its stop date).`
        : d.local.lastAt
          ? `The apps on your own computer opened ${d.local.runs24h} in 24h (${d.local.running} running).`
          : 'No local lane either: nobody opens fixes.',
  }))
  items.sort((a, b) => a.since.localeCompare(b.since))
  return {
    id: 'autofix_no_agent',
    stage: 'pr',
    tone: 'stuck',
    label: `${plural(bad.length, 'app')}: ${noKey ? 'auto-fix is on but has no Cursor key to start fixes' : 'auto-fix starts no fixes'}; ${startedIn2Days(bad.reduce((n, d) => n + d.server.dispatches48h, 0))}`,
    count: bad.length,
    oldestAt: items[0]?.since ?? null,
    actions: [],
    settings: DISPATCH_SETTING,
    items,
  }
}

/** Put an extra group (dispatcher, intake rejects) first in its stage and count it as stuck. */
export function withDispatcherGroup(stages: PipelineStage[], group: PipelineGroup | null): PipelineStage[] {
  if (!group) return stages
  return stages.map((s) => {
    if (s.id !== group.stage) return s
    const groups = [group, ...s.groups]
    const oldest = [s.oldestAt, group.oldestAt].filter((x): x is string => !!x).sort()[0] ?? null
    return { ...s, groups, count: s.count + group.count, stuck: s.stuck + group.count, oldestAt: oldest }
  })
}

// ── Root causes (Health checks, plan-simplicity-2026-10 Phase 1) ────────────

/**
 * Tag each stuck group with the Health check that explains it
 * (ROOT_CAUSE_OF_GROUP), when that check is a problem for the app of every
 * item in the group, so the console can show "<N> are waiting on this" once
 * instead of the group as its own row. A post-pass like the `followupsOn`
 * one in buildPipeline: additive, and a group no check explains is returned
 * unchanged. `problems`: check ids that are a problem, by app.
 */
export function tagRootCauses(stages: PipelineStage[], problems: ReadonlyMap<string, ReadonlySet<string>>): PipelineStage[] {
  if (problems.size === 0) return stages
  return stages.map((s) => ({
    ...s,
    groups: s.groups.map((g) => {
      const checkId = ROOT_CAUSE_OF_GROUP[g.id]
      if (!checkId || (g.tone !== 'stuck' && g.tone !== 'failed') || g.items.length === 0) return g
      const explained = g.items.every((i) => problems.get(i.projectId)?.has(checkId))
      return explained ? { ...g, rootCause: { checkId, count: g.count } } : g
    }),
  }))
}

// ── Intake rejects ──────────────────────────────────────────────────────────

/** A `report_ingest_rejections` row: one app, UTC day, stage, reason and SDK package. */
export interface RejectionRow {
  project_id: string
  day: string
  stage: string
  reason: string
  sdk_package: string
  count: number
  last_at: string
}

export interface IntakeApp {
  projectId: string
  rejected: number
  byReason: Array<{ reason: string; count: number }>
  /** The SDK packages the rejected payloads named. */
  sdkPackages: string[]
  lastAt: string | null
}

export interface IntakeSummary {
  /** The first day the window covers: 7 days ago, or the first day anything was counted. */
  since: string
  apps: IntakeApp[]
}

/**
 * The last 7 days of rejected ingests per app. null when nothing was ever
 * counted (the counter is new): "not recorded yet", never 0.
 *
 * Only what one of our SDKs sent: a request without an SDK name is a developer
 * trying the API, not a user's lost report.
 */
export function summarizeIntake(rows: RejectionRow[], projectIds: string[], firstDay: string | null, now: Date): IntakeSummary | null {
  if (!firstDay) return null
  const weekAgo = new Date(now.getTime() - 6 * 24 * HOUR).toISOString().slice(0, 10)
  const since = firstDay > weekAgo ? firstDay : weekAgo
  const apps = projectIds.map((projectId) => {
    const mine = rows.filter((r) => r.project_id === projectId && r.day >= since && r.sdk_package)
    const byReason = new Map<string, number>()
    for (const r of mine) byReason.set(r.reason, (byReason.get(r.reason) ?? 0) + r.count)
    return {
      projectId,
      rejected: mine.reduce((n, r) => n + r.count, 0),
      byReason: [...byReason.entries()].sort((a, b) => b[1] - a[1]).map(([reason, count]) => ({ reason, count })),
      sdkPackages: [...new Set(mine.map((r) => r.sdk_package))].sort(),
      lastAt: mine.map((r) => r.last_at).sort().pop() ?? null,
    }
  })
  return { since, apps }
}

export const SDK_HEALTH_LINK = { label: 'SDK health', to: '/connect#connect-sdk-health' }

/** The Reported stage's red group: reports the API refused, per app, with the top reasons. */
export function intakeGroup(summary: IntakeSummary | null, names: Map<string, string>): PipelineGroup | null {
  const hit = (summary?.apps ?? []).filter((a) => a.rejected > 0)
  if (hit.length === 0) return null
  const total = hit.reduce((n, a) => n + a.rejected, 0)
  const items: PipelineItem[] = hit
    .sort((a, b) => b.rejected - a.rejected)
    .map((a) => ({
      id: `intake:${a.projectId}`,
      projectId: a.projectId,
      reportId: null,
      title: `${names.get(a.projectId) ?? 'App'}: ${plural(a.rejected, 'report')} rejected`,
      repo: null,
      prNumber: null,
      prUrl: null,
      queueId: null,
      since: a.lastAt ?? summary!.since,
      lastError: a.byReason.slice(0, 4).map((r) => `${r.reason} ×${r.count}`).join(', '),
      lastEventAt: a.lastAt,
      lastEventLabel: a.lastAt ? 'last rejected' : null,
      failingChecks: [],
      review: null,
      blocked: {},
      queueDetail: a.sdkPackages.length ? `Sent by ${a.sdkPackages.join(', ')}.` : null,
    }))
  return {
    id: 'intake_rejected',
    stage: 'reported',
    tone: 'stuck',
    label: `The server refused ${plural(total, 'report')} in 7 days`,
    count: total,
    // Counts, not waiting items: no age to report for the stage.
    oldestAt: null,
    actions: [],
    settings: SDK_HEALTH_LINK,
    items,
    // One item per app, but `count` is reports: each app's own refusals.
    byProject: Object.fromEntries(hit.map((a) => [a.projectId, a.rejected])),
  }
}

// ── Release trains ──────────────────────────────────────────────────────────

export interface TrainRow {
  id: string
  project_id: string
  repo: string
  pr_number: number | null
  state: string
  members: unknown
  attempt: number | null
  detail: string | null
  created_at: string
  merged_at: string | null
}

export interface TrainSummary {
  repo: string
  projectId: string
  merged: number
  failed: number
  active: number
  /** The checks that failed most often across this repo's red trains. */
  topFailures: Array<{ check: string; count: number }>
  trains: Array<{ id: string; state: string; prNumber: number | null; members: number; attempt: number; detail: string | null; createdAt: string }>
}

/** Trains per repo, newest first, with the checks that keep failing them. */
export function summarizeTrains(rows: TrainRow[], perRepo = 60): TrainSummary[] {
  const byRepo = new Map<string, TrainRow[]>()
  for (const t of rows) byRepo.set(t.repo, [...(byRepo.get(t.repo) ?? []), t])
  return [...byRepo.entries()]
    .map(([repo, list]) => {
      list.sort((a, b) => b.created_at.localeCompare(a.created_at))
      const tally = new Map<string, number>()
      for (const t of list) if (t.state === 'failed') for (const c of failedChecksFromDetail(t.detail)) tally.set(c, (tally.get(c) ?? 0) + 1)
      return {
        repo,
        projectId: list[0].project_id,
        merged: list.filter((t) => t.state === 'merged').length,
        failed: list.filter((t) => t.state === 'failed').length,
        active: list.filter((t) => t.state === 'building' || t.state === 'testing').length,
        topFailures: [...tally.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([check, count]) => ({ check, count })),
        trains: list.slice(0, perRepo).map((t) => ({
          id: t.id,
          state: t.state,
          prNumber: t.pr_number,
          members: Array.isArray(t.members) ? t.members.length : 0,
          attempt: t.attempt ?? 1,
          detail: clip(t.detail, 400),
          createdAt: t.created_at,
        })),
      }
    })
    .sort((a, b) => b.failed - a.failed || a.repo.localeCompare(b.repo))
}

// ── Local worker runs the machine stopped (ADR 0048) ────────────────────────

/** A work_claims row that ended on an infra failure and was not put back on its own. */
export interface InfraClaimRow {
  id: string
  project_id: string
  report_id: string
  lane_id: string
  outcome: string | null
  detail: string | null
  claimed_at: string
  finished_at: string | null
}

/**
 * Reports a local worker could not run because of the machine (a lost lease,
 * a clone permission, a hook refusing under load), already put back once on
 * their own: a person decides whether to queue them again ("Requeue").
 * Item ids are claim ids; never counted against the report.
 */
export function localInfraGroup(claims: InfraClaimRow[], titles: Map<string, string>, laneNames: Map<string, string>, now: Date = new Date()): PipelineGroup | null {
  if (claims.length === 0) return null
  const items: PipelineItem[] = claims
    .map((cl) => ({
      id: cl.id,
      projectId: cl.project_id,
      reportId: cl.report_id,
      title: titles.get(cl.report_id) ?? `Report ${cl.report_id.slice(0, 8)}`,
      repo: null,
      prNumber: null,
      prUrl: null,
      queueId: null,
      since: cl.finished_at ?? cl.claimed_at,
      lastError: clip(cl.detail) ?? (cl.outcome === 'lease_expired' ? 'The worker stopped renewing its lease.' : 'The machine failed, not the code.'),
      lastEventAt: cl.finished_at,
      lastEventLabel: `local lane ${laneNames.get(cl.lane_id) ?? cl.lane_id.slice(0, 8)}`,
      failingChecks: [],
      review: null,
      queueDetail: null,
      // Requeue's refusals (a viewer, a revoked lane) come from the route's own checks.
      blocked: {},
    }))
    .sort((a, b) => a.since.localeCompare(b.since))
  return {
    id: 'local_infra',
    stage: 'pr',
    tone: 'stuck',
    label: `${plural(items.length, 'report')}: the worker on your computer stopped the run again (not the code); requeue to try once more`,
    count: items.length,
    oldestAt: items[0]?.since ?? null,
    actions: ['requeue'],
    settings: WORKERS_SETTING,
    items: items.slice(0, MAX_ITEMS_PER_GROUP),
    ages: ageBuckets(items.map((i) => i.since), now),
    byProject: countByProject(items),
  }
}
