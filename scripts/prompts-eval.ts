/**
 * FILE: scripts/prompts-eval.ts
 * PURPOSE: Score the built-in stage1, stage2 and judge prompts on their golden
 *          sets with the default models, and write
 *          prompt-golden/eval-record.json (ADR 0089). CI
 *          (scripts/check-prompt-evals.mjs) refuses a prompt, schema, golden
 *          set or model-default change whose record was not regenerated here.
 *
 * Uses the same eval core as Prompt Lab's server-side check
 * (_shared/prompt-eval.ts), so the record and the console measure the same way.
 *
 * Run (Deno, a developer's own key; nothing is sent anywhere but the model API):
 *   ANTHROPIC_API_KEY=... pnpm prompts:eval
 *   pnpm prompts:eval -- --stage judge
 *   pnpm prompts:eval -- --accept-drop "Judge model change; misses reviewed in PR"
 *
 * It prints each stage's score and every missed case. Review them, then commit
 * the record together with the change it covers.
 */
import { claudeGenerateObject } from '../packages/server/supabase/functions/_shared/claude-messages.ts'
import { EVAL_DEFAULTS, runGoldenEval } from '../packages/server/supabase/functions/_shared/prompt-eval.ts'
import type { GoldenStage } from '../packages/server/supabase/functions/_shared/prompt-golden.ts'
import {
  EVAL_RECORD_FILE,
  GOLDEN_SET_FILES,
  GUARDED_PROMPT_FILES,
  MODELS_FILE,
  STAGE_MODEL_CONSTANT,
  normaliseText,
  resolveModelConstants,
} from './prompt-eval-inputs.mjs'

const ROOT = new URL('..', import.meta.url)
const at = (rel: string) => new URL(rel, ROOT)

async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const args = Deno.args
const flag = (name: string) => {
  const i = args.indexOf(name)
  return i > -1 ? args[i + 1] ?? '' : null
}
const onlyStage = flag('--stage') as GoldenStage | null
const acceptDrop = flag('--accept-drop')

const apiKey = Deno.env.get('ANTHROPIC_API_KEY')?.trim()
if (!apiKey) {
  console.error('ANTHROPIC_API_KEY is not set. The eval calls the default Claude models with your own key.')
  Deno.exit(2)
}

const models = resolveModelConstants(await Deno.readTextFile(at(MODELS_FILE))) as Record<string, string>
const previous = await Deno.readTextFile(at(EVAL_RECORD_FILE)).then((t) => JSON.parse(t)).catch(() => null)

const files: Record<string, string> = {}
for (const rel of GUARDED_PROMPT_FILES) files[rel] = await sha256(normaliseText(await Deno.readTextFile(at(rel))))

const stages = (Object.keys(GOLDEN_SET_FILES) as GoldenStage[]).filter((s) => !onlyStage || s === onlyStage)
const out: Record<string, unknown> = { ...(previous?.stages ?? {}) }
let failed = false

for (const stage of stages) {
  const model = models[STAGE_MODEL_CONSTANT[stage]]!
  const result = await runGoldenEval({
    stage,
    template: null,
    baselineScore: null,
    concurrency: 4,
    call: async ({ system, user, schema }) => {
      const r = await claudeGenerateObject({ apiKey, model, schema, effort: EVAL_DEFAULTS[stage].effort, system, prompt: user })
      return { object: r.object, model }
    },
  })
  const prev = previous?.stages?.[stage]
  const previousScore = typeof prev?.score === 'number' && prev?.datasetSha256 === result.datasetSha256 ? prev.score : null
  const misses = result.results.filter((r) => !r.passed).map((r) => ({ id: r.id, got: r.got, ...(r.error ? { error: r.error } : {}) }))
  console.log(`\n${stage}: ${result.score} on ${result.model} (${result.passedCount}/${result.caseCount} cases, floor ${result.minScore}${previousScore != null ? `, previous ${previousScore}` : ''})`)
  for (const m of misses) console.log(`  miss ${m.id}: ${JSON.stringify(m.got)}${m.error ? ` error=${m.error}` : ''}`)
  if (!result.passed) failed = true
  out[stage] = {
    model: result.model,
    effort: EVAL_DEFAULTS[stage].effort,
    datasetId: result.datasetId,
    datasetSha256: result.datasetSha256,
    caseCount: result.caseCount,
    passedCount: result.passedCount,
    score: result.score,
    minScore: result.minScore,
    passed: result.passed,
    ...(previousScore != null ? { previousScore } : {}),
    ...(acceptDrop ? { acceptedDropReason: acceptDrop } : {}),
    misses,
  }
}

const record = {
  schema: 1,
  recordedAt: new Date().toISOString(),
  recordedBy: 'pnpm prompts:eval',
  note: 'Golden-set scores for the built-in prompts on the default models (ADR 0089). CI checks that these inputs match the code; review the scores and misses in the diff.',
  inputs: { files, models },
  stages: out,
}
await Deno.writeTextFile(at(EVAL_RECORD_FILE), `${JSON.stringify(record, null, 2)}\n`)
console.log(`\nWrote ${EVAL_RECORD_FILE}${failed ? ' (a stage is below its floor: CI will refuse it)' : ''}.`)
if (failed) Deno.exit(1)
