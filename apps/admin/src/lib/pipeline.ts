/**
 * FILE: apps/admin/src/lib/pipeline.ts
 * PURPOSE: The bug-to-merge pipeline view (/pipeline): its read model and its
 *          one-click actions. The server decides stages and stuck groups
 *          (_shared/pipeline-view.ts); this file names the actions, says what
 *          each one changes before it runs, and calls its route:
 *
 *            re_review, rerun_ci, queue_merge → the existing fix and merge-queue routes
 *            dismiss                          → the report's own close route (PATCH /v1/admin/reports/:id)
 *            everything else                  → POST /v1/admin/pipeline/actions
 *                                               (requeue sends local worker run ids as claimIds)
 */

import { apiFetch } from './supabase'
import type { ButtonKind } from './buttonKind'
import { closeNoteField } from './closeReasons'
import { automationField } from './automatedBrowser'
import { proofReasonWords, type ProofAnswer } from './personProof'

type PipelineStageId = 'reported' | 'triaged' | 'pr' | 'review' | 'ci' | 'train' | 'merged' | 'deployed'
/** `failed`: a fix run that ended without a PR; needs a person, but it is not stuck work (J8b). */
type GroupTone = 'stuck' | 'failed' | 'moving' | 'done'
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
  | 'dismiss'
  | 'mark_fixed'
  | 'requeue'
  /** Set stale waiting reports aside (Undo puts them back), never one a person wrote. Item ids are report ids. */
  | 'expire'
  /** Undo an expiry. Item ids are report ids. */
  | 'unexpire'
  /** Close stale revert PRs Mushi opened; the fix stays on main. Item ids are fix_regressions ids. */
  | 'close_revert'
  /** Undo of close_revert: reopen the revert PRs. */
  | 'reopen_revert'
  /** A revert Mushi held for a person (ADR 0117): keep the fix. Item ids are fix_regressions ids. */
  | 'keep_fix'
  /** Undo of keep_fix: back on the list for a person. */
  | 'unkeep_fix'

export interface PipelineItem {
  id: string
  projectId: string
  reportId: string | null
  title: string
  repo: string | null
  prNumber: number | null
  prUrl: string | null
  queueId: string | null
  since: string
  lastError: string | null
  lastEventAt: string | null
  lastEventLabel: string | null
  failingChecks: string[]
  review: { verdict: string | null; summary: string | null; findings: string[] } | null
  queueDetail: string | null
  /**
   * The group's actions the server already knows it would refuse for this
   * item, each with the reason it would give (report 69fcafcb). Shown
   * disabled with that reason. Absent on an older server: every action offered.
   */
  blocked?: Partial<Record<PipelineAction, string>>
}

export interface PipelineGroup {
  id: string
  stage: PipelineStageId
  tone: GroupTone
  label: string
  count: number
  oldestAt: string | null
  actions: PipelineAction[]
  /** The setting that holds the group; `hint` says what it needs. */
  settings: { label: string; to: string; hint?: string } | null
  items: PipelineItem[]
  /**
   * Every item's time in its stage as [0–3 d, 3–7 d, 7–30 d, 30 d+], counted on the server
   * before the item list is cut (2026-11-18). Absent on an older server and on some groups:
   * lib/pipelineSignals.ts buckets the listed items instead.
   */
  ages?: [number, number, number, number]
  /** `count` by app, over every item before the list is cut (r8 #3). Absent where every item is listed. */
  byProject?: Record<string, number>
}

export interface PipelineStage {
  id: PipelineStageId
  label: string
  count: number
  stuck: number
  /** Of `count`, fix runs that failed (J8b); absent from an older server. */
  failed?: number
  /** Of `stuck`, items listed here but counted at another stage (a held or open revert). Absent from an older server. */
  stuckApart?: number
  oldestAt: string | null
  groups: PipelineGroup[]
}

export interface TrainSummary {
  repo: string
  projectId: string
  merged: number
  failed: number
  active: number
  topFailures: Array<{ check: string; count: number }>
  trains: Array<{ id: string; state: string; prNumber: number | null; members: number; attempt: number; detail: string | null; createdAt: string }>
}

