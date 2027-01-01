/**
 * FILE: packages/server/supabase/functions/_shared/autofix-mode.ts
 * PURPOSE: The autonomy dial (ADR 0075 §5). One setting per project, three
 *          positions:
 *
 *            diagnose_only  Mushi explains bugs and never drafts a fix.
 *            on_request     Mushi drafts a fix when a person asks for one.
 *            confident      Mushi also drafts fixes on its own, but only for
 *                           kinds of report whose fixes provably ship more
 *                           often than not (ADR 0134, autofix-brakes.ts
 *                           uncertifiedFor) and within the brakes. The label
 *                           "confident diagnoses" stays; the model's own
 *                           confidence no longer decides it.
 *
 *          Who merges is another switch, "Decide for me" (ADR 0055).
 *
 *          Stored in project_settings.autofix_mode (migration
 *          20261130180000). `autofix_enabled` stays, derived from the mode and
 *          written in the same statement (autofixModeColumns), so its many
 *          readers (the dispatch routes, Slack, activation) keep working:
 *          enabled means "a person may start a fix".
 *
 *          NULL in autofix_mode is a project from before the dial, which
 *          never chose a position. It gets the safe one, never 'confident':
 *          autofix_enabled true is 'on_request' (a person may still start a
 *          fix), false is 'diagnose_only'. Fixes start on their own only
 *          after a person picks "Draft fixes for confident diagnoses".
 *          (Until 2026-12-05 NULL with autofix_enabled read as 'confident',
 *          so 8 apps drafted fixes on their own without anyone choosing it.)
 *          New rows get 'diagnose_only' from the column default.
 *
 *          Pure: no imports, so vitest loads it directly.
 */

export const AUTOFIX_MODES = ['diagnose_only', 'on_request', 'confident'] as const
export type AutofixMode = (typeof AUTOFIX_MODES)[number]

/** Where a new project starts (the column default says the same). @internal */
export const NEW_PROJECT_AUTOFIX_MODE: AutofixMode = 'diagnose_only'

export function isAutofixMode(v: unknown): v is AutofixMode {
  return typeof v === 'string' && (AUTOFIX_MODES as readonly string[]).includes(v)
}

/** The project's position on the dial, from its settings row (or none). */
export function effectiveAutofixMode(
  row: { autofix_mode?: unknown; autofix_enabled?: unknown } | null | undefined,
): AutofixMode {
  if (isAutofixMode(row?.autofix_mode)) return row.autofix_mode
  return row?.autofix_enabled === true ? 'on_request' : 'diagnose_only'
}

/** May a person start a fix? (the value `autofix_enabled` carries). @internal */
export function autofixEnabledFor(mode: AutofixMode): boolean {
  return mode !== 'diagnose_only'
}

/** May Mushi start a fix on its own? */
export function allowsAutomaticFixes(mode: AutofixMode): boolean {
  return mode === 'confident'
}

/** The two columns, always written together. */
export function autofixModeColumns(mode: AutofixMode): { autofix_mode: AutofixMode; autofix_enabled: boolean } {
  return { autofix_mode: mode, autofix_enabled: autofixEnabledFor(mode) }
}

/**
 * The old on/off switch (`{ enabled }`) on the dial. Off is Diagnose only. On
 * from Diagnose only is "when I ask": the console's "Turn on" sits on a bug
 * page where a person asked for one fix, not for fixes on their own. On while
 * already on keeps the position.
 */
export function modeForLegacyToggle(enabled: boolean, current: AutofixMode): AutofixMode {
  if (!enabled) return 'diagnose_only'
  return current === 'diagnose_only' ? 'on_request' : current
}

/** Why an automatic dispatch does not run in this position, or null when it may. */
export function automaticFixBlockedByMode(mode: AutofixMode): string | null {
  if (allowsAutomaticFixes(mode)) return null
  return mode === 'diagnose_only'
    ? 'Skipped: this app is set to "Diagnose only", so Mushi Mushi does not draft fixes (Settings → General).'
    : 'Skipped: this app drafts a fix only when you ask for one (Settings → General).'
}
