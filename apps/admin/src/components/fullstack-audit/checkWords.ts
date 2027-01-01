/**
 * FILE: apps/admin/src/components/fullstack-audit/checkWords.ts
 * PURPOSE: What Full-stack audit says about a check: its state in the console's one set of status words
 *          (lib/statusWords.ts), its open findings by severity, and what it looks at. Pure.
 */

import { pluralizeWithCount } from '../../lib/format'
import type { CheckGroup } from '../../lib/gateFindings'
import type { StatusWordState } from '../../lib/statusWords'

/** The dependency check: every open finding is an upgrade to make. */
export const HOLES_GATE = 'portfolio_radar_vulns'

type Severity = 'error' | 'warn' | 'info'

/**
 * @internal Exported for tests. A check's open findings by severity in words, worst first: "1 error · 1 warning · 2 notes", so the
 * rows add up to the errors and warnings the page leads with (2026-11-18).
 */
export function severityParts(findings: ReadonlyArray<{ severity?: string | null }>): string {
  const n: Record<Severity, number> = { error: 0, warn: 0, info: 0 }
  for (const f of findings) n[f.severity === 'error' || f.severity === 'warn' ? f.severity : 'info']++
  const words: Array<[Severity, string, string]> = [
    ['error', 'error', 'errors'],
    ['warn', 'warning', 'warnings'],
    ['info', 'note', 'notes'],
  ]
  return words
    .filter(([k]) => n[k] > 0)
    .map(([k, one, many]) => `${n[k].toLocaleString()} ${n[k] === 1 ? one : many}`)
    .join(' · ')
}

/**
 * What a check looks at, without repeating its title: "App hole checks, daily (04:05 UTC): store
 * listings…" under the title "App hole checks" → "Daily (04:05 UTC): store listings…" (2026-11-18).
 */
export function checksLine(title: string, checks: string): string {
  const base = title.replace(/ checks$/i, '')
  for (const head of [title, base]) {
    if (!checks.toLowerCase().startsWith(head.toLowerCase())) continue
    const after = checks.slice(head.length)
    const rest = after.replace(/^[,:]? +/, '')
    if (rest === after || rest.length === 0) continue
    return rest.charAt(0).toUpperCase() + rest.slice(1)
  }
  return checks
}

/** Only notes are open: worth reading, nothing to fix. An upgrade to make counts, however small. */
function onlyNotes(g: Pick<CheckGroup, 'gate' | 'open' | 'findings'>): boolean {
  return g.open > 0 && g.gate !== HOLES_GATE && g.findings.every((f) => f.severity !== 'error' && f.severity !== 'warn')
}

/**
 * A check's state. Old or unfinished is "Not checked": no proof either way. Notes alone are OK: "Needs
 * you · 8 notes" stood under "1 warning is open", so nobody knew what to do (console walk, 2027-01-01).
 */
export function checkWord(g: Pick<CheckGroup, 'gate' | 'status' | 'stale' | 'open' | 'findings'>): StatusWordState {
  if (g.stale || g.status === 'error') return 'not_checked'
  if (g.status === 'fail') return 'blocks'
  if (onlyNotes(g)) return 'ok'
  if (g.status === 'warn' || g.open > 0) return 'needs_you'
  if (g.status === 'pass') return 'ok'
  return 'not_checked'
}

/** Nothing open but notes in a recent run that finished: no proof is missing and nobody has to look. */
export function isQuiet(g: CheckGroup): boolean {
  return (g.open === 0 || onlyNotes(g)) && g.status !== 'error' && g.status !== 'fail' && !g.stale
}

/** Whole days since the check's newest run; null when it never recorded a time. */
export function daysOld(g: Pick<CheckGroup, 'ranAt'>, now: number = Date.now()): number | null {
  return g.ranAt ? Math.floor((now - Date.parse(g.ranAt)) / 86_400_000) : null
}

/** What follows the word in the list: the open findings, or why there are none. */
export function checkReason(g: CheckGroup): string {
  if (g.status === 'error') return 'The last run could not finish'
  const days = daysOld(g)
  const old = g.stale ? (days === null ? 'It has no run date' : `${pluralizeWithCount(days, 'day')} old: run it again`) : ''
  const found = g.open > 0 ? severityParts(g.findings) : g.status === 'fail' ? 'Failed with no finding listed' : old ? '' : 'Nothing open'
  return [found, old].filter(Boolean).join(' · ')
}