/** Who opens fixes for one app: the server's dispatcher and local `mushi work` lanes. */
export interface DispatcherStatus {
  projectId: string
  name: string
  autofixOn: boolean
  opener: 'server' | 'local' | 'both' | 'nobody'
  server: { agentKeys: number; offKeys: number; dispatches24h: number; dispatches48h: number; lastAt: string | null }
  local: {
    runs24h: number
    running: number
    lastAt: string | null
    /** Registered local worker lanes (ADR 0048), those taking new reports, and their models. */
    lanes?: number
    lanesActive?: number
    models?: string[]
  }
  problem: string | null
}

/** What each stage means, in plain words, under its name (2026-11-16: "Fix PR", "CI" and "Release train" said nothing to a non-developer). */
export const STAGE_PLAIN: Record<PipelineStageId, string> = {
  reported: 'New bug reports',
  triaged: 'Understood; waiting for a fix to start',
  pr: 'An agent is writing a fix, or it stopped before a PR',
  review: 'An AI checked the fix',
  ci: 'Your tests run on the fix',
  train: 'Approved; merging with other fixes',
  merged: 'Merged into your code',
  deployed: 'Live for your users',
}

/** Groups of waiting reports Mushi stopped trying on (server pipeline-view WAITING_GROUP_IDS). */
const STOPPED_GROUP_IDS: ReadonlySet<string> = new Set(['parked_after_tries', 'pr_closed_no_retry'])

function stoppedCount(stages: readonly PipelineStage[]): number {
  return (stages.find((s) => s.id === 'triaged')?.groups ?? []).filter((g) => STOPPED_GROUP_IDS.has(g.id)).reduce((n, g) => n + g.count, 0)
}

