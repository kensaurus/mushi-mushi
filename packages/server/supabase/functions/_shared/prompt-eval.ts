/**
 * FILE: packages/server/supabase/functions/_shared/prompt-eval.ts
 * PURPOSE: Run one prompt version over its stage's golden set (ADR 0089).
 *          Same system prompt composition, output schema, model and
 *          user-message builder as production, with the optional context
 *          sections empty. The model call is injected: the Prompt Lab route
 *          passes the project's keys, the `prompts:eval` script passes a
 *          developer's key.
 *
 * A change here needs a new eval record (`pnpm prompts:eval`); CI checks it.
 */
import type { ZodType } from 'npm:zod@3'
import stage1Set from './prompt-golden/stage1.json' with { type: 'json' }
import stage2Set from './prompt-golden/stage2.json' with { type: 'json' }
import judgeSet from './prompt-golden/judge.json' with { type: 'json' }
import {
  canonicalSha256,
  scoreGoldenCase,
  summariseGoldenRun,
  type GoldenCaseOutcome,
  type GoldenRunSummary,
  type GoldenSet,
  type GoldenStage,
} from './prompt-golden.ts'
import { withPlainWriting } from './plain-writing.ts'
import { buildStage1UserPrompt, stage1ExperienceUserSection, stage1SchemaWithExperience, STAGE1_DEFAULT_PROMPT, withStage1Experience } from './stage1-prompt.ts'
import { buildStage2UserPrompt, stage2ExperienceUserSection, STAGE2_DEFAULT_PROMPT, withExperienceBreakdown } from './stage2-prompt.ts'
import { stage2SchemaWithExperience } from './classify-stage2-schema.ts'
import { buildJudgeUserPrompt, judgeSchema, judgeSystemPrompt, type JudgeReportInput } from './judge-prompt.ts'
import { JUDGE_EFFORT, JUDGE_MODEL, STAGE1_MODEL, STAGE2_EFFORT, STAGE2_MODEL } from './models.ts'
import { isEbCode, refuseDeadWithWorkaround } from './experience-breakdown.ts'

const SETS: Record<GoldenStage, GoldenSet> = {
  stage1: stage1Set as unknown as GoldenSet,
  stage2: stage2Set as unknown as GoldenSet,
  judge: judgeSet as unknown as GoldenSet,
}

export function goldenSet(stage: GoldenStage): GoldenSet {
  return SETS[stage]
}

export function goldenSetSha256(stage: GoldenStage): Promise<string> {
  return canonicalSha256(SETS[stage])
}

/**
 * The system prompt production sends for this template (null = the built-in default).
 * Stages 1 and 2 are measured as composed with release flag ebt_v1 on (ADR 0131): the
 * breakdown block appended and the schema with the breakdown, so the golden set
 * checks the breakdown and that category and severity hold up beside it.
 */
export function productionSystemPrompt(stage: GoldenStage, template: string | null): string {
  if (stage === 'stage1') return withStage1Experience(template ?? STAGE1_DEFAULT_PROMPT)
  if (stage === 'stage2') return withExperienceBreakdown(withPlainWriting(template ?? STAGE2_DEFAULT_PROMPT))
  return judgeSystemPrompt(template)
}

function list(value: unknown): string[] {
  return Array.isArray(value) ? value.map((x) => String(x)) : []
}

/**
 * A Stage 1 golden case as the report row fast-filter reads: console lines
 * are "[level] message", failed requests "METHOD url → status".
 */
function stage1CaseReport(input: Record<string, unknown>): Record<string, unknown> {
  return {
    user_category: input.userCategory ?? 'other',
    description: input.description ?? '',
    // A monitoring case (D27): its source and Sentry's user count, as ingest stores them.
    ...(typeof input.source === 'string' ? { source: input.source } : {}),
    ...(input.sentryUsers !== undefined ? { custom_metadata: { sentryUserCount: input.sentryUsers } } : {}),
    environment: { url: input.url ?? 'unknown', userAgent: 'Mozilla/5.0 (golden set)' },
    console_logs: list(input.consoleErrors).map((line) => {
      const m = /^\[(\w+)\]\s*(.*)$/s.exec(line)
      return m ? { level: m[1], message: m[2] } : { level: 'error', message: line }
    }),
    network_logs: list(input.failedRequests).map((line) => {
      const m = /^(\S+)\s+(\S+)\s+→\s+(\S+)$/.exec(line)
      // A request with no status (FAILED) prints as FAILED, as in production.
      const status = m ? Number(m[3]) || undefined : undefined
      return { method: m?.[1] ?? '', url: m?.[2] ?? line, status, error: status ? undefined : 'failed' }
    }),
  }
}

