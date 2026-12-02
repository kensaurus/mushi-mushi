/**
 * FILE: packages/server/supabase/functions/_shared/prompt-stages.ts
 * PURPOSE: The prompt_versions stages a project may clone and customise.
 *          Exactly the stages some worker reads through getPromptForStage
 *          (prompt-ab.ts); a project row for any other stage would never be
 *          served. Prompt Lab's POST /prompts used to accept only stage1 and
 *          stage2, so Clone failed on the Judge, Fix-worker, Intelligence,
 *          NL and Synthetic tabs although those workers honour overrides.
 *
 *          Mirrored in apps/admin/src/components/prompt-lab/types.ts
 *          (CUSTOMIZABLE_PROMPT_STAGES); keep the two lists equal.
 */
export const CUSTOMIZABLE_PROMPT_STAGES = [
  'stage1', // fast-filter
  'stage2', // classify-report, generate-synthetic
  'judge', // judge-batch
  'fix', // fix-worker
  'intelligence', // intelligence-report
  'nl_plan', // _shared/nl-query.ts
  'nl_summary', // _shared/nl-query.ts
  'synthetic', // generate-synthetic
  'inventory-propose', // inventory-propose
  'sentinel', // sentinel-audit
] as const

type CustomizablePromptStage = (typeof CUSTOMIZABLE_PROMPT_STAGES)[number]

export function isCustomizablePromptStage(stage: unknown): stage is CustomizablePromptStage {
  return typeof stage === 'string' && (CUSTOMIZABLE_PROMPT_STAGES as readonly string[]).includes(stage)
}

/**
 * Which prompt_versions rows Prompt Lab may list for a caller, as a PostgREST
 * `or` filter: the default prompts plus the versions of the caller's own
 * projects. Null when the caller has no project: there is nothing for them to
 * customise, so they see no prompt text. Prompts reach the console only
 * through this route; the table is closed to the anon and authenticated roles
 * (migration 20261202260000).
 */
export function promptLabVisibilityFilter(projectIds: readonly string[]): string | null {
  if (projectIds.length === 0) return null
  return `project_id.is.null,project_id.in.(${projectIds.join(',')})`
}

/**
 * A default prompt's text is sent to the console only when its stage can be
 * customised, because Clone copies that text into the project's own row. The
 * console shows the other defaults as "Built-in" (score and traffic only), so
 * their text stays on the server.
 */
export function withholdBuiltInTemplate<
  T extends { project_id: string | null; stage: string; prompt_template: string },
>(row: T): T {
  if (row.project_id !== null || isCustomizablePromptStage(row.stage)) return row
  return { ...row, prompt_template: '' }
}