function countOf(stages: readonly PipelineStage[], id: PipelineStageId): number {
  return stages.find((s) => s.id === id)?.count ?? 0
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/**
 * "about 5 a day", "about one a day", "about one every 3 days". Between one
 * every day and one every two days it read "about one every 1 days" (live
 * walk 2026-12-01, N9).
 * @internal Exported for tests.
 */
export function paceRate(perDay: number): string {
  if (perDay >= 1) return `about ${Math.round(perDay)} a day`
  const every = Math.round(1 / perDay)
  return every <= 1 ? 'about one a day' : `about one every ${every} days`
}

/** How long a backlog takes at the pace: "1 day", "5 days", "3 weeks", "4 months". */
function clearSpan(days: number): string {
  if (days < 14) return plural(Math.max(1, Math.round(days)), 'day', 'days')
  if (days < 120) return plural(Math.round(days / 7), 'week', 'weeks')
  return plural(Math.round(days / 30), 'month', 'months')
}

/**
 * The pace in one or two sentences: how many fixes merge a day, how long the bugs
 * waiting for a fix take at that pace, and who started fixes in the last day.
 * Null with no stages. The owner (2026-11-16): "I don't know what is the bottleneck
 * or what is running well, and what I can estimate".
 * @internal Exported for tests.
 */
export function pipelinePace(stages: readonly PipelineStage[], dispatchers: readonly DispatcherStatus[] | null): string | null {
  if (stages.length === 0) return null
  const merged7 = countOf(stages, 'merged') + countOf(stages, 'deployed')
  const waiting = countOf(stages, 'triaged')
  const perDay = merged7 / 7
  const parts: string[] = []
  const rate = merged7 === 0 ? 'no fix merged in the last 7 days' : `${merged7} ${merged7 === 1 ? 'fix' : 'fixes'} merged in the last 7 days (${paceRate(perDay)})`
  if (waiting > 0) {
    if (perDay > 0) {
      const days = waiting / perDay
      const span = clearSpan(days)
      parts.push(`Pace: ${rate}. ${waiting} ${waiting === 1 ? 'bug waits' : 'bugs wait'} for a fix, about ${span} of work at this pace.`)
    } else {
      parts.push(`Pace: ${rate}, while ${waiting} ${waiting === 1 ? 'bug waits' : 'bugs wait'} for a fix.`)
    }
  } else {
    parts.push(`Pace: ${rate}. No bug is waiting for a fix.`)
  }
  if (dispatchers && dispatchers.length > 0) {
    const local = dispatchers.reduce((n, d) => n + d.local.runs24h, 0)
    const server = dispatchers.reduce((n, d) => n + d.server.dispatches24h, 0)
    const none = dispatchers.filter((d) => d.autofixOn && d.server.dispatches24h === 0 && d.local.runs24h === 0).map((d) => d.name)
    const who =
      local + server === 0
        ? 'No fix was started in the last 24 hours.'
        : `Fixes started in the last 24 hours: ${local + server}${server === 0 ? ', all by your own worker' : local === 0 ? ', all by Mushi Mushi’s cloud agents' : ` (${local} by your own worker, ${server} by cloud agents)`}.`
    const quiet = none.length ? ` None for ${none.length > 3 ? `${none.slice(0, 3).join(', ')} and ${none.length - 3} more` : none.join(none.length === 2 ? ' and ' : ', ')}.` : ''
    parts.push(who + quiet)
  }
  return parts.join(' ')
}

/** The pace as figures for a short labelled row (2026-11-18): the same numbers as `pipelinePace`. */
export interface PaceFigures {
  merged7: number
  /** "about 5 a day", "about one every 3 days", or null when nothing merged. */
  rate: string | null
  waiting: number
  /** How long the waiting bugs take at this pace ("5 months"); null with nothing merged or nothing waiting. */
  clears: string | null
  /** Fixes started in the last 24 h; null when the server sent no dispatchers. */
  started24h: number | null
  /** Who started them, when any: "all by your own worker", "3 by your worker, 2 by cloud agents". */
  startedBy: string | null
  /** Apps with auto-fix on that started nothing in 24 h. */
  quietApps: string[]
}

export function pipelinePaceFigures(stages: readonly PipelineStage[], dispatchers: readonly DispatcherStatus[] | null): PaceFigures | null {
  if (stages.length === 0) return null
  const merged7 = countOf(stages, 'merged') + countOf(stages, 'deployed')
  const waiting = countOf(stages, 'triaged')
  const perDay = merged7 / 7
  const rate = merged7 === 0 ? null : paceRate(perDay)
  // Reports Mushi stopped trying on (3 closed PRs, or a closed PR and no new fix) never clear at
  // any pace: "Backlog clears in ~8 months" counted 180 of them (live walk 2026-12-01).
  const fixable = waiting - stoppedCount(stages)
  let clears: string | null = null
  if (fixable > 0 && perDay > 0) {
    const days = fixable / perDay
    clears = clearSpan(days)
  }
  let started24h: number | null = null
  let startedBy: string | null = null
  let quietApps: string[] = []
  if (dispatchers && dispatchers.length > 0) {
    const local = dispatchers.reduce((n, d) => n + d.local.runs24h, 0)
    const server = dispatchers.reduce((n, d) => n + d.server.dispatches24h, 0)
    started24h = local + server
    if (started24h > 0) startedBy = server === 0 ? 'all by your own worker' : local === 0 ? 'all by cloud agents' : `${local} by your worker, ${server} by cloud agents`
    quietApps = dispatchers.filter((d) => d.autofixOn && d.server.dispatches24h === 0 && d.local.runs24h === 0).map((d) => d.name)
  }
  return { merged7, rate, waiting, clears, started24h, startedBy, quietApps }
}

/** "server 0 · local 6 · nobody 2": apps by who opened a fix in the last 24 h. */
export function openerSummary(dispatchers: DispatcherStatus[]): { server: number; local: number; nobody: number; total: number } {
  let server = 0
  let local = 0
  let nobody = 0
  for (const d of dispatchers) {
    const s = d.server.dispatches24h > 0
    const l = d.local.runs24h > 0
    if (s) server++
    if (l) local++
    if (!s && !l) nobody++
  }
  return { server, local, nobody, total: dispatchers.length }
}

/**
 * The "Who opens fixes" line in words that carry their unit and window. "server 0 · local 0" sat
 * beside "Merged, 7 d 19" and Home's "21 fix PRs opened this week" and read as a count of fixes
 * (console walk r8, 2026-12-11, #5): it counts APPS that opened a fix in the last 24 HOURS (a
 * local lane includes MCP/editor fixes, server LOCAL_AGENTS). `withNobody` false when the
 * "Apps no one fixes" tile already says that number.
 */
export function openerSummaryLine(o: { server: number; local: number; nobody: number; total: number }, withNobody: boolean): string {
  const apps = (n: number) => `${n} ${n === 1 ? 'app' : 'apps'}`
  return `Apps that opened a fix, last 24 hours: server ${apps(o.server)} · your computer ${apps(o.local)}${withNobody ? ` · none ${apps(o.nobody)}` : ''} (of ${o.total})`
}

/**
 * The same apps split so the parts add up to the whole (an app can open fixes
 * both ways), for the "Who opens fixes" stacked bar.
 */
export function openerSplit(dispatchers: DispatcherStatus[]): { serverOnly: number; localOnly: number; both: number; nobody: number } {
  const out = { serverOnly: 0, localOnly: 0, both: 0, nobody: 0 }
  for (const d of dispatchers) {
    const s = d.server.dispatches24h > 0
    const l = d.local.runs24h > 0
    if (s && l) out.both++
    else if (s) out.serverOnly++
    else if (l) out.localOnly++
    else out.nobody++
  }
  return out
}

export interface PipelineData {
  generatedAt: string
  projects: Array<{ id: string; name: string; lastDeploy: { at: string; version: string | null; ok: boolean } | null }>
  stages: PipelineStage[]
  /** null: the dispatcher reads failed. */
  dispatchers: DispatcherStatus[] | null
  trains: TrainSummary[]
  /** Reports the API refused in the last 7 days, per app. null: nothing counted yet ("not recorded"). */
  intake: {
    /** The window's first day: 7 days ago, or the day counting began. */
    since: string
    apps: Array<{ projectId: string; rejected: number; byReason: Array<{ reason: string; count: number }>; sdkPackages: string[]; lastAt: string | null }>
  } | null
  ciReadable: boolean
  /**
   * The release stations, by Home's rule (server `buildStations`): an app with no live site has no
   * deploy step (F4). Absent from an older server: then `stationsFromStages` builds them here.
   */
  stations?: Array<{ id: 'waiting' | 'fix' | 'ci' | 'train' | 'merged' | 'deployed'; label: string; count: number; stuck: number; failed?: number }>
  /** Every app in scope has no live site (projects.no_live_site). Absent from an older server. */
  noLiveSite?: boolean
}

const ACTIONS_PATH = '/v1/admin/pipeline/actions'

interface ActionMeta {
  label: string
  /** What it changes, said before it runs. */
  confirm: string
  /** Changes something on GitHub or in the queue: ask first. */
  needsConfirm: boolean
  /** A reason is kept as a team note on the report. */
  needsReason: boolean
  /**
   * The button's look. Never `success`: a green-filled "Requeue" or "Send to CI repair" read as a
   * passed state, not an action (round-2 review, 2026-11-18). Ink primary or outline only.
   */
  variant: 'primary' | 'ghost' | 'danger'
}

/** What kind of button each action is (ADR 0130): `fix` starts an agent, `send` reaches GitHub or the reporter. */
export const ACTION_KIND: Record<PipelineAction, ButtonKind> = {
  ci_repair: 'fix',
  followup: 'fix',
  conflict_agent: 'fix',
  requeue: 'fix',
  rerun_ci: 'run',
  re_review: 'run',
  update_branch: 'send',
  mark_ready: 'send',
  queue_merge: 'send',
  reopen_revert: 'send',
  // Both close the report, and its reporter is told.
  dismiss: 'send',
  mark_fixed: 'send',
  expire: 'save',
  unexpire: 'save',
  keep_fix: 'save',
  unkeep_fix: 'save',
  remove: 'destructive',
  close: 'destructive',
  close_revert: 'destructive',
}

export const ACTION_META: Record<PipelineAction, ActionMeta> = {
  ci_repair: {
    label: 'Send to CI repair',
    confirm: 'Sends each PR to an agent that makes its CI green without weakening tests: Mushi Mushi’s cloud agent when review changes can run, otherwise your own computer, on its next `mushi work --followups` run.',
    needsConfirm: true,
    needsReason: false,
    variant: 'ghost',
  },
  followup: {
    label: 'Send for review changes',
    confirm: 'Sends each PR’s AI review findings to an agent that fixes them on the same branch: Mushi Mushi’s cloud agent when review changes can run, otherwise your own computer, on its next `mushi work --followups` run.',
    needsConfirm: true,
    needsReason: false,
    variant: 'ghost',
  },
  rerun_ci: {
    label: 'Re-run CI',
    confirm: 'Re-runs the failed CI jobs on each PR’s latest commit on GitHub.',
    needsConfirm: true,
    needsReason: false,
    variant: 'ghost',
  },
  re_review: {
    label: 'Re-run review',
    confirm: 'Asks the AI to review each PR again on its latest commit. A new verdict replaces the old one.',
    needsConfirm: true,
    needsReason: false,
    variant: 'ghost',
  },
  update_branch: {
    label: 'Update branch',
    confirm: 'GitHub merges the base branch into each PR, which starts a new CI run.',
    needsConfirm: true,
    needsReason: false,
    variant: 'ghost',
  },
  conflict_agent: {
    label: 'New conflict agent',
    confirm: 'Hands each PR back to the merge queue, which starts a conflict agent if it still conflicts (at most 2 per PR).',
    needsConfirm: true,
    needsReason: false,
    variant: 'ghost',
  },
  mark_ready: {
    label: 'Mark ready',
    confirm: 'Takes each draft out of draft on GitHub. A repo that skips CI on drafts may run it then.',
    needsConfirm: true,
    needsReason: false,
    variant: 'ghost',
  },
  queue_merge: {
    label: 'Queue to merge',
    confirm: 'Puts each PR in the merge queue. It merges when its review and CI allow it.',
    needsConfirm: true,
    needsReason: false,
    variant: 'primary',
  },
  remove: {
    label: 'Remove from queue',
    confirm: 'Takes each PR out of the merge queue. The PR stays open.',
    needsConfirm: true,
    needsReason: true,
    variant: 'ghost',
  },
  dismiss: {
    label: 'Not a code bug',
    confirm: 'Closes each report with the reason below and tells its reporter. Nothing runs on it again unless someone reopens it.',
    needsConfirm: true,
    needsReason: false,
    variant: 'ghost',
  },
  mark_fixed: {
    label: 'It is fixed: close',
    confirm: 'The agent found each bug already fixed in the code. Check your app first; this closes each report as fixed and tells its reporter.',
    needsConfirm: true,
    needsReason: false,
    variant: 'primary',
  },
  requeue: {
    label: 'Requeue',
    confirm: 'Puts each report back at the front of the local worker lane that ran it. The machine stopped it, not the code, so it never counts against the report.',
    needsConfirm: true,
    needsReason: false,
    variant: 'ghost',
  },
  expire: {
    label: 'Set them aside',
    confirm: 'Sets each report aside as stale: it leaves the stuck count and nothing runs on it. Its reporter is not told. Undo puts it back.',
    needsConfirm: true,
    needsReason: false,
    variant: 'ghost',
  },
  unexpire: {
    label: 'Put them back',
    confirm: 'Puts each report back in the list, waiting for a fix, with the status it had.',
    needsConfirm: true,
    needsReason: false,
    variant: 'ghost',
  },
  close_revert: {
    label: 'Close them',
    confirm: 'Closes each revert pull request on GitHub without merging. The fix stays on your main branch, and the revert branch is kept. Undo reopens them.',
    needsConfirm: true,
    needsReason: false,
    variant: 'ghost',
  },
  reopen_revert: {
    label: 'Reopen them',
    confirm: 'Reopens each revert pull request on GitHub.',
    needsConfirm: true,
    needsReason: false,
    variant: 'ghost',
  },
  keep_fix: {
    label: 'Keep the fix',
    confirm: 'Keeps each fix: Mushi Mushi does not revert it, and it leaves this list. Nothing changes on GitHub. Undo puts them back.',
    needsConfirm: true,
    needsReason: false,
    variant: 'ghost',
  },
  unkeep_fix: {
    label: 'Put back',
    confirm: 'Puts each one back on the list for a person to decide.',
    needsConfirm: true,
    needsReason: false,
    variant: 'ghost',
  },
  close: {
    label: 'Close PR',
    confirm: 'Closes each pull request on GitHub without merging and takes it out of the queue.',
    needsConfirm: true,
    needsReason: true,
    variant: 'danger',
  },
}

export interface ActionOutcome {
  id: string
  ok: boolean
  message: string
  url?: string | null
}

const CHUNK = 10

/** Actions whose item ids are report ids (the stuck backlog's reports), sent as `reportIds`. */
const REPORT_ID_ACTIONS: ReadonlySet<PipelineAction> = new Set(['expire', 'unexpire'])
/** Actions whose item ids are revert rows (fix_regressions), sent as `revertIds`. */
const REVERT_ID_ACTIONS: ReadonlySet<PipelineAction> = new Set(['close_revert', 'reopen_revert'])

/** Keep the fix on a held revert (ADR 0117) has its own route, in the quality gate's group. */
const HELD_REVERTS_PATH = '/v1/admin/quality/held-reverts'

/**
 * A person's check for one request of fixes (R4-2): the console's "Verify it's you", listing the
 * fixes in the request. Close records who decided, so it asks; the server takes 10 fixes a
 * request and one check proves one request, so it asks once per 10.
 */
export type ProveFixes = (fixIds: string[]) => Promise<ProofAnswer>

/** Actions whose server path records who decided (ADR 0124): only these ask for a person's check. */
const DECIDING_ACTIONS: ReadonlySet<PipelineAction> = new Set(['close'])

/** "Not counted as yours" on a closed fix nobody verified, with why when a check was refused. */
function decidedWords(data: { decidedBy?: string; proof?: string } | undefined): string {
  if (!data?.decidedBy || data.decidedBy === 'person_verified') return ''
  return data.proof ? ` Not counted as yours: ${proofReasonWords(data.proof)}` : ' Not counted as yours: you did not verify.'
}

async function viaPipelineRoute(action: PipelineAction, ids: string[], reason?: string, commentOnPr = false, foldedInto?: string, prove?: ProveFixes): Promise<ActionOutcome[]> {
  const out: ActionOutcome[] = []
  if (action === 'keep_fix' || action === 'unkeep_fix') {
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50)
      const res = await apiFetch<{ results: ActionOutcome[] }>(HELD_REVERTS_PATH, { method: 'POST', body: JSON.stringify({ action: action === 'keep_fix' ? 'keep' : 'unkeep', ids: chunk }) })
      if (!res.ok || !res.data) out.push(...chunk.map((id) => ({ id, ok: false, message: res.error?.message ?? 'The request failed.' })))
      else out.push(...res.data.results)
    }
    return out
  }
  // Expire and Undo are database writes only: the server takes 100 a request.
  const size = REPORT_ID_ACTIONS.has(action) ? 100 : CHUNK
  const asks = prove && DECIDING_ACTIONS.has(action)
  for (let i = 0; i < ids.length; i += size) {
    const chunk = ids.slice(i, i + size)
    // R4-2: the check right before its request (it is good for 2 minutes and one request).
    const answer = asks ? await prove(chunk) : 'unverified'
    if (answer === 'cancelled') {
      out.push(...ids.slice(i).map((id) => ({ id, ok: false, message: 'Not done: you cancelled.' })))
      break
    }
    const res = await apiFetch<{ results: ActionOutcome[]; decidedBy?: string; proof?: string }>(ACTIONS_PATH, {
      method: 'POST',
      scope: 'enumeration',
      // Requeue items are local worker runs, not fixes.
      body: JSON.stringify(action === 'requeue' ? { action, claimIds: chunk } : REPORT_ID_ACTIONS.has(action) ? { action, reportIds: chunk } : REVERT_ID_ACTIONS.has(action) ? { action, revertIds: chunk } : { action, fixIds: chunk, reason, ...(commentOnPr && action === 'close' ? { commentOnPr: true } : {}), ...(foldedInto && action === 'close' ? { foldedInto } : {}), ...(answer === 'verified' ? { personProof: true } : {}), ...automationField() }),
    })
    if (!res.ok || !res.data) {
      const message = res.error?.message ?? 'The request failed.'
      out.push(...chunk.map((id) => ({ id, ok: false, message })))
    } else {
      const extra = asks ? decidedWords(res.data) : ''
      out.push(...res.data.results.map((r) => (r.ok && extra ? { ...r, message: `${r.message}${extra}` } : r)))
    }
  }
  return out
}

