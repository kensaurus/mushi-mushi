#!/usr/bin/env node
/**
 * FILE: scripts/check-prompt-evals.mjs
 * PURPOSE: CI gate for prompt and model defaults (ADR 0089). Needs no
 *          secrets and calls no model. It refuses a change to a stage's
 *          default prompt, output schema, eval harness, golden set, or
 *          default/fallback model unless the committed eval record
 *          (prompt-golden/eval-record.json) was regenerated for exactly
 *          those inputs and passes.
 *
 * What it checks:
 *   1. Each golden set is well formed, synthetic, and holds no personal or
 *      secret-looking data.
 *   2. The record's input hashes match the guarded files and golden sets as
 *      they are now, and its model ids match models.ts (aliases resolved).
 *   3. Each stage's recorded run passed: score at or above the set's floor,
 *      on the current default model, and no drop beyond SCORE_TOLERANCE
 *      from the previous record without a written reason.
 *
 * The record is produced by `pnpm prompts:eval` (scripts/prompts-eval.ts,
 * Deno, a developer's ANTHROPIC_API_KEY). CI cannot call a model, so it
 * checks that the record describes this exact code; review of the record's
 * diff (scores, per-case misses) is the human half of the gate.
 *
 * USAGE: node scripts/check-prompt-evals.mjs [--root <dir>]
 */
import { readFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import process from 'node:process'
import {
  EVAL_RECORD_FILE,
  GOLDEN_SET_FILES,
  GUARDED_PROMPT_FILES,
  MODELS_FILE,
  SCORE_TOLERANCE,
  STAGE_MODEL_CONSTANT,
  goldenSetProblems,
  normaliseText,
  resolveModelConstants,
} from './prompt-eval-inputs.mjs'

const rootArg = process.argv.indexOf('--root')
const ROOT = resolve(rootArg > -1 ? process.argv[rootArg + 1] : join(import.meta.dirname, '..'))

const sha256 = (s) => createHash('sha256').update(s).digest('hex')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')

const FIX = 'Run `pnpm prompts:eval` with ANTHROPIC_API_KEY set, review the scores and misses it prints, and commit the updated eval-record.json.'

const problems = []

// 1. Golden sets.
const sets = {}
for (const [stage, rel] of Object.entries(GOLDEN_SET_FILES)) {
  if (!existsSync(join(ROOT, rel))) {
    problems.push(`${rel} is missing.`)
    continue
  }
  let parsed
  try {
    parsed = JSON.parse(read(rel))
  } catch (e) {
    problems.push(`${rel} is not valid JSON: ${e.message}`)
    continue
  }
  sets[stage] = parsed
  for (const p of goldenSetProblems(stage, parsed)) problems.push(`${rel}: ${p}`)
}

// 2. Record matches the code.
let record = null
if (!existsSync(join(ROOT, EVAL_RECORD_FILE))) {
  problems.push(`${EVAL_RECORD_FILE} is missing. ${FIX}`)
} else {
  try {
    record = JSON.parse(read(EVAL_RECORD_FILE))
  } catch (e) {
    problems.push(`${EVAL_RECORD_FILE} is not valid JSON: ${e.message}`)
  }
}

if (record) {
  const changed = []
  for (const rel of GUARDED_PROMPT_FILES) {
    const now = existsSync(join(ROOT, rel)) ? sha256(normaliseText(read(rel))) : 'missing'
    if (record.inputs?.files?.[rel] !== now) changed.push(rel)
  }
  for (const rel of Object.keys(record.inputs?.files ?? {})) {
    if (!GUARDED_PROMPT_FILES.includes(rel)) changed.push(`${rel} (no longer guarded)`)
  }
  let models = {}
  try {
    models = resolveModelConstants(read(MODELS_FILE))
  } catch (e) {
    problems.push(`${MODELS_FILE}: ${e.message}`)
  }
  for (const [name, id] of Object.entries(models)) {
    if (record.inputs?.models?.[name] !== id) changed.push(`${name} is ${id} (record: ${record.inputs?.models?.[name] ?? 'none'})`)
  }
  for (const [stage, set] of Object.entries(sets)) {
    const now = sha256(JSON.stringify(set))
    if (record.stages?.[stage]?.datasetSha256 !== now) changed.push(`${GOLDEN_SET_FILES[stage]} (golden set)`)
  }
  if (changed.length) {
    problems.push(`The prompt eval record is out of date. Changed since it was recorded:\n  - ${changed.join('\n  - ')}\n${FIX}`)
  }

  // 3. Each stage passed on today's default model.
  for (const stage of Object.keys(GOLDEN_SET_FILES)) {
    const r = record.stages?.[stage]
    const set = sets[stage]
    if (!r) {
      problems.push(`The eval record has no ${stage} run. ${FIX}`)
      continue
    }
    const wantModel = models[STAGE_MODEL_CONSTANT[stage]]
    if (wantModel && r.model !== wantModel) problems.push(`${stage}: recorded on ${r.model}, but the default model is ${wantModel}. ${FIX}`)
    if (set && !(typeof r.score === 'number' && r.score >= set.minScore)) {
      problems.push(`${stage}: golden-set score ${r.score} is below the floor ${set.minScore}. Fix the prompt or model before merging.`)
    }
    if (set && r.caseCount !== set.cases.length) problems.push(`${stage}: record covers ${r.caseCount} cases, the set has ${set.cases.length}. ${FIX}`)
    if (typeof r.previousScore === 'number' && r.score < r.previousScore - SCORE_TOLERANCE) {
      const reason = typeof r.acceptedDropReason === 'string' ? r.acceptedDropReason.trim() : ''
      if (reason.length < 10) {
        problems.push(`${stage}: score fell from ${r.previousScore} to ${r.score}. Fix the regression, or record why it is acceptable with \`pnpm prompts:eval --accept-drop "<reason>"\`.`)
      }
    }
  }
}

if (problems.length) {
  console.error('check-prompt-evals: FAILED')
  for (const p of problems) console.error(`- ${p}`)
  process.exit(1)
}
console.log(`check-prompt-evals: ok (${Object.keys(sets).length} golden sets, record ${record?.recordedAt ?? '?'})`)
