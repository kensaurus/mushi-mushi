/**
 * FILE: apps/admin/src/lib/severityTraffic.ts
 * PURPOSE: The console's one severity palette (ADR 0169): the fill, the word on it, and the names. A row's edge,
 *          a count, a bar and a drawn bug all take their colour here, so a severity looks the same everywhere.
 *          Colour is never alone: the shape (components/signal/SeverityMark) and the word go with it.
 */

export type SeverityLookKey = 'critical' | 'high' | 'medium' | 'low' | 'unrated'

interface SeverityLook {
  key: SeverityLookKey
  bg: string
  /** The words on `bg`, at least 6:1 in every theme. */
  on: string
  /** The same fill inside a drawing. */
  fill: string
  label: string
  /** For a dense cell. */
  short: string
}

/** @internal Exported for unit tests only. */
export const SEVERITY_LOOK: Readonly<Record<SeverityLookKey, SeverityLook>> = {
  critical: { key: 'critical', bg: 'bg-sev-critical', on: 'text-on-sev-critical', fill: 'fill-sev-critical', label: 'Critical', short: 'Crit' },
  high: { key: 'high', bg: 'bg-sev-high', on: 'text-on-sev', fill: 'fill-sev-high', label: 'High', short: 'High' },
  medium: { key: 'medium', bg: 'bg-sev-medium', on: 'text-on-sev', fill: 'fill-sev-medium', label: 'Medium', short: 'Med' },
  low: { key: 'low', bg: 'bg-sev-low', on: 'text-on-sev', fill: 'fill-sev-low', label: 'Low', short: 'Low' },
  unrated: { key: 'unrated', bg: 'bg-sev-unrated', on: 'text-on-sev', fill: 'fill-sev-unrated', label: 'Not scored', short: '—' },
}

/** Any other word a server sends has no colour of its own. */
export function severityLook(severity: string | null | undefined): SeverityLook {
  return Object.values(SEVERITY_LOOK).find((s) => s.key === severity) ?? SEVERITY_LOOK.unrated
}