/** Re-review or CI re-run, one fix at a time, through their existing routes. */
async function perFix(ids: string[], kind: 're_review' | 'rerun_ci'): Promise<ActionOutcome[]> {
  const out: ActionOutcome[] = []
  for (const id of ids) {
    const res =
      kind === 're_review'
        ? await apiFetch<{ reused?: boolean; message?: string }>(`/v1/admin/fixes/${encodeURIComponent(id)}/review`, { method: 'POST', scope: 'enumeration' })
        : await apiFetch<unknown>(`/v1/admin/fixes/${encodeURIComponent(id)}/ci/rerun`, { method: 'POST', scope: 'enumeration' })
    // The server keeps the review of a commit it already read (P2-14) and says so.
    const reused = kind === 're_review' && (res.data as { reused?: boolean; message?: string } | undefined)?.reused === true
    const done = reused
      ? ((res.data as { message?: string }).message ?? 'This commit was already reviewed; nothing changed since.')
      : kind === 're_review' ? 'Review queued; the AI review answers within about 10 minutes.' : 'Failed jobs re-run on GitHub.'
    out.push(res.ok ? { id, ok: true, message: done } : { id, ok: false, message: res.error?.message ?? 'The request failed.' })
  }
  return out
}

/** "Not a code bug": close each item's report through the report route (the reporter is told). */
async function dismissReports(fixIds: string[], reportIds: Array<string | null>, reason?: string, status: 'dismissed' | 'fixed' = 'dismissed', note?: string): Promise<ActionOutcome[]> {
  const out: ActionOutcome[] = []
  for (let i = 0; i < fixIds.length; i++) {
    const reportId = reportIds[i]
    if (!reportId) {
      out.push({ id: fixIds[i], ok: false, message: 'No report to close.' })
      continue
    }
    const res = await apiFetch<unknown>(`/v1/admin/reports/${encodeURIComponent(reportId)}`, {
      method: 'PATCH',
      scope: 'enumeration',
      // `via: 'bulk'`: a group button closes many; Progress counts it apart from a person's one-at-a-time dismiss.
      body: JSON.stringify(status === 'fixed' ? { status, ...(reason ? { fixed_how: reason } : {}) } : { status, via: fixIds.length > 1 ? 'bulk' : 'person', ...(reason ? { closed_reason: reason } : {}), ...closeNoteField(note ?? '') }),
    })
    out.push(res.ok ? { id: fixIds[i], ok: true, message: 'Report closed; its reporter is told.' } : { id: fixIds[i], ok: false, message: res.error?.message ?? 'The report was not closed.' })
  }
  return out
}

