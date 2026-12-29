/**
 * FILE: apps/admin/src/lib/stuckCauses.ts
 * PURPOSE: "What's stuck" on Fix progress: every stuck group as one cause in
 *          plain words, with its count, age and apps, and the ONE action that
 *          clears it (owner, live walk 2026-12-01: "make it easy to visualize,
 *          check and fix from mushi console").
 *
 * The server sorts each waiting report under its cause (_shared/stuck-causes.ts,
 * pipeline-view.ts WAITING_GROUP_IDS); this file only picks the words and the
 * one action. An action runs on the items the page lists (oldest first, at most
 * 100 a group) and says so when that is fewer than the group's count.
 *
 * Kinds of action:
 *   pipeline  a /pipeline action (Set them aside, It is fixed: close, Not a code bug, …)
 *   worker    "Send to my worker": the top of your own worker's queue for each app
 *   open      a decision per item: the button opens the group's list
 *   link      nothing to do on this page: the button goes where the cause is fixed (refused
 *             reports → SDK health on Connect). Such a cause never takes Start here (2026-12-10,
 *             the lead on the owner's delegation: "Start here on row 2" was a group with no action).
 */

import { ACTION_META, actionableIds, type PipelineAction, type PipelineGroup, type PipelineStage } from './pipeline'
import { groupPrimary, offeredActions } from './pipelineSignals'

export type CauseAction =
  | { kind: 'pipeline'; action: PipelineAction; ids: string[]; reportIds: Array<string | null> }
  | { kind: 'worker'; items: Array<{ reportId: string; projectId: string }>; noWorkerApps: string[] }
  | { kind: 'open' }
  /** The list below already has this group's one button (shared with other groups or the Start here button): link to it. */
  | { kind: 'below' }
  /** No step on this page: where the cause is fixed. */
  | { kind: 'link'; to: string }

export interface StuckCause {
  groupId: string
  /** Plain words, no count: "Mushi tried 3 fixes on each, then stopped". */
  title: string
  count: number
  oldestAt: string | null
  /** Apps with listed items, most first. */
  apps: Array<{ id: string; name: string; count: number }>
  action: CauseAction
  /** "Set them aside (100 of 180, oldest first)". */
  label: string
  /** What the confirmation says will happen, with the number. */
  confirm: string
  /** What else would remove the cause, when something would (U9). */
  hint: string | null
  /** An Undo exists for this action. */
  undoable: boolean
  /** A person can act on it here (a button that runs, sends, or opens items to decide). Only these take Start here. */
  actionable: boolean
  /** Reports an expiry set aside (not stuck, not in the total): listed so an automatic expiry is never silent. */
  setAside?: boolean
}

type Prefer = 'expire' | 'unexpire' | 'close_revert' | 'keep_fix' | 'worker' | 'mark_fixed' | 'dismiss' | 'open'

interface CauseCopy {
  title: string
  prefer: Prefer
  hint?: (g: PipelineGroup) => string | null
}

/** The checks a repo hook failed on, from the server's per-item `failingChecks`. */
function hookChecks(g: PipelineGroup): string[] {
  const seen = new Map<string, number>()
  for (const i of g.items) for (const c of i.failingChecks) seen.set(c, (seen.get(c) ?? 0) + 1)
  return [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c)
}

/** Causes fixed outside this page: where the row's button goes. */
const FIXED_ELSEWHERE: Readonly<Record<string, { to: string; label: string }>> = {
  // Reports the API refused never reached the queue: the SDK's setup is where they are fixed.
  intake_rejected: { to: '/connect#connect-sdk-health', label: 'Check SDK health' },
}

/**
 * The group to start with (lead, on the owner's delegation, 2026-12-10): the first stuck group a
 * person can act on, failed work before the backlog of bugs waiting for a fix, then the most items,
 * then the longest wait. A group with no step here (refused reports) never takes it. Null when no
 * stuck group has a step.
 */
