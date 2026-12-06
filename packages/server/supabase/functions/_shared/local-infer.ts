/**
 * FILE: packages/server/supabase/functions/_shared/local-infer.ts
 * PURPOSE: Shadow runs of small AI tasks on the app's own worker (local models
 *          P0, release 9; release flag local_model_shadow).
 *
 *          1. enqueueShadowRun: after the cloud model decided a quick check (or
 *             classify), queue the same prompt for a local model when the app's
 *             policy says shadow (ai-task-policy.ts). Never a security source's
 *             report, never a critical or high one, never more than
 *             MAX_QUEUED_PER_PROJECT waiting.
 *          2. claimInferJob: a worker whose daemon takes `local_infer` and has a
 *             lane for that app gets one job inside its normal claim (no new
 *             polling). Mushi never calls the worker: control stays pull-only
 *             (ADR 0048), and the model server's address lives only in the
 *             worker's own config.
 *          3. recordInferResult: the worker posts the local answer. It is
 *             untrusted input: checked against the task's schema here again,
 *             compared on the task's decision fields only, stored in
 *             ai_shadow_results, and recorded as a $0 local call. It decides
 *             nothing.
 *
 *          Every function here returns instead of throwing: a shadow run must
 *          never fail the report it shadows.
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { z } from 'npm:zod@3'
import { agreesWithIncumbent, LOCAL_MODEL_TAG_RE, LOCAL_TASKS, mayRunLocally, shadowModelFor, type LocalTask } from './ai-task-policy.ts'
import { releaseFlagOn } from './rollout.ts'
import { stage1Schema } from './stage1-prompt.ts'
import { stage2Schema } from './classify-stage2-schema.ts'

export const LOCAL_INFER_FLAG = 'local_model_shadow'
/** The `takes` a daemon reports when its worker.json names a local model server. */
export const LOCAL_INFER_TAKE = 'local_infer'
/**
 * Shadow jobs waiting per app; past it new ones are skipped, never queued without bound.
 * @internal Exported for tests.
 */
export const MAX_QUEUED_PER_PROJECT = 50
/** A job no worker answered within a day is dropped (and swept nightly). */
const JOB_TTL_MS = 24 * 3600_000
/** A claimed job with no answer after this goes back to the queue. */
const CLAIM_LEASE_MS = 10 * 60_000
/** Output tokens a local answer may use; the schemas are short. */
const INFER_MAX_TOKENS = 1200

type Db = Pick<SupabaseClient, 'from'>

/** The task's output schema: the same one the cloud call was held to. Free-text tasks have none. */
const OUTPUT_SCHEMAS: Partial<Record<LocalTask, z.ZodTypeAny>> = {
  'fast-filter:stage1': stage1Schema,
  'classify-report:stage2': stage2Schema,
}

const FUNCTION_STAGE = (task: LocalTask): { functionName: string; stage: string } => {
  const [functionName, stage] = task.split(':') as [string, string]
  return { functionName, stage }
}

interface ShadowRunInput {
  projectId: string
  reportId: string | null
  task: LocalTask
  report: { source?: string | null }
  incumbentOutput: Record<string, unknown> | null
  incumbentModel: string | null
  promptVersion: string | null
  systemPrompt: string
  userPrompt: string
  /** JSON Schema of the task's output (zodSchema(schema).jsonSchema). */
  outputSchema: Record<string, unknown>
}

type EnqueueOutcome = 'queued' | 'flag_off' | 'no_policy' | 'not_allowed' | 'too_long' | 'queue_full' | 'error'

