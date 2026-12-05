/**
 * FILE: apps/admin/src/lib/statusWords.ts
 * PURPOSE: The one set of words for the state of a check, a verdict or a stage
 *          (2026-12-05, docs/DESIGN-SYSTEM.md "One status language"). A
 *          connection keeps ConnectionStatus' words; everything else that has a
 *          state says one of these four, with its reason after it:
 *
 *            OK           Mushi checked it recently and nothing needs you.
 *            Needs you    A person must look at it. Red when it blocks
 *                         (critical or high, a held fix), amber otherwise.
 *            Not checked  No proof either way: it never ran, ran over 7 days
 *                         ago, ran only in part, or is not set up.
 *            Running      A check is running now.
 *
 *          Severity is the mark's colour and the count's words ("2 serious"),
 *          never a fifth word. "Partly checked", "To fix", "Blocks", "Healthy"
 *          are retired as status words.
 */

import type { RunStatus } from '../components/signal/StatusMark'

export type StatusWordState = 'ok' | 'needs_you' | 'blocks' | 'not_checked' | 'running'

export const STATUS_WORD_TEXT: Record<StatusWordState, string> = {
  ok: 'OK',
  needs_you: 'Needs you',
  blocks: 'Needs you',
  not_checked: 'Not checked',
  running: 'Running',
}

/** @internal Every word a status pill may say (the comprehension guard and its tests read this). */
export const STATUS_WORDS: ReadonlySet<string> = new Set(Object.values(STATUS_WORD_TEXT))

/** The signal kit's mark for each state: ✓ green, ✕ red, clock amber, ○ grey, ● blue. */
export const STATUS_WORD_MARK: Record<StatusWordState, RunStatus> = {
  ok: 'passed',
  needs_you: 'waiting',
  blocks: 'failed',
  not_checked: 'idle',
  running: 'running',
}