/** Actions that act on an item's report, not its PR: an item without a report cannot take them. */
export const REPORT_ACTIONS: ReadonlySet<PipelineAction> = new Set(['dismiss', 'mark_fixed', 'requeue', 'expire', 'unexpire'])

/**
 * The ids an action may run on: items whose action the server does not
 * already refuse. A bulk button runs on these only and says how many.
 */
export function actionableIds(items: readonly Pick<PipelineItem, 'id' | 'prUrl' | 'reportId' | 'blocked'>[], action: PipelineAction): string[] {
  // Keep the fix acts on the held row itself: a fix without a pull request (a local one) can be kept too.
  const needs = (i: Pick<PipelineItem, 'prUrl' | 'reportId'>) => (REPORT_ACTIONS.has(action) ? !!i.reportId : action === 'keep_fix' || action === 'unkeep_fix' ? true : !!i.prUrl)
  return items.filter((i) => needs(i) && !i.blocked?.[action]).map((i) => i.id)
}

/** The one reason every item gives for an action, or null when they differ or some can run. */
export function sharedBlockReason(items: readonly Pick<PipelineItem, 'blocked'>[], action: PipelineAction): string | null {
  const reasons = new Set(items.map((i) => i.blocked?.[action] ?? ''))
  if (reasons.size !== 1) return null
  const [only] = reasons
  return only || null
}