export function startGroup<G extends Pick<PipelineGroup, 'id' | 'count' | 'oldestAt' | 'tone'> & { stage?: string }>(groups: readonly G[], causes: readonly StuckCause[], isBacklog: (g: G) => boolean): G | null {
  const can = new Set(causes.filter((c) => c.actionable && !c.setAside).map((c) => c.groupId))
  const rank = (a: G, b: G) => b.count - a.count || (Date.parse(a.oldestAt ?? '') || Infinity) - (Date.parse(b.oldestAt ?? '') || Infinity)
  const stuck = groups.filter((g) => g.tone === 'stuck' && g.count > 0 && can.has(g.id))
  return [...stuck.filter((g) => !isBacklog(g))].sort(rank)[0] ?? [...stuck].sort(rank)[0] ?? null
}

const COPY: Readonly<Record<string, CauseCopy>> = {
  parked_after_tries: {
    title: 'Mushi Mushi tried 3 fixes on each, closed them and stopped',
    prefer: 'expire',
    hint: () => 'Mushi Mushi will not try these again on its own. Open one to fix it yourself, or answer the person who wrote it.',
  },
  pr_closed_no_retry: {
    title: 'Their fix was closed and no new fix started',
    prefer: 'expire',
  },
  stopped_repo_check: {
    title: "A check in your repo stopped the fix's commit",
    prefer: 'worker',
    hint: (g) => {
      const checks = hookChecks(g)
      const named = checks.length ? `The check that failed: ${checks.slice(0, 3).join(', ')}${checks.length > 3 ? ` and ${checks.length - 3} more` : ''}. ` : ''
      return `${named}Once that check passes on your main branch, send them again.`
    },
  },
  stopped_agent_usage: {
    title: "The coding agent's account ran out of usage",
    prefer: 'worker',
    hint: () => "Add usage to the agent's account first, then send them again.",
  },
  stopped_on_machine: {
    title: 'The fix run stopped on the machine',
    prefer: 'worker',
    hint: () => 'The code was not the problem. Send them again.',
  },
  run_failed_no_retry: { title: 'An earlier fix run failed and nothing ran it again', prefer: 'worker' },
  agent_failed: { title: 'The coding agent failed and opened no pull request', prefer: 'worker' },
  agent_said_fixed: {
    title: "The agent says it's already fixed in the code",
    prefer: 'mark_fixed',
    hint: () => 'Check your app first. Closing tells each reporter it is fixed.',
  },
  agent_failed_person: {
    title: 'The agent says a person must decide',
    prefer: 'open',
    hint: () => 'Each one needs you: It is fixed, Not a code bug, or Send to my worker. The choices are on each row.',
  },
  agent_failed_nothing: { title: 'The agent found nothing to change in the code', prefer: 'dismiss' },
  revert_open: {
    title: 'Mushi Mushi opened a revert and nobody acted',
    prefer: 'close_revert',
    hint: () => 'After weeks, keeping the fix is almost always right: closing the reverts keeps it on your main branch. Merge one yourself on GitHub if its fix really broke something.',
  },
  revert_held: {
    title: 'Mushi Mushi held a revert: a person decides',
    prefer: 'keep_fix',
    hint: () => "Something went wrong after these fixes merged, but each row says why Mushi Mushi did not revert: the failing checks were not the fix's, it could not tell, it shipped inside a batch with other changes, or it is a security fix. Revert by hand only if the fix caused it.",
  },
  expired: {
    title: 'Set aside after 30 days with no progress',
    prefer: 'unexpire',
    hint: () => 'Mushi Mushi set these aside on its own, or someone here did. Put them back to list them as stuck again.',
  },
  idea_undecided: {
    title: 'Ideas waiting for your yes or no',
    prefer: 'open',
    hint: () => 'Open each one: start a fix to say yes, or close it with a reason.',
  },
  no_fix_old: { title: 'Diagnosed over 3 days ago, no fix ever started', prefer: 'worker' },
}

function sentence(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s
}

/** "12 PRs: their own CI is red" → "Their own CI is red". */
function titleOf(g: PipelineGroup): string {
  const cut = g.label.indexOf(': ')
  return sentence(cut >= 0 ? g.label.slice(cut + 2) : g.label)
}

function reportsWord(n: number): string {
  return n === 1 ? '1 report' : `${n} reports`
}

function itemsWord(n: number): string {
  return n === 1 ? '1 item' : `${n} items`
}

