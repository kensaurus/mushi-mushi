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
import { publishedDefaultPrompt } from './published-default-prompts.ts'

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
 * The prompt text the console gets for a row. A project's own row keeps its
 * text. A default (project_id null) never sends its stored text:
 * - for a stage that can be customised it sends the text the repository
 *   publishes for that stage and version, because Clone copies it into the
 *   project's own row. A stored default can differ from the published one,
 *   and that text is not the caller's to read;
 * - for any other stage, or a default the repository does not publish, it
 *   sends ''. The console shows those as "Built-in" (score and traffic only).
 */
export function promptTextForConsole<
  T extends { project_id: string | null; stage: string; version: string; prompt_template: string },
>(row: T): T {
  if (row.project_id !== null) return row
  const published = isCustomizablePromptStage(row.stage) ? publishedDefaultPrompt(row.stage, row.version) : null
  return { ...row, prompt_template: published ?? '' }
}

/**
 * The base prompt-auto-tune forks for a project that has no prompt of its own:
 * the default row with the text the repository publishes in place of the
 * stored text, since the candidate lands in the project's own row. Null when
 * the repository publishes no text for that stage and version (auto-tune then
 * skips the stage).
 */
export function forkPublishedDefault<T extends { version: string; prompt_template: string }>(
  stage: string,
  row: T,
): T | null {
  const published = publishedDefaultPrompt(stage, row.version)
  return published === null ? null : { ...row, prompt_template: published }
}