/** Run one action on these fixes; every item gets its own result. `reportIds` lines up with `fixIds` (dismiss). */
export async function runPipelineAction(
  action: PipelineAction,
  fixIds: string[],
  reason?: string,
  reportIds: Array<string | null> = [],
  note?: string,
  /**
   * Close only. `commentOnPr` (opt-in): also post the reason on the pull request. `foldedInto`:
   * the PR this one was folded into (#42 or its link), recorded as folded, not rejected.
   */
  opts: { commentOnPr?: boolean; foldedInto?: string; prove?: ProveFixes } = {},
): Promise<ActionOutcome[]> {
  if (fixIds.length === 0) return []
  // `note`: the close picker's "Anything to add?", kept as a team note with each close.
  if (action === 'dismiss') return dismissReports(fixIds, reportIds, reason, 'dismissed', note)
  // `reason` here is "How was it fixed?", kept as a team note with each close (ADR 0104).
  if (action === 'mark_fixed') return dismissReports(fixIds, reportIds, reason, 'fixed')
  if (action === 're_review' || action === 'rerun_ci') return perFix(fixIds, action)
  if (action === 'queue_merge') {
    const res = await apiFetch<{ queued: number; skipped: Array<{ fixId: string; reason: string }> }>('/v1/admin/merge-queue', {
      method: 'POST',
      scope: 'enumeration',
      body: JSON.stringify({ fixIds }),
    })
    if (!res.ok || !res.data) return fixIds.map((id) => ({ id, ok: false, message: res.error?.message ?? 'The request failed.' }))
    const skipped = new Map(res.data.skipped.map((s) => [s.fixId, s.reason]))
    return fixIds.map((id) => (skipped.has(id) ? { id, ok: false, message: skipped.get(id)! } : { id, ok: true, message: 'Queued to merge.' }))
  }
  return viaPipelineRoute(action, fixIds, reason, opts.commentOnPr === true, opts.foldedInto?.trim() || undefined, opts.prove)
}

