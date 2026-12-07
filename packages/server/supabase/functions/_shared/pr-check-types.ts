/**
 * FILE: packages/server/supabase/functions/_shared/pr-check-types.ts
 * PURPOSE: The stored shapes of "Mushi check" (ADR 0116), with no imports, so
 *          a reader of pr_checks (the api function's Pull requests list and
 *          Merge button) does not pull the rules into its upload: a type-only
 *          import still counts toward a function's bundle there.
 */

export type PrRuleId =
  | 'duplicate-sentence'
  | 'raw-identifier'
  | 'status-vocabulary'
  | 'box-in-box'
  | 'destructive-preselected'
  | 'destructive-no-confirm'
  | 'cross-app-ddl'

export interface PrRuleHit {
  rule: PrRuleId
  file: string
  /** 1-based line in the head file (or in the patch's new side when the file was not read). */
  line: number
  /** The line, cut to 160 characters. */
  text: string
  /** One plain sentence: what is wrong and what to do. */
  message: string
}

/** A hit of any rule an item lists (file and line), as GitHub's detail text and the console show it. */
interface PrCheckHit {
  /** A PrRuleId, a migration rule (migration-safety.ts) or 'test-weakened'. */
  rule: string
  file: string
  line: number
  text: string
  message: string
}

export type PrCheckOutcome = 'pass' | 'hold' | 'not_checked'
export type PrCheckItemId = 'screens' | 'design_rules' | 'comprehension' | 'destructive' | 'ci_config' | 'facts' | 'folded_fixes' | 'policies' | 'migrations' | 'tests' | 'api_contract' | 'guards'
export type PrCheckItemStatus = 'pass' | 'fail' | 'not_checked' | 'not_needed'

export interface PrCheckItem {
  id: PrCheckItemId
  status: PrCheckItemStatus
  /** "Screens: 7 → 5 on /settings (held)", "Easy to understand: 2 problems". */
  label: string
  /** One sentence: what is wrong, or why it was not checked. */
  detail: string
  /** Rule hits with file and line (static checks). */
  hits?: PrCheckHit[]
  /** Changed content facts, before and after, side by side. */
  facts?: Array<{ file: string; line: number; before: string; after: string }>
  evidence?: Record<string, unknown>
  /**
   * A Not checked that never stops a merge (ADR 0122): the side-by-side look
   * at a screen did not finish in time. GitHub reads it neutral; it is shown,
   * never a pass.
   */
  advisory?: boolean
}

/** Every Not checked item is advisory (and there is at least one): the check is neutral and blocks nothing. */
export function onlyAdvisoryGaps(checks: ReadonlyArray<Pick<PrCheckItem, 'status' | 'advisory'>> | null | undefined): boolean {
  const gaps = (checks ?? []).filter((c) => c.status === 'not_checked')
  return gaps.length > 0 && gaps.every((c) => c.advisory === true)
}

/** A Mushi check setting, as project_settings.pr_check_mode stores it. */
export type PrCheckMode = 'off' | 'warn' | 'block'
