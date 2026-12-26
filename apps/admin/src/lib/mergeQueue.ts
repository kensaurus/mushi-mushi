/**
 * FILE: apps/admin/src/lib/mergeQueue.ts
 * PURPOSE: "Merge when ready" (ADR 0041) for the console: queue fixes' PRs,
 *          read the queue, take one out, and say in one line where it is.
 *
 *          The server's `merge-queue` worker updates a branch that is behind,
 *          waits for CI, merges through the review gate (an Opus "merge" on
 *          the exact commit), one PR per repo at a time, and hands a merge
 *          conflict to a Cursor agent. With release trains (ADR 0044, the
 *          default) it batches an app's approved PRs into one train PR per
 *          interval, so they ship as one deploy and one release.
 */

import { apiFetch } from './supabase'
import { consoleDate } from './format'
import { automationField } from './automatedBrowser'
import type { UpkeepOffer } from './upkeep'

export type MergeQueueState = 'queued' | 'waiting' | 'resolving' | 'blocked' | 'merged' | 'removed'

export interface MergeQueueRow {
  id: string
  fix_attempt_id: string
  project_id: string
  repo: string
  pr_number: number
  state: MergeQueueState
  detail: string | null
  head_sha: string | null
  queued_at: string
  updated_at: string
  merged_at: string | null
  conflict_agents: number
  /**
   * The fail-to-pass proof stored for this head (ADR 0083). Show-only: no
   * test is a valid state. Absent on older API responses.
   */
  proof?: { state: 'proven' | 'no_test' | 'failed' | 'not_run'; label: string }
}

export const MERGE_QUEUE_STATE_LABEL: Record<MergeQueueState, string> = {
  queued: 'Queued',
  waiting: 'Waiting',
  resolving: 'Agent resolving',
  blocked: 'Held',
  merged: 'Merged',
  removed: 'Removed',
}

export function isActiveQueueRow(row: Pick<MergeQueueRow, 'state'>): boolean {
  return row.state === 'queued' || row.state === 'waiting' || row.state === 'resolving' || row.state === 'blocked'
}

/**
 * "4 queued to merge · 1 held · 6 merged today" (empty parts left out). "Queued", not
 * "ready": Fixes' own "Ready to merge" counts approved PRs with green CI, a different set.
 */
export function mergeQueueSummary(rows: Array<Pick<MergeQueueRow, 'state'>>): string {
  const moving = rows.filter((r) => r.state === 'queued' || r.state === 'waiting' || r.state === 'resolving').length
  const blocked = rows.filter((r) => r.state === 'blocked').length
  const merged = rows.filter((r) => r.state === 'merged').length
  const parts: string[] = []
  if (moving) parts.push(`${moving} queued to merge`)
  if (blocked) parts.push(`${blocked} held`)
  if (merged) parts.push(`${merged} merged today`)
  return parts.join(' · ')
}

export type ReleaseMode = 'train' | 'each'
type TrainState = 'building' | 'testing' | 'merged' | 'failed' | 'abandoned'

export interface ReleaseTrain {
  id: string
  project_id: string
  repo: string
  pr_number: number | null
  state: TrainState
  /** Member PR numbers. */
  members: number[]
  attempt: number
  detail: string | null
  created_at: string
  updated_at: string
  merged_at: string | null
  /** The release's merge commit: "Roll back" names it so the server refuses a release that changed. Absent on an older server. */
  merge_sha?: string | null
}

export interface ReleaseSettings {
  projectId: string
  mode: ReleaseMode
  intervalMinutes: number
  maxMembers: number
  /** "Decide for me" (ADR 0055): Mushi queues approved fix PRs and closes held ones. Absent on older API responses. */
  autoDecide?: boolean
  /** The latest Decide-for-me change: on or off, who (masked), when, why. Absent on older API responses. */
  autoDecideChange?: { on: boolean; by: string | null; at: string; reason: string | null } | null
  /** "Merge without CI" (ADR 0083): merge a fix no CI tested. Off by default; absent on older API responses. */
  mergeWithoutCi?: boolean
  /** A "merge" review marks a local worker's draft ready (so trains can merge it). Off by default; absent on older API responses. */
  readyLocalDrafts?: boolean
  /** "Only the owner merges": Mushi merges nothing here and an owner's merge asks for their check. Off by default; absent on older API responses. */
  ownerMergesOnly?: boolean
}

export const TRAIN_INTERVAL_OPTIONS = [60, 180, 360, 720, 1440] as const

export function intervalLabel(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? 'once a day' : `every ${minutes / 1440} days`
  if (minutes % 60 === 0) return minutes === 60 ? 'every hour' : `every ${minutes / 60} hours`
  return `every ${minutes} min`
}

/**
 * One line for a repo's train: "4 fixes · CI running",
 * or when the next one leaves ("2 queued · next train leaves in 4 h"), from the last train.
 */
