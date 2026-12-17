/**
 * FILE: apps/admin/src/lib/northStar.ts
 * PURPOSE: Whose voice the north-star numbers test (owner's console audit, 2026-12-16). Each app's
 *          promise numbers count its own reports. The baseline app is the one whose numbers stand for
 *          "your users": the owner's choice, else their app with the most reports from its users in 30
 *          days (server: _shared/north-star-baseline.ts). Home and Promises say which app it is and
 *          why, and Mushi Mushi's own app says its users are its builders.
 */

import { isMushiSelfProject } from './projectMushiEnv'

export interface BaselineAnswer {
  baseline: { projectId: string; name: string; userReports: number; why: 'owner_chose' | 'most_user_reports' } | null
  isThis: boolean
  canSet: boolean
  apps: Array<{ projectId: string; name: string; userReports: number }>
}

/** On Mushi Mushi's own app: its users are its builders. */
export const BUILDERS_LINE = "This app's users are its builders, so these numbers test Mushi Mushi, not your users."

const reportsWords = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'report' : 'reports'} from its users in 30 days`

/**
 * The one line above the promises: which app the north-star numbers stand for, and why. Null when
 * the server sent no baseline (an older server, or its read failed): nothing is guessed.
 */
export function baselineLine(b: BaselineAnswer | null | undefined): string | null {
  if (!b) return null
  if (!b.baseline) return 'No app has reports from its users in the last 30 days, so no app stands for your users yet.'
  const why = b.baseline.why === 'owner_chose' ? 'you chose it' : `it has the most, ${reportsWords(b.baseline.userReports)}`
  return b.isThis
    ? `Your north-star baseline: this app, because ${why}.`
    : `Your north-star baseline is ${b.baseline.name}, because ${why}. This app's numbers count its own reports.`
}

/** Mushi Mushi's own app gets the builders line above its promises. */
export function showBuildersLine(projectId: string | null | undefined): boolean {
  return isMushiSelfProject(projectId ?? null)
}
