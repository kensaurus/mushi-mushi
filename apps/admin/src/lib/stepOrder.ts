/**
 * FILE: apps/admin/src/lib/stepOrder.ts
 * PURPOSE: Numbered steps tick in order: a later step is never ✓ while an
 *          earlier one is not done (owner's re-check 2026-12-01: R14, the
 *          Screens capture card showed "✓ Last capture" under a failed
 *          "Workflow merged"; R17, Set up ticked step 4 before step 3).
 *          The server's setup count follows the same rule
 *          (_shared/setup-steps.ts `requiredStepsDone`).
 */

export function inOrder<T extends { done: boolean }>(steps: readonly T[]): T[] {
  let open = false
  return steps.map((step) => {
    const done = step.done && !open
    if (!done) open = true
    return done === step.done ? step : { ...step, done }
  })
}
