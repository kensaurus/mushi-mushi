/**
 * FILE: packages/server/supabase/functions/_shared/rollout-flags.ts
 * PURPOSE: Every release flag (ADR 0122), in one list. A change to how Mushi
 *          dispatches, holds, merges or reverts fixes, or to what the SDK
 *          config tells installed widgets, ships behind one of these:
 *            ring0     only apps whose owner chose "Get Mushi changes first";
 *            everyone  every app (the step before the flag is removed);
 *            off       nobody (today's behaviour everywhere).
 *          Ring 0 soaks for at least 24 hours before a reviewed PR moves the
 *          flag to everyone. The operator can pull a flag back without a deploy
 *          (release_flags row). Each flag is removed by its removeBy date:
 *          scripts/check-ring-flags.mjs fails CI once it is overdue. A feature
 *          that stays with the operators has no end date and lives in
 *          operator-flags.ts instead.
 *
 *          Keep one entry per line pair in this exact shape; the CI check
 *          reads this file as text.
 */

export type ReleaseStage = 'off' | 'ring0' | 'everyone'

export interface ReleaseFlag {
  /** Lower snake case; the release_flags row uses the same name. */
  name: string
  /** What changes for an app in the ring, in plain words (shown in the console). */
  description: string
  stage: ReleaseStage
  /**
   * In ring 0, only apps a Mushi operator owns: any app's admin can opt into ring 0. For a change that
   * can spend Mushi's money, send data somewhere new, or merge, close or push by itself.
   */
  ownerOnly?: true
  /** YYYY-MM-DD: the flag and its old branch are deleted by then (at most 30 days after it was added). */
  added: string
  removeBy: string
}

export const RELEASE_FLAGS: readonly ReleaseFlag[] = [
]
