/**
 * FILE: apps/admin/src/lib/experimentsView.ts
 * PURPOSE: Pure helpers for the Experiments page: the tab a visit with no `?tab=` opens on, and
 *          the variant-weight parser for the New form.
 */

import type { ExperimentsStats, ExperimentsTabId } from '../components/experiments/ExperimentsStatsTypes'

/** The list once an experiment exists, else the New form. */
export function resolveExperimentsLandingTab(stats: ExperimentsStats): ExperimentsTabId {
  if (stats.topPriority === 'running') return 'experiments'
  if (stats.topPriority === 'draft_ready' || stats.topPriority === 'draft_incomplete') return 'experiments'
  if (stats.topPriority === 'winners_found') return 'experiments'
  if (stats.topPriority === 'no_experiments') return 'new'
  if (stats.totalExperiments > 0) return 'experiments'
  return 'new'
}

/** A variant weight typed in a form: a number in [0, 1], else null. */
export function parseVariantWeight(raw: string | number): number | null {
  if (typeof raw === 'string' && raw.trim() === '') return null
  const n = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : null
}