/** Queue one shadow run, or say why not. Never throws. */
export async function enqueueShadowRun(db: SupabaseClient, input: ShadowRunInput, deps: { flagOn?: typeof releaseFlagOn } = {}): Promise<EnqueueOutcome> {
  try {
    if (!mayRunLocally(input.report, input.incumbentOutput as { severity?: string | null } | null)) return 'not_allowed'
    // A cut prompt would compare a different question: skip it instead.
    if (input.systemPrompt.length > 20_000 || input.userPrompt.length > 40_000) return 'too_long'
    const on = await (deps.flagOn ?? releaseFlagOn)(db, input.projectId, LOCAL_INFER_FLAG).catch(() => false)
    if (!on) return 'flag_off'
    const { data: settings, error: setErr } = await db.from('project_settings').select('ai_task_policies').eq('project_id', input.projectId).maybeSingle()
    if (setErr) return 'error'
    const model = shadowModelFor((settings as { ai_task_policies?: unknown } | null)?.ai_task_policies, input.task)
    if (!model) return 'no_policy'
    const { count, error: countErr } = await db.from('ai_infer_jobs').select('id', { count: 'exact', head: true }).eq('project_id', input.projectId)
    if (countErr) return 'error'
    if ((count ?? 0) >= MAX_QUEUED_PER_PROJECT) return 'queue_full'
    const { error } = await db.from('ai_infer_jobs').insert({
      project_id: input.projectId,
      report_id: input.reportId,
      task: input.task,
      model,
      prompt_version: input.promptVersion,
      system_prompt: input.systemPrompt,
      user_prompt: input.userPrompt,
      output_schema: input.outputSchema,
      incumbent_output: input.incumbentOutput,
      incumbent_model: input.incumbentModel,
    })
    return error ? 'error' : 'queued'
  } catch {
    return 'error'
  }
}

/** What a claim answer carries for a shadow run (the worker parses it closed). */
interface InferClaim {
  id: string
  kind: 'infer'
  laneId: string
  projectId: string
  infer: {
    task: LocalTask
    model: string
    system: string
    user: string
    schema: Record<string, unknown>
    maxTokens: number
  }
}

/**
 * One waiting shadow run of the lane's own app for this host, or null. Expired
 * jobs of the app are dropped first; a job claimed long ago with no answer is
 * handed out again. The update is conditional, so two hosts never both win it.
 */
export async function claimInferJob(db: Db, lane: { id: string; project_id: string }, hostId: string, now: Date): Promise<InferClaim | null> {
  try {
    await db.from('ai_infer_jobs').delete().eq('project_id', lane.project_id).lt('created_at', new Date(now.getTime() - JOB_TTL_MS).toISOString())
    const staleClaim = new Date(now.getTime() - CLAIM_LEASE_MS).toISOString()
    const { data, error } = await db
      .from('ai_infer_jobs')
      .select('id, task, model, status, claimed_at, system_prompt, user_prompt, output_schema')
      .eq('project_id', lane.project_id)
      .or(`status.eq.queued,claimed_at.lt."${staleClaim}"`)
      .order('created_at', { ascending: true })
      .limit(1)
    if (error || !data?.length) return null
    const job = data[0] as { id: string; task: string; model: string; status: string; claimed_at: string | null; system_prompt: string; user_prompt: string; output_schema: Record<string, unknown> }
    if (!(LOCAL_TASKS as readonly string[]).includes(job.task) || !LOCAL_MODEL_TAG_RE.test(job.model)) return null
    let take = db.from('ai_infer_jobs').update({ status: 'claimed', claimed_by: hostId, claimed_at: now.toISOString() }).eq('id', job.id)
    take = job.status === 'queued' ? take.eq('status', 'queued') : take.eq('claimed_at', job.claimed_at as string)
    const { data: won, error: wonErr } = await take.select('id')
    if (wonErr || !won?.length) return null
    return {
      id: job.id,
      kind: 'infer',
      laneId: lane.id,
      projectId: lane.project_id,
      infer: { task: job.task as LocalTask, model: job.model, system: job.system_prompt, user: job.user_prompt, schema: job.output_schema, maxTokens: INFER_MAX_TOKENS },
    }
  } catch {
    return null
  }
}

/** What a worker posts back. Closed: anything else is refused. */
const inferResultSchema = z
  .object({
    model: z.string().regex(LOCAL_MODEL_TAG_RE),
    output: z.record(z.unknown()).nullable(),
    error: z.string().max(300).nullable().optional(),
    latencyMs: z.number().int().min(0).max(3_600_000),
    inputTokens: z.number().int().min(0).max(10_000_000).nullable().optional(),
    outputTokens: z.number().int().min(0).max(10_000_000).nullable().optional(),
    digest: z.string().regex(/^[A-Za-z0-9:._-]{1,100}$/).nullable().optional(),
  })
  .strict()

