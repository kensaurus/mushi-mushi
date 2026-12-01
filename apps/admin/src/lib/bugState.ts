/**
 * FILE: apps/admin/src/lib/bugState.ts
 * PURPOSE: The console's view of a bug's one status (ADR 0075 §4). The server
 *          computes it (`packages/server/supabase/functions/_shared/bug-state.ts`)
 *          and returns it as `bug_state` on GET /v1/admin/reports and
 *          GET /v1/admin/reports/:id. Nothing here derives a state: this file
 *          only types the field and picks a chip colour for each state.
 */

import { CHIP_TONE } from './chipTone'

type BugStateName =
  | 'new'
  | 'diagnosed'
  | 'needs_you'
  | 'drafting'
  | 'ready_to_review'
  | 'fix_failed'
  | 'merged'
  | 'live'
  | 'closed'

type BugActionKind = 'fix' | 'retry' | 'review_pr' | 'triage' | 'retry_diagnosis' | 'connect_key' | 'promote' | 'none'

interface BugAction {
  kind: BugActionKind
  label: string
  url?: string | null
  provider?: 'openai' | 'anthropic' | 'cursor' | 'github'
}

export interface BugState {
  state: BugStateName
  label: string
  line: string
  action: BugAction
  fix_offered: boolean
  /** The coding agent's own answer (needs_human, already_fixed, …): the queue row offers the decision inline. */
  agent_verdict?: string
  /** `live`: when the first production deploy containing the fix ran (ISO), from fix-live.ts. */
  live_since?: string
}

/**
 * The chip's words: "Live since 22 Nov" in the viewer's own day once a deploy
 * proved the fix live (re-check 2026-12-01 night, R10: a fix shipped on 22 Nov
 * still said "not seen in production" on 1 Dec), else the server's label.
 */
export function bugStateLabel(state: Pick<BugState, 'state' | 'label' | 'live_since'>, timeZone?: string): string {
  if (state.state !== 'live' || !state.live_since) return state.label
  const d = new Date(state.live_since)
  if (Number.isNaN(d.getTime())) return state.label
  return `Live since ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone })}`
}

/** Chip colour per state. Colour is never the only signal: the chip carries the label. */
export const BUG_STATE_TONE: Readonly<Record<BugStateName, string>> = {
  new: CHIP_TONE.neutral,
  diagnosed: CHIP_TONE.info,
  needs_you: CHIP_TONE.warn,
  drafting: CHIP_TONE.info,
  ready_to_review: CHIP_TONE.ok,
  fix_failed: CHIP_TONE.danger,
  merged: CHIP_TONE.ok,
  live: CHIP_TONE.ok,
  closed: CHIP_TONE.neutral,
}

/** Where `connect_key` sends a person: AI keys live under Settings → keys, GitHub under Integrations. */
export function connectKeyHref(provider: BugAction['provider']): string {
  return provider === 'github' ? '/integrations' : '/settings?tab=byok'
}
