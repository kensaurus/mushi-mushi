/**
 * FILE: apps/admin/src/lib/needsYouRun.ts
 * PURPOSE: One bug after the other on a phone. A tap on a bug that needs you keeps the list as it stood at
 *          that moment, so "2 of 4" and the next bug stay the same while the real list sorts itself again.
 *          Ids only, for this tab and this person; signing out deletes it.
 */

import { getAccountsSnapshot } from './accountSessions'

export interface RunEntry {
  reportId: string
  /** The bug's own app: a run can cross apps. */
  projectId: string | null
}

interface NeedsYouRun {
  user: string
  startedAt: number
  entries: RunEntry[]
  decided: string[]
  /** When the last decision was taken. */
  decidedAt?: number
}

const KEY = 'mushi:needs-you-run'

function store(run: NeedsYouRun | null): void {
  try {
    if (run) window.sessionStorage.setItem(KEY, JSON.stringify(run))
    else window.sessionStorage.removeItem(KEY)
  } catch {
    // Storage is off: each bug opens by itself, without a count.
  }
}

export function clearRun(): void {
  store(null)
}

export function startRun(entries: readonly RunEntry[]): void {
  const user = getAccountsSnapshot().activeUserId
  if (!user || entries.length === 0) return clearRun()
  store({ user, startedAt: Date.now(), entries: entries.map(({ reportId, projectId }) => ({ reportId, projectId })), decided: [] })
}

const isEntry = (e: unknown): e is RunEntry => {
  const { reportId, projectId } = (e ?? {}) as Partial<RunEntry>
  return typeof reportId === 'string' && (projectId === null || typeof projectId === 'string')
}

/** This person's run; null without one. */
export function readRun(): NeedsYouRun | null {
  try {
    const run = JSON.parse(window.sessionStorage.getItem(KEY) ?? 'null') as Partial<NeedsYouRun> | null
    if (!run || !run.user || run.user !== getAccountsSnapshot().activeUserId) return null
    if (typeof run.startedAt !== 'number' || !Array.isArray(run.entries) || !run.entries.every(isEntry) || !Array.isArray(run.decided)) return null
    return run as NeedsYouRun
  } catch {
    return null
  }
}

/** Where a bug stands in the run; null when it is not in it. */
export function placeInRun(run: NeedsYouRun, reportId: string): { at: number; of: number; previous?: RunEntry; next?: RunEntry } | null {
  const i = run.entries.findIndex((e) => e.reportId === reportId)
  return i < 0 ? null : { at: i + 1, of: run.entries.length, previous: run.entries[i - 1], next: run.entries[i + 1] }
}

/** The person decided this bug. `next` is the next one still open; a bug they stepped over stays in the list. */
export function decideInRun(reportId: string): { next: RunEntry | null; left: number } | null {
  const run = readRun()
  const i = run?.entries.findIndex((e) => e.reportId === reportId) ?? -1
  if (!run || i < 0) return null
  const decided = [...new Set([...run.decided, reportId])]
  store({ ...run, decided, decidedAt: Date.now() })
  return {
    next: run.entries.slice(i + 1).find((e) => !decided.includes(e.reportId)) ?? null,
    left: run.entries.length - decided.length,
  }
}

const SAY_FOR_MS = 10 * 60_000

/** Home says it for a while after the last bug: how many, and how long that took. */
export function finishedRun(): { decided: number; minutes: number } | null {
  const run = readRun()
  if (!run?.decidedAt || run.decided.length < run.entries.length || Date.now() - run.decidedAt > SAY_FOR_MS) return null
  return { decided: run.decided.length, minutes: Math.floor((run.decidedAt - run.startedAt) / 60_000) }
}

/** The close was taken back: the bug needs somebody again. */
export function reopenInRun(reportId: string): void {
  const run = readRun()
  if (run) store({ ...run, decided: run.decided.filter((id) => id !== reportId) })
}
