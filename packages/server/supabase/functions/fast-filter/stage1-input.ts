/**
 * FILE: packages/server/supabase/functions/fast-filter/stage1-input.ts
 * PURPOSE: What live Stage 1 sends a model for one report: the system prompt (the app's A/B
 *          prompt row or the default, with the breakdown block while ebt_v1 is on), the schema,
 *          and the user prompt built from the report itself, the native-error playbook and the
 *          reporter's "What happened?" choice.
 *
 *          One builder for fast-filter's live path and its breakdown backfill (review r3 P0-1,
 *          2026-12-10), so a backfilled first read is read from exactly what a live one is. The
 *          backfill read only the stored extract before, and agreed far less with the consensus
 *          of four models on the report text (κ 0.52 against 0.69 for the body read). Stage 1
 *          already reads the raw report, so this changes no air gap: Stage 2 still reads only the
 *          extract and the numbers-only evidence summary.
 *
 *          The caller passes the report already through reportForModel, so the scrub stays
 *          visible where the report is read (report-for-model-guard.test.ts).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { getPromptForStage, type PromptSelection } from '../_shared/prompt-ab.ts'
import { nativePlaybookForReport } from '../_shared/native-config-db.ts'
import {
  buildStage1UserPrompt,
  stage1ExperienceUserSection,
  stage1Schema,
  stage1SchemaWithExperience,
  STAGE1_DEFAULT_PROMPT,
  withStage1Experience,
} from '../_shared/stage1-prompt.ts'

interface Stage1Input {
  promptSelection: PromptSelection
  systemPrompt: string
  /** Typed as the plain schema; the parse at run time uses the one chosen here. */
  schema: typeof stage1Schema
  userPrompt: string
}

/**
 * Live Stage 1's input for one report. `scrubbedReport` is the reportForModel copy.
 * `breakdown`: ask for the provisional breakdown too, with the reporter's choice.
 */
export async function buildStage1Input(
  db: SupabaseClient,
  projectId: string,
  // deno-lint-ignore no-explicit-any
  scrubbedReport: any,
  opts: { breakdown: boolean; reporterFeeling: unknown },
): Promise<Stage1Input> {
  const promptSelection = await getPromptForStage(db, projectId, 'stage1')
  const basePrompt = promptSelection.promptTemplate ?? STAGE1_DEFAULT_PROMPT
  const systemPrompt = opts.breakdown ? withStage1Experience(basePrompt) : basePrompt
  const schema = (opts.breakdown ? stage1SchemaWithExperience : stage1Schema) as unknown as typeof stage1Schema
  // A known native SDK error (ADR 0086): its meaning and ordered checks, an
  // open native_config finding first. Stage 1 already reads the raw report,
  // so the section may quote the matched words.
  const nativePlaybook = await nativePlaybookForReport(db, { ...scrubbedReport, project_id: projectId }, { quoteEvidence: true })
  const userPrompt = buildStage1UserPrompt(scrubbedReport, nativePlaybook)
    + (opts.breakdown ? stage1ExperienceUserSection(opts.reporterFeeling) : '')
  return { promptSelection, systemPrompt, schema, userPrompt }
}