export function trainLine(train: Pick<ReleaseTrain, 'state' | 'members' | 'attempt' | 'detail'> | null, next?: { lastAt: string | null; intervalMinutes: number; now: Date; ready: number }): string {
  if (train && (train.state === 'building' || train.state === 'testing')) {
    const n = train.members.length
    const parts = [`${n} fix${n === 1 ? '' : 'es'}`]
    if (train.attempt > 1) parts.push(`retry ${train.attempt}`)
    parts.push(train.detail ?? (train.state === 'building' ? 'building' : 'CI running'))
    return parts.join(' · ')
  }
  if (!next || next.ready === 0) return ''
  const leavesAt = next.lastAt ? Date.parse(next.lastAt) + next.intervalMinutes * 60_000 : 0
  const mins = Math.ceil((leavesAt - next.now.getTime()) / 60_000)
  const when = mins <= 1 ? 'leaves within a few minutes' : mins < 90 ? `leaves in ${mins} min` : `leaves in ${Math.round(mins / 60)} h`
  return `${next.ready} queued · next train ${when}`
}

export function prLink(row: Pick<MergeQueueRow, 'repo' | 'pr_number'>): string {
  return `https://github.com/${row.repo}/pull/${row.pr_number}`
}

/**
 * Queue fixes to merge when ready. `personProof` after "Verify it's you" (R4-2): each merge is then
 * the person's verified decision, and a high-risk fix may merge on its own. `commits`: for upkeep, the commit the
 * page showed, by fix; the server sends no other one on.
 */
export async function queueMerges(fixIds: string[], opts: { personProof?: boolean; commits?: Record<string, string | null> } = {}) {
  return apiFetch<{ queued: number; skipped: Array<{ fixId: string; reason: string }>; verified?: boolean }>('/v1/admin/merge-queue', {
    method: 'POST',
    body: JSON.stringify({ fixIds, ...(opts.commits ? { commits: opts.commits } : {}), ...(opts.personProof ? { personProof: true } : {}), ...automationField() }),
  })
}

export async function loadMergeQueue(projectId: string | null) {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
  return apiFetch<{ rows: MergeQueueRow[]; trains?: ReleaseTrain[]; release?: ReleaseSettings[]; upkeep?: UpkeepOffer[] }>(`/v1/admin/merge-queue${qs}`, { cache: 'no-store' })
}

export async function saveReleaseSettings(projectId: string, patch: Partial<Pick<ReleaseSettings, 'mode' | 'intervalMinutes' | 'maxMembers' | 'autoDecide' | 'mergeWithoutCi' | 'readyLocalDrafts' | 'ownerMergesOnly'>> & { reason?: string }) {
  return apiFetch<Record<string, unknown>>(`/v1/admin/projects/${encodeURIComponent(projectId)}/release-settings`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
}

export async function removeFromMergeQueue(id: string) {
  return apiFetch<{ id: string; state: MergeQueueState; restoreWithinMinutes?: number }>(`/v1/admin/merge-queue/${id}`, { method: 'DELETE' })
}

/** Undo for Remove: puts the PR back in the queue (audited; within a few minutes of Remove). `commit`: the one the page showed on the row. */
export async function restoreToMergeQueue(id: string, commit: string | null) {
  return apiFetch<{ id: string; state: MergeQueueState }>(`/v1/admin/merge-queue/${id}/restore`, { method: 'POST', body: JSON.stringify({ commit }) })
}

/**
 * Rows merged in the last 24 h. A PR merged outside the queue long ago and
 * only now taken off it is not "merged today" (2026-12-04).
 */
export function mergedToday<T extends Pick<MergeQueueRow, 'state' | 'merged_at'>>(rows: T[], now: Date): T[] {
  const since = now.getTime() - 24 * 3600_000
  return rows.filter((r) => r.state === 'merged' && (!r.merged_at || Date.parse(r.merged_at) >= since))
}

/**
 * "Turned on 9 Dec 22:53 by Alex Kim: why." Walk r8 #41: "Turned on by someone on 9 Dec
 * 22:53: … Owner delegated 2026-12-09.." The server now names the person from their id; with
 * no name the line leaves "by" out rather than say "someone", and a reason that already ends a
 * sentence gets no second period.
 */
export function autoDecideChangeLine(change: { on: boolean; by: string | null; at: string; reason: string | null }, now?: Date): string {
  const when = consoleDate(change.at, { time: true, now })
  const who = change.by ? ` by ${change.by}` : ''
  const reason = change.reason?.trim()
  // Pausing takes a reason only if given; turning on always has one (auto-decide-change.ts).
  const tail = reason ? `: ${reason}${/[.!?…]$/.test(reason) ? '' : '.'}` : change.on ? '.' : ' (no reason given).'
  return `${change.on ? 'Turned on' : 'Paused'}${when ? ` ${when}` : ''}${who}${tail}`
}
