/**
 * FILE: packages/server/supabase/functions/_shared/prompt-eval.ts
 * PURPOSE: Run one prompt version over its stage's golden set (ADR 0089).
 *          Same system prompt composition, output schema and model as
 *          production; the user message follows production's layout with the
 *          optional context sections left out. The model call is injected:
 *          the Prompt Lab route passes the project's keys, the
 *          `prompts:eval` script passes a developer's key.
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
  stage1EvalUserPrompt,
  stage2EvalUserPrompt,
  summariseGoldenRun,
  type GoldenCaseOutcome,
  type GoldenRunSummary,
  type GoldenSet,
  type GoldenStage,
} from './prompt-golden.ts'
import { withPlainWriting } from './plain-writing.ts'
import { stage1Schema, STAGE1_DEFAULT_PROMPT } from './stage1-prompt.ts'
import { STAGE2_DEFAULT_PROMPT } from './stage2-prompt.ts'
import { stage2Schema } from './classify-stage2-schema.ts'
import { buildJudgeUserPrompt, judgeSchema, judgeSystemPrompt, type JudgeReportInput } from './judge-prompt.ts'
import { JUDGE_EFFORT, JUDGE_MODEL, STAGE1_MODEL, STAGE2_EFFORT, STAGE2_MODEL } from './models.ts'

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

/** The system prompt production sends for this template (null = the built-in default). */
export function productionSystemPrompt(stage: GoldenStage, template: string | null): string {
  if (stage === 'stage1') return template ?? STAGE1_DEFAULT_PROMPT
  if (stage === 'stage2') return withPlainWriting(template ?? STAGE2_DEFAULT_PROMPT)
  return judgeSystemPrompt(template)
}

export function evalUserPrompt(stage: GoldenStage, input: Record<string, unknown>): string {
  if (stage === 'stage1') return stage1EvalUserPrompt(input)
  if (stage === 'stage2') return stage2EvalUserPrompt(input)
  return buildJudgeUserPrompt(input as unknown as JudgeReportInput)
}

export function evalSchema(stage: GoldenStage): ZodType<unknown> {
  if (stage === 'stage1') return stage1Schema as unknown as ZodType<unknown>
  if (stage === 'stage2') return stage2Schema as unknown as ZodType<unknown>
  return judgeSchema as unknown as ZodType<unknown>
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
        outcomes[i] = scoreGoldenCase(opts.stage, c, (res.object ?? null) as Record<string, unknown> | null)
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
