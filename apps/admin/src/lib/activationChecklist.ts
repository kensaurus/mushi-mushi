/**
 * FILE: apps/admin/src/lib/activationChecklist.ts
 * PURPOSE: Home's "First steps" checklist (ADR 0075 §10): the account's three
 *          activation steps, one line each, with one action for the next open
 *          step only. Shown only while a step is open, and only when no other
 *          "do this next" (the setup checklist, the first-report card) holds
 *          the page. The steps come from the server's /home payload
 *          (_shared/activation-steps.ts), computed per account.
 */

type ActivationStepId = 'a1' | 'a2' | 'a3'

export interface ActivationStepsPayload {
  a1: { done: boolean; at: string | null }
  a2: { done: boolean; at: string | null }
  a3: { done: boolean; at: string | null }
  complete: boolean
  next: ActivationStepId | null
  /** While A2 is open: the account's bug-button reports, all its own (server, J6). */
  a2OwnReports?: number
}

interface StepCopy {
  id: ActivationStepId
  label: string
  action: { label: string; to: string }
}

const STEPS: readonly StepCopy[] = [
  // A1 is a diagnosis of your own app (ADR 0075 §10, amended 2026-12-08): the
  // canned test report no longer reaches it, so the action is the report
  // button in your app (a bug you tap from localhost counts).
  { id: 'a1', label: 'Get a bug in your own app diagnosed', action: { label: 'Add the report button', to: '/onboarding?tab=sdk' } },
  { id: 'a2', label: 'Get a bug report from one of your users', action: { label: 'Check the bug button is live', to: '/connect#connect-sdk-health' } },
  { id: 'a3', label: 'Merge your first fix', action: { label: 'Fix a bug', to: '/reports' } },
]

export interface ActivationChecklistView {
  rows: Array<{ id: ActivationStepId; label: string; done: boolean; why?: string }>
  doneCount: number
  /** The one action: the next open step's. */
  next: { id: ActivationStepId; label: string; to: string }
}

/**
 * The checklist to show, or null to show nothing: no steps read (an older
 * server, a failed read), all three done, or another "do this next" already
 * on the page.
 */
/**
 * Why an open step is still open when it looks done (J6, user-walk 2026-12-06): eight reports in,
 * yet "Get a bug report from one of your users" not done. They were the owner's own.
 */
function whyNotDone(id: ActivationStepId, steps: ActivationStepsPayload): string | undefined {
  if (id !== 'a2' || steps.a2?.done || !steps.a2OwnReports) return undefined
  const n = steps.a2OwnReports
  return `Your ${n === 1 ? 'report' : `${n} reports`} came from you or from localhost, so ${n === 1 ? 'it does not' : "they don't"} count. Share the app and ask someone to tap the bug button.`
}

export function activationChecklist(
  steps: ActivationStepsPayload | null | undefined,
  opts: { otherNextStepShown: boolean },
): ActivationChecklistView | null {
  if (!steps || steps.complete || opts.otherNextStepShown) return null
  const rows = STEPS.map((s) => ({ id: s.id, label: s.label, done: Boolean(steps[s.id]?.done), why: whyNotDone(s.id, steps) }))
  const nextCopy = STEPS.find((s) => s.id === steps.next) ?? STEPS.find((s) => !steps[s.id]?.done)
  if (!nextCopy) return null
  return {
    rows,
    doneCount: rows.filter((r) => r.done).length,
    next: { id: nextCopy.id, label: nextCopy.action.label, to: nextCopy.action.to },
  }
}