function countSuffix(n: number, total: number): string {
  if (n <= 1) return ''
  return n < total ? ` (${n} of ${total}, oldest first)` : ` (${n})`
}

/** `people`: reports in this group that people wrote; setting aside leaves them (stuck-causes.ts on the server). */
function confirmFor(action: PipelineAction, n: number, total: number, people = 0): string {
  const left = total - n - people
  const stay = people ? ` ${people === 1 ? '1 report was written by a person and stays: answer it' : `${people} reports were written by people and stay: answer them`}, or close ${people === 1 ? 'it' : 'each'} with a reason.` : ''
  const rest = `${stay}${left > 0 ? ` The other ${left} stay listed; run it again for them.` : ''}`
  switch (action) {
    case 'expire':
      return `Set ${reportsWord(n)} aside as stale. They leave the stuck count and nothing runs on them. No reporter is told. Undo puts them back.${rest}`
    case 'mark_fixed':
      return `Close ${reportsWord(n)} as fixed and tell each reporter. Check your app first.${rest}`
    case 'dismiss':
      return `Close ${reportsWord(n)} as not a code bug and tell each reporter.${rest}`
    case 'unexpire':
      return `Put ${reportsWord(n)} back in the list, waiting for a fix, with the status each had.${rest}`
    case 'keep_fix':
      return `Keep ${n === 1 ? '1 fix' : `${n} fixes`}: Mushi Mushi does not revert ${n === 1 ? 'it' : 'them'}. Read each reason first; revert by hand on GitHub any fix that did break something. Undo puts them back.${rest}`
    case 'close_revert':
      return `Close ${n === 1 ? '1 revert pull request' : `${n} revert pull requests`} on GitHub without merging. The fixes they would undo stay on your main branch. The revert branches are kept. Undo reopens them.${rest}`
    default:
      return `${ACTION_META[action].confirm} This runs on ${itemsWord(n)}.${rest}`
  }
}

function pipelineAction(g: PipelineGroup, action: PipelineAction): CauseAction | null {
  // Only what the server offers this group: it would refuse the rest.
  if (!g.actions.includes(action)) return null
  const ids = actionableIds(g.items, action)
  if (ids.length === 0) return null
  const byId = new Map(g.items.map((i) => [i.id, i]))
  return { kind: 'pipeline', action, ids, reportIds: ids.map((id) => byId.get(id)?.reportId ?? null) }
}

/**
 * Every stuck group as a cause, biggest first. `workerApps`: apps where you
 * have a worker that fixes reports; "Send to my worker" needs one.
 */
export function stuckCauses(stages: readonly PipelineStage[], projectNames: ReadonlyMap<string, string>, workerApps: ReadonlySet<string>): StuckCause[] {
  const groups = stages.flatMap((s) => s.groups.filter((g) => g.tone === 'stuck' && g.count > 0)).sort((a, b) => b.count - a.count)
  const out = groups.map((g) => causeOf(g, projectNames, workerApps))
  // Last: what an expiry set aside in the last 30 days, with "Put them back".
  const expired = stages.flatMap((s) => s.groups).find((g) => g.id === 'expired' && g.count > 0)
  if (expired) {
    const cause = causeOf(expired, projectNames, workerApps)
    out.push({ ...cause, setAside: true })
  }
  return out
}