/** The Stage 2 user message for a golden case: production's builder, the optional context sections empty. */
function stage2CaseUserPrompt(input: Record<string, unknown>): string {
  const extraction = (input.extraction ?? {}) as Record<string, unknown>
  return buildStage2UserPrompt({
    extraction,
    // No reporter category: the golden cases have none, and the builder would
    // otherwise add a "Reporter chose" hint that gives the label away.
    // A monitoring case (D27): its source and Sentry's user count, as ingest stores them.
    scrubbedReport: {
      ...(typeof input.source === 'string' ? { source: input.source } : {}),
      ...(input.sentryUsers !== undefined ? { custom_metadata: { sentryUserCount: input.sentryUsers } } : {}),
    },
    env: input.environment ?? {},
    evidence: input.evidence ?? null,
    sentryContext: '',
    nativePlaybook: '',
    codeContext: '',
    ragResult: { reason: 'golden set' },
    ontologyContext: '',
    inventoryContext: '',
    mcpContextSection: '',
  }) + stage2ExperienceUserSection(input.reporterFeeling)
}

export function evalUserPrompt(stage: GoldenStage, input: Record<string, unknown>): string {
  if (stage === 'stage1') return buildStage1UserPrompt(stage1CaseReport(input), '') + stage1ExperienceUserSection(input.reporterFeeling)
  if (stage === 'stage2') return stage2CaseUserPrompt(input)
  return buildJudgeUserPrompt(input as unknown as JudgeReportInput)
}

export function evalSchema(stage: GoldenStage): ZodType<unknown> {
  if (stage === 'stage1') return stage1SchemaWithExperience as unknown as ZodType<unknown>
  if (stage === 'stage2') return stage2SchemaWithExperience as unknown as ZodType<unknown>
  return judgeSchema as unknown as ZodType<unknown>
}

/**
 * Stage 1's answer as production stores it (review r7 S4): border rule R1 runs after the model
 * (refuseDeadWithWorkaround, stage1ExperienceColumns), so the golden set scores the code that
 * would be written, not the model's raw `dead`. Other stages and fields pass through unchanged.
 * @internal Exported for unit tests.
 */
export function asStored(stage: GoldenStage, object: unknown): Record<string, unknown> | null {
  if (!object || typeof object !== 'object') return null
  const o = object as Record<string, unknown>
  if (stage !== 'stage1' || !isEbCode(o.eb_primary)) return o
  const ruled = refuseDeadWithWorkaround(o.eb_primary, isEbCode(o.eb_secondary) ? o.eb_secondary : null, o.eb_workaround)
  return ruled.refused ? { ...o, eb_primary: ruled.primary, eb_secondary: ruled.secondary } : o
}

/** Platform default model and effort per stage (projects may override the model). */
export const EVAL_DEFAULTS: Record<GoldenStage, { model: string; effort: 'low' | 'medium' }> = {
  stage1: { model: STAGE1_MODEL, effort: 'low' },
  stage2: { model: STAGE2_MODEL, effort: STAGE2_EFFORT },
  judge: { model: JUDGE_MODEL, effort: JUDGE_EFFORT },
}

export interface EvalCall {
  stage: GoldenStage
  system: string
  user: string
  schema: ZodType<unknown>
}

/** One model call; returns the parsed object and the model that answered. */
export type EvalCaller = (call: EvalCall) => Promise<{ object: unknown; model: string }>

export interface GoldenEvalResult extends GoldenRunSummary {
  stage: GoldenStage
  datasetSha256: string
  model: string
}

/**
 * Score one template on its stage's golden set. `baselineScore` is the
 * active version's score on the same set and model (null when there is none).
 */
export async function runGoldenEval(opts: {
  stage: GoldenStage
  template: string | null
  call: EvalCaller
  baselineScore: number | null
  concurrency?: number
}): Promise<GoldenEvalResult> {
  const set = SETS[opts.stage]
  const system = productionSystemPrompt(opts.stage, opts.template)
  const schema = evalSchema(opts.stage)
  const outcomes: GoldenCaseOutcome[] = new Array(set.cases.length)
  const models = new Set<string>()
  let next = 0
  const worker = async () => {
    while (next < set.cases.length) {
      const i = next++
      const c = set.cases[i]!
      try {
        const res = await opts.call({ stage: opts.stage, system, user: evalUserPrompt(opts.stage, c.input), schema })
        models.add(res.model)
        outcomes[i] = scoreGoldenCase(opts.stage, c, asStored(opts.stage, res.object))
      } catch (e) {
        outcomes[i] = { id: c.id, score: 0, passed: false, got: {}, error: (e instanceof Error ? e.message : String(e)).slice(0, 300) }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 6, set.cases.length)) }, worker))
  const summary = summariseGoldenRun(set, outcomes, opts.baselineScore)
  return {
    ...summary,
    stage: opts.stage,
    datasetSha256: await canonicalSha256(set),
    model: [...models].sort().join('+') || 'none',
  }
}