/** "Run the merge queue now" for one app: per repo, whether a train left and, if not, why. */
export async function retryTrains(projectId: string): Promise<ActionOutcome[]> {
  const res = await apiFetch<{ results: ActionOutcome[] }>(ACTIONS_PATH, {
    method: 'POST',
    scope: 'enumeration',
    body: JSON.stringify({ action: 'train_retry', projectId }),
  })
  if (!res.ok || !res.data) return [{ id: projectId, ok: false, message: res.error?.message ?? 'The request failed.' }]
  return res.data.results
}

/** "3 done · 1 not: Both conflict agents were used…" */
export function outcomeSummary(results: ActionOutcome[]): string {
  const ok = results.filter((r) => r.ok).length
  const failed = results.filter((r) => !r.ok)
  if (failed.length === 0) return results.length === 1 ? results[0].message : `${ok} done.`
  const first = failed[0].message
  if (ok === 0 && failed.length === 1) return first
  return `${ok} done · ${failed.length} not: ${first}`
}

/** "3 hours", "2 days": how long an item has been in its stage. */
export function ageLabel(iso: string | null, now: number = Date.now()): string {
  if (!iso) return ''
  const ms = Math.max(0, now - Date.parse(iso))
  const m = Math.round(ms / 60_000)
  if (m < 60) return `${m} min`
  const h = Math.round(m / 60)
  // In words (owner's console audit, 2026-12-16): "3 hours", never the code "3 h".
  if (h < 48) return `${h} ${h === 1 ? 'hour' : 'hours'}`
  const d = Math.round(h / 24)
  return `${d} days`
}

/** One fix's place in the pipeline (GET /v1/admin/pipeline/fix/:id): its group, the group's actions and what the server would refuse. */
export interface PipelineFixView {
  generatedAt: string
  stage: PipelineStageId | null
  groupId: string | null
  groupLabel: string | null
  tone: GroupTone | null
  actions: PipelineAction[]
  item: PipelineItem | null
}

export async function loadPipelineFix(fixId: string): Promise<PipelineFixView | null> {
  const res = await apiFetch<PipelineFixView>(`/v1/admin/pipeline/fix/${encodeURIComponent(fixId)}`, { scope: 'enumeration' })
  return res.ok && res.data ? res.data : null
}