function causeOf(g: PipelineGroup, projectNames: ReadonlyMap<string, string>, workerApps: ReadonlySet<string>): StuckCause {
  const copy = COPY[g.id]
  const perApp = new Map<string, number>()
  for (const i of g.items) perApp.set(i.projectId, (perApp.get(i.projectId) ?? 0) + 1)
  const apps = [...perApp.entries()].sort((a, b) => b[1] - a[1]).map(([id, count]) => ({ id, name: projectNames.get(id) ?? 'an app', count }))
  const base = { groupId: g.id, title: copy?.title ?? titleOf(g), count: g.count, oldestAt: g.oldestAt, apps, hint: copy?.hint?.(g) ?? null }

  // Something to decide per item only when the group's items offer an action at all; otherwise the
  // cause links to where it is fixed, or to its list ("See them"), and is not actionable.
  const decidable = offeredActions(g.actions, g.items).length > 0
  const open = (): StuckCause =>
    decidable
      ? { ...base, action: { kind: 'open' }, label: 'Decide each one', confirm: '', undoable: false, actionable: true }
      : FIXED_ELSEWHERE[g.id]
        ? { ...base, action: { kind: 'link', to: FIXED_ELSEWHERE[g.id]!.to }, label: FIXED_ELSEWHERE[g.id]!.label, confirm: '', undoable: false, actionable: false }
        : { ...base, action: { kind: 'open' }, label: 'See them', confirm: '', undoable: false, actionable: false }
  const run = (action: PipelineAction): StuckCause | null => {
    const a = pipelineAction(g, action)
    if (!a || a.kind !== 'pipeline') return null
    const people = action === 'expire' ? g.items.filter((i) => i.blocked?.expire).length : 0
    return { ...base, action: a, label: `${ACTION_META[action].label}${countSuffix(a.ids.length, g.count - people)}`, confirm: confirmFor(action, a.ids.length, g.count, people), undoable: action === 'expire' || action === 'close_revert' || action === 'keep_fix', actionable: true }
  }

  const prefer = copy?.prefer
  if (prefer === 'worker') {
    const items = g.items.filter((i) => i.reportId).map((i) => ({ reportId: i.reportId!, projectId: i.projectId }))
    const sendable = items.filter((i) => workerApps.has(i.projectId))
    if (sendable.length > 0) {
      const noWorkerApps = [...new Set(items.filter((i) => !workerApps.has(i.projectId)).map((i) => projectNames.get(i.projectId) ?? 'an app'))]
      const skipped = noWorkerApps.length ? ` ${noWorkerApps.join(', ')} ${noWorkerApps.length === 1 ? 'has' : 'have'} no worker, so ${noWorkerApps.length === 1 ? 'its reports stay' : 'their reports stay'} here.` : ''
      return {
        ...base,
        action: { kind: 'worker', items: sendable, noWorkerApps },
        label: `Send to my worker${countSuffix(sendable.length, g.count)}`,
        confirm: `Put ${reportsWord(sendable.length)} at the top of your worker's queue. It starts on them after what it is working on now. Undo takes them out of the queue.${skipped}`,
        undoable: true,
        actionable: true,
      }
    }
    // No worker for these apps: set them aside instead, when the group allows it.
    // Bugs nobody tried to fix are decided one by one: setting them all aside was the page's first button.
    return (g.id === 'no_fix_old' ? null : run('expire')) ?? open()
  }
  if (prefer === 'open') return open()
  if (prefer) return run(prefer) ?? open()
  // A group this file has no words for (a PR held in review, CI or the merge queue): the list
  // below has its button, often shared with other groups under one heading. A second button
  // here with another count is what "one button, one count" forbids (2026-11-22).
  const primary = groupPrimary(g)
  return primary ? { ...base, action: { kind: 'below' }, label: `${ACTION_META[primary.action].label}: see below`, confirm: '', undoable: false, actionable: true } : open()
}

/**
 * Groups whose one button is the panel's: the list drops its own copy of that button (its More
 * menu stays), so the page shows one button and one count per group. `heroGroupIds`: the groups
 * the Start here button runs; the panel points to it instead of a button of its own.
 */
export function panelButtonGroupIds(causes: readonly StuckCause[], heroGroupIds: ReadonlySet<string>): Set<string> {
  return new Set(causes.filter((c) => (c.action.kind === 'pipeline' || c.action.kind === 'worker') && !heroGroupIds.has(c.groupId)).map((c) => c.groupId))
}

/** "Done · 100 set aside", the verb per action. */
export function doneVerb(action: CauseAction): string {
  if (action.kind === 'worker') return 'sent to your worker'
  if (action.kind !== 'pipeline') return 'done'
  switch (action.action) {
    case 'expire':
      return 'set aside'
    case 'unexpire':
      return 'put back'
    case 'close_revert':
      return 'closed'
    case 'keep_fix':
      return 'kept'
    case 'mark_fixed':
      return 'closed as fixed'
    case 'dismiss':
      return 'closed'
    default:
      return 'done'
  }
}
