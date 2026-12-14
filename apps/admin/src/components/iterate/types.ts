/**
 * FILE: apps/admin/src/components/iterate/types.ts
 * PURPOSE: Shared shapes and status styling for the Iterate (PDCA) page.
 */

import type { RunStatus } from '../signal/StatusMark'
import { modelLabel } from '../../lib/claudeModels'

export interface PdcaRun {
  id: string
  project_id: string
  target_url: string
  goal: string
  iterations_target: number
  current_iteration: number
  status: 'queued' | 'running' | 'succeeded' | 'aborted' | 'failed'
  primary_model: string
  judge_model: string
  persona: string
  target_score: number
  started_at: string | null
  finished_at: string | null
  final_score: number | null
  created_at: string
  iterations?: PdcaIteration[]
}

export interface PdcaIteration {
  id: string
  run_id: string
  iteration_n: number
  draft_html_url: string | null
  screenshot_after_url: string | null
  critique_text: string | null
  score: number | null
  score_breakdown: Record<string, number>
  /** null = the model call had no price in the price book. */
  model_cost_usd: number | null
  ms_elapsed: number
  created_at: string
}

/** Run state in the signal kit's words (StatusPill: glyph + colour + edge). */
export const RUN_STATE: Record<PdcaRun['status'], RunStatus> = {
  queued: 'waiting',
  running: 'running',
  succeeded: 'passed',
  aborted: 'cancelled',
  failed: 'failed',
}

export const STATUS_LABEL: Record<PdcaRun['status'], string> = {
  queued: 'Queued',
  running: 'Running',
  succeeded: 'Succeeded',
  aborted: 'Aborted',
  failed: 'Failed',
}

/** The critic personas seeded in `agent_personas`
 *  (migrations/20260520000000_mistake_clusters.sql). The server refuses any
 *  other slug, so this list must match the seed: a server test checks it. */
export const PERSONA_OPTIONS = [
  { value: 'nng-heuristic', label: 'Nielsen Norman (10 usability heuristics)' },
  { value: 'wcag-a11y', label: 'WCAG 2.2 accessibility' },
  { value: 'mobile-first', label: 'Mobile first (thumb reach, touch targets)' },
  { value: 'glanceable-density', label: 'Glanceable density (2-second read)' },
  { value: 'tufte-data-density', label: 'Tufte data density (charts and tables)' },
] as const

/** A readable name for a stored persona slug (older runs may hold retired ones). */
export function personaLabel(slug: string | null | undefined): string {
  const hit = PERSONA_OPTIONS.find((p) => p.value === slug)
  return hit ? hit.label : slug || 'Unknown persona'
}

/** Producer + judge default. Must equal PDCA_DEFAULT_MODEL in
 *  packages/server/supabase/functions/_shared/pdca-models.ts (server
 *  test pdca-models.test.ts checks it). */
export const PDCA_DEFAULT_MODEL = 'claude-sonnet-5-5'

/** A picker row: the model's name from the console's Claude catalog
 *  (lib/claudeModels.ts), plus an optional note. */
function pdcaChoice(id: string, note?: string): { value: string; label: string } {
  return { value: id, label: note ? `${modelLabel(id)} (${note})` : modelLabel(id) }
}

/** Claude only: the runner falls back to OpenAI by itself when Anthropic is
 *  down, so GPT is not a choice here (the server refuses non-Claude ids).
 *  Each id must be a current model in lib/claudeModels.ts, and the server's
 *  pdcaModelError hint names the same ids (both checked by tests). */
export const MODEL_OPTIONS: readonly { value: string; label: string }[] = [
  pdcaChoice(PDCA_DEFAULT_MODEL, 'default'),
  pdcaChoice('claude-opus-5-5'),
  pdcaChoice('claude-fable-5-1', 'most capable'),
  pdcaChoice('claude-haiku-5-5', 'fastest, cheapest'),
]

function scoreTone(pct: number): 'ok' | 'warn' | 'danger' {
  if (pct >= 70) return 'ok'
  if (pct >= 50) return 'warn'
  return 'danger'
}

export function scoreBarClass(pct: number): string {
  const tone = scoreTone(pct)
  if (tone === 'ok') return 'bg-ok'
  if (tone === 'warn') return 'bg-warn'
  return 'bg-danger'
}
