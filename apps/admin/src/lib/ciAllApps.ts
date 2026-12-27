/**
 * FILE: apps/admin/src/lib/ciAllApps.ts
 * PURPOSE: "Check all" over several apps (ADR 0162): which ones still wait for their turn, kept for this tab so that a
 *          reload goes on where it was, and the words for the state of one app.
 */

import { findNumber, LOOK_FAILED, type CiAppLine } from './ciUpkeep'
import { consoleDate } from './format'

/** Looks that run at the same time: each reads thousands of jobs from the database. */
export const AT_ONCE = 3
/** A tab that comes back later than this does not start looks nobody expects any more. */
const KEPT_MS = 15 * 60_000

export interface CiBatch {
  at: number
  /** All apps of this press. */
  ids: string[]
  waiting: string[]
  /** What the server said about one that did not start. */
  refused: Record<string, string>
}

const keyOf = (orgId: string) => `mushi:ci-check-all:${orgId}`

export function readBatch(orgId: string, now = Date.now()): CiBatch | null {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(keyOf(orgId)) ?? 'null') as CiBatch | null
    return kept && now - kept.at < KEPT_MS && Array.isArray(kept.ids) && Array.isArray(kept.waiting) && kept.refused ? kept : null
  } catch {
    return null
  }
}

export function keepBatch(orgId: string, batch: CiBatch | null): void {
  try {
    if (batch) window.sessionStorage.setItem(keyOf(orgId), JSON.stringify(batch))
    else window.sessionStorage.removeItem(keyOf(orgId))
  } catch {
    // Without storage it still works, until the page is loaded again.
  }
}

type AppState = { tone: 'info' | 'warn' | 'ok' | 'off'; text: string }

/** Why this app did not start, unless a newer look says more about it. */
export function refusedNow(app: CiAppLine, batch: CiBatch | null): string | null {
  const why = batch?.refused[app.projectId]
  return why && !app.running && ![app.look?.at, app.failed?.at].some((at) => at && Date.parse(at) > batch.at) ? why : null
}

/** One app that is not running, in one line. */
export function appState(app: CiAppLine, batch: CiBatch | null): AppState {
  if (batch?.waiting.includes(app.projectId)) return { tone: 'info', text: 'Waits its turn' }
  const refused = refusedNow(app, batch)
  if (refused) return { tone: 'warn', text: `Not started. ${refused}` }
  if (app.failed) return { tone: 'warn', text: `Not checked, ${consoleDate(app.failed.at, { time: true })}. ${LOOK_FAILED[app.failed.why]}` }
  if (!app.connected) return { tone: 'off', text: 'No GitHub repository' }
  if (!app.look) return { tone: 'off', text: app.enabled ? 'Waits for its first daily look' : 'Not checked yet' }
  const when = consoleDate(app.look.at, { time: true })
  if (app.look.tooManyJobs) return { tone: 'warn', text: `Too many jobs for one look, ${when}` }
  if (app.look.jobs === 0) return { tone: 'off', text: `No jobs to look at, ${when}` }
  if (app.finds === 0) return { tone: 'ok', text: `Nothing found, ${when}` }
  return { tone: 'info', text: `${app.finds} found, ${when}. ${findNumber({ machineHoursWeek: app.machineHoursWeek, earlierHoursWeek: 0, waitingHoursWeek: 0 })}` }
}
