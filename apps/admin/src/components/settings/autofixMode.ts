/**
 * FILE: apps/admin/src/components/settings/autofixMode.ts
 * PURPOSE: The autonomy dial's words (ADR 0075 §5), for Settings → General.
 *          The server owns what each position does
 *          (packages/server/supabase/functions/_shared/autofix-mode.ts);
 *          keep the three ids in step.
 */

export type AutofixMode = 'diagnose_only' | 'on_request' | 'confident'

export const AUTOFIX_MODE_OPTIONS: ReadonlyArray<{ id: AutofixMode; label: string; help: string }> = [
  {
    id: 'diagnose_only',
    label: 'Diagnose only',
    help: 'Mushi Mushi explains each bug and never writes a fix.',
  },
  {
    id: 'on_request',
    label: 'Draft a fix when I ask',
    help: 'Mushi Mushi writes a fix only when you press Fix on a bug.',
  },
  {
    id: 'confident',
    label: 'Draft fixes for confident diagnoses',
    // ADR 0134: "confident" means a kind of report whose fixes provably ship, not the model's own number.
    help: 'Mushi Mushi also writes fixes on its own, for kinds of report whose fixes usually ship.',
  },
]

/** Where the position is changed. */
export const AUTOFIX_MODE_PATH = '/settings?tab=general#autofix-mode'

/** What starts a fix, for the places that show fixes (components/fixes/FixStartLine.tsx). */
export function fixStartWords(mode: AutofixMode): string {
  if (mode === 'on_request') return 'A fix starts when you press Fix.'
  if (mode === 'confident') return 'A fix starts when you press Fix, or on its own for kinds of report whose fixes usually ship.'
  return 'Mushi Mushi explains bugs and writes no fixes.'
}

/**
 * Who merges. With "Decide for me" on, approved fixes merge by themselves except those that need a person
 * (ADR 0055, ADR 0075 point 5). REGRESSION (2027-01-01): "Nothing merges without you, in any setting." An answer
 * without the switch (an older server) says neither.
 */
export function whoMergesWords(autoDecide: unknown): string | undefined {
  if (autoDecide === true) return 'Decide for me is on: approved fixes merge by themselves, except those that need a person.'
  if (autoDecide === false) return 'Nothing merges without you.'
  return undefined
}

export function isAutofixMode(v: unknown): v is AutofixMode {
  return AUTOFIX_MODE_OPTIONS.some((o) => o.id === v)
}

/** The help line for a position; unknown reads as Diagnose only, like the server. */
export function autofixModeHelp(mode: AutofixMode | null | undefined): string {
  return (AUTOFIX_MODE_OPTIONS.find((o) => o.id === mode) ?? AUTOFIX_MODE_OPTIONS[0]!).help
}
