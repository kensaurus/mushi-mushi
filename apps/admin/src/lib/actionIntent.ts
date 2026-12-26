/**
 * FILE: apps/admin/src/lib/actionIntent.ts
 * PURPOSE: One map from what an action does to how it looks (owner,
 *          2026-11-27: "fix could be a red button, triage could be a yellow
 *          button"). Row and inline actions pass an intent to `Btn`
 *          (`<Btn intent="fix">`) instead of picking classes per page.
 *
 * The hue is in the icon, never in the fill: the view's first action is filled in ink, whatever its
 * intent (ADR 0163 §3). The hues are the severity hues (lib/chipTone.ts SEVERITY_TONE), so a
 * Critical bug's chip and the wrench of its Fix are the same red, a High bug's chip and the flag of
 * its Triage the same amber:
 *
 *   fix         a red wrench   (Start a fix, Fix it)
 *   triage      an amber flag  (Triage →)
 *   primary     the first action (Open backlog, Open the worst, Save)
 *   neutral     secondary actions (View, Open, Details, Retry)
 *   destructive irreversible confirm (Delete, Revoke) — red fill, never a row action
 *
 * Contrast for every fill/ink pair: console-tone-contrast.test.ts (server suite).
 */

export type ActionIntent = 'fix' | 'triage' | 'primary' | 'neutral' | 'destructive'

/** Btn variant for each intent. `fix` and `triage` are their own variants. */
export const ACTION_INTENT_VARIANT = {
  fix: 'fix',
  triage: 'triage',
  primary: 'primary',
  neutral: 'ghost',
  destructive: 'destructive',
} as const satisfies Record<ActionIntent, string>