type InferResultOutcome =
  | { ok: true; agrees: boolean | null; valid: boolean }
  | { ok: false; status: 400 | 404 | 409 | 500; code: string; message: string }

/**
 * Store a worker's local answer for a job it holds. The job is deleted once
 * the answer is stored, so a second post is a 404.
 */
export async function recordInferResult(db: SupabaseClient, input: { jobId: string; hostId: string; body: unknown }): Promise<InferResultOutcome> {
  const parsed = inferResultSchema.safeParse(input.body)
  if (!parsed.success) return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Bad result.' }
  const r = parsed.data
  const { data: jobRow, error } = await db
    .from('ai_infer_jobs')
    .select('id, project_id, report_id, task, model, claimed_by, prompt_version, incumbent_output, incumbent_model')
    .eq('id', input.jobId)
    .maybeSingle()
  if (error) return { ok: false, status: 500, code: 'DB_ERROR', message: 'Could not read the job.' }
  const job = jobRow as {
    id: string; project_id: string; report_id: string | null; task: LocalTask; model: string; claimed_by: string | null
    prompt_version: string | null; incumbent_output: Record<string, unknown> | null; incumbent_model: string | null
  } | null
  if (!job) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such job; it was answered or expired.' }
  if (job.claimed_by !== input.hostId) return { ok: false, status: 409, code: 'NOT_YOURS', message: 'Another worker holds this job.' }
  // The job named the model; an answer from another one is not this comparison.
  if (r.model !== job.model) return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `The job asked for ${job.model}.` }

  const schema = OUTPUT_SCHEMAS[job.task]
  const checked = r.output === null ? null : schema ? schema.safeParse(r.output) : { success: true as const, data: r.output }
  const valid = !!checked && checked.success
  const output = valid ? (checked as { data: Record<string, unknown> }).data : null
  const agrees = valid ? agreesWithIncumbent(job.task, output, job.incumbent_output) : null
  const err = r.error ?? (r.output !== null && !valid ? 'the answer did not match the task schema' : null)

  const { error: insErr } = await db.from('ai_shadow_results').insert({
    project_id: job.project_id,
    report_id: job.report_id,
    task: job.task,
    model: job.model,
    model_digest: r.digest ?? null,
    host_id: input.hostId,
    incumbent_model: job.incumbent_model,
    output,
    valid,
    agrees,
    reference_kind: 'incumbent',
    latency_ms: r.latencyMs,
    input_tokens: r.inputTokens ?? null,
    output_tokens: r.outputTokens ?? null,
    error: err ? err.slice(0, 300) : null,
  })
  if (insErr) return { ok: false, status: 500, code: 'DB_ERROR', message: 'Could not store the answer.' }
  await db.from('ai_infer_jobs').delete().eq('id', job.id)

  // The $0 local call, written here (api-more) rather than through telemetry.ts,
  // so the api function carries none of this code. It is never priced, billed
  // or estimated: the row says what it cost.
  const { functionName, stage } = FUNCTION_STAGE(job.task)
  await db.from('llm_invocations').insert({
    project_id: job.project_id,
    report_id: job.report_id,
    function_name: functionName,
    stage,
    primary_model: job.model,
    used_model: job.model,
    fallback_used: false,
    status: valid ? 'success' : 'error',
    error_message: err,
    latency_ms: r.latencyMs,
    input_tokens: r.inputTokens ?? null,
    output_tokens: r.outputTokens ?? null,
    prompt_version: job.prompt_version,
    cost_usd: 0,
    price_source: 'local',
    provider: 'local',
    execution: 'worker',
    run_mode: 'shadow',
    host_id: input.hostId,
    model_digest: r.digest ?? null,
  })
  return { ok: true, agrees, valid }
}
