/**
 * FILE: packages/server/supabase/functions/_shared/ai-task-policy.ts
 * PURPOSE: Which small AI tasks an app lets a local model try, and the rules
 *          that judge it (local models P0, 2026-12-06; ADR draft "Local and
 *          cloud models per task", decisions 4-6 and 10 by the lead under owner
 *          delegation).
 *
 *          `project_settings.ai_task_policies` maps a task (`function:stage`,
 *          the llm_invocations key) to a mode and a local model tag. Release 9
 *          knows two modes:
 *            cloud   today's behaviour (also what an absent task means);
 *            shadow  after the cloud call decides, the app's own worker runs
 *                    the same input on its local model; the answer is only
 *                    compared, never used.
 *          A live local mode comes later, for the quick check only, after a
 *          person approves it on n >= 35 replayed items (decision 10).
 *
 *          Only four tasks may ever run locally: the quick check, classify,
 *          cluster coherence and the digest. Never the PR review, a fix, the
 *          judge (it grades the incumbent) or a security source's report. The
 *          parser below refuses anything else, so no setting can widen it.
 *
 *          Pure: no database, no network. Tests: ai-task-policy.test.ts.
 */
import { z } from 'npm:zod@3'

/** The tasks a local model may run (lead decision 6). */
export const LOCAL_TASKS = [
  'fast-filter:stage1',
  'classify-report:stage2',
  'mistake-clusterer:cluster-coherence',
  'intelligence-report:digest',
] as const
export type LocalTask = (typeof LOCAL_TASKS)[number]

/** Never local, named so the console can say why (the parser already refuses them). */
export const NEVER_LOCAL_TASKS = ['agent-pr-review:pr_review', 'fix-worker:fix', 'judge-batch:judge'] as const

/** Release 9 modes. `local` (the answer decides) is P1 and quick check only. */
export const TASK_MODES = ['cloud', 'shadow'] as const
export type TaskMode = (typeof TASK_MODES)[number]

/** A local model server's tag: `qwen3:8b`, `qwen/qwen3.6-35b-a3b`, `hf.co/org/repo:Q4_K_M`. */
export const LOCAL_MODEL_TAG_RE = /^(?!.*\.\.)(?!.*:\/\/)[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/

const taskPolicySchema = z
  .object({
    mode: z.enum(TASK_MODES),
    model: z.string().trim().regex(LOCAL_MODEL_TAG_RE, 'model must be a local model tag such as qwen3:8b'),
  })
  .strict()

export type TaskPolicy = z.infer<typeof taskPolicySchema>
export type AiTaskPolicies = Partial<Record<LocalTask, TaskPolicy>>

type Parsed<T> = { ok: true; value: T } | { ok: false; message: string }

/**
 * The settings PATCH rule and the reader for `ai_task_policies`. Closed: an
 * unknown task, an unknown mode or an extra field is refused with a sentence
 * a person can act on. Null or an empty object means "every task on cloud".
 */
export function parseAiTaskPolicies(raw: unknown): Parsed<AiTaskPolicies> {
  if (raw == null) return { ok: true, value: {} }
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'ai_task_policies must be an object of task to policy.' }
  const out: AiTaskPolicies = {}
  for (const [task, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!(LOCAL_TASKS as readonly string[]).includes(task)) {
      const never = (NEVER_LOCAL_TASKS as readonly string[]).includes(task)
      return {
        ok: false,
        message: never
          ? `${task} never runs on a local model: it writes or grades code, or grades the other models.`
          : `Unknown task ${task.slice(0, 60)}. A local model may run: ${LOCAL_TASKS.join(', ')}.`,
      }
    }
    const p = taskPolicySchema.safeParse(value)
    if (!p.success) return { ok: false, message: `${task}: ${p.error.issues[0]?.message ?? 'invalid policy'}` }
    out[task as LocalTask] = p.data
  }
  return { ok: true, value: out }
}

/**
 * The policy a stored value gives one task, or null (cloud). A stored value
 * that no longer parses is read as cloud, never as a partial policy.
 */
export function shadowModelFor(raw: unknown, task: LocalTask): string | null {
  const parsed = parseAiTaskPolicies(raw)
  if (!parsed.ok) return null
  const p = parsed.value[task]
  return p && p.mode === 'shadow' ? p.model : null
}

/** Report sources whose reports never leave for a local model, whatever the policy. */
const SECURITY_SOURCES: ReadonlySet<string> = new Set(['security_check', 'security_advisory', 'security_scan', 'ai_scan'])

/**
 * May this report's input go to a local model at all? Never a security
 * source's report, and never one the cloud model rated critical or high: those
 * stay on the incumbent in every mode (research §3.4).
 */
export function mayRunLocally(report: { source?: string | null }, incumbent: { severity?: string | null } | null): boolean {
  if (report.source && SECURITY_SOURCES.has(report.source)) return false
  const sev = incumbent?.severity
  if (sev === 'critical' || sev === 'high') return false
  return true
}

/** The fields that decide each task's outcome: agreement means every one is equal. */
export const DECISION_FIELDS: Readonly<Record<LocalTask, readonly string[]>> = {
  'fast-filter:stage1': ['category', 'severity'],
  'classify-report:stage2': ['category', 'severity'],
  'mistake-clusterer:cluster-coherence': ['coherent'],
  'intelligence-report:digest': [],
}

/**
 * Does a local answer agree with the incumbent's on the task's decision
 * fields? Null when the task has no decision fields (free text) or either side
 * lacks one: "no answer" is never counted as agreement or disagreement.
 */
export function agreesWithIncumbent(task: LocalTask, local: unknown, incumbent: unknown): boolean | null {
  const fields = DECISION_FIELDS[task]
  if (!fields.length) return null
  if (!local || typeof local !== 'object' || !incumbent || typeof incumbent !== 'object') return null
  const a = local as Record<string, unknown>
  const b = incumbent as Record<string, unknown>
  for (const f of fields) {
    if (a[f] === undefined || a[f] === null || b[f] === undefined || b[f] === null) return null
    if (a[f] !== b[f]) return false
  }
  return true
}

/** The floors a local model must clear before a person is asked to switch (lead decision 5). */
export const LOCAL_FLOORS: Readonly<Record<LocalTask, { human: number; agreement: number } | null>> = {
  'fast-filter:stage1': { human: 0.85, agreement: 0.85 },
  'classify-report:stage2': { human: 0.85, agreement: 0.9 },
  'mistake-clusterer:cluster-coherence': { human: 0.8, agreement: 0.8 },
  'intelligence-report:digest': null,
}

/** Items a recommendation needs at least (research §3.2: p10 >= 0.80 needs 35 at 95%). */
export const MIN_EVIDENCE_N = 35

/**
 * The 10th percentile of Beta(1 + s, 3 + n - s): the house trust bound (ADR
 * 0124, release 8 autofix-brakes.ts). With integer parameters the Beta CDF is
 * a binomial tail, so the quantile is found by bisection. 10 of 10 gives 0.64,
 * 5 of 5 gives 0.46: slow to promote by design.
 */
export function betaLowerBound(successes: number, n: number): number {
  const s = Math.max(0, Math.floor(successes))
  const total = Math.max(s, Math.floor(n))
  const a = 1 + s
  const b = 3 + (total - s)
  const cdf = (x: number): number => {
    // I_x(a, b) = P(Binomial(a + b - 1, x) >= a), summed in log space.
    const N = a + b - 1
    let sum = 0
    for (let k = a; k <= N; k++) sum += Math.exp(logChoose(N, k) + k * Math.log(x) + (N - k) * Math.log1p(-x))
    return sum
  }
  let lo = 0
  let hi = 1
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2
    if (cdf(mid) < 0.1) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

function logChoose(n: number, k: number): number {
  let r = 0
  for (let i = 1; i <= k; i++) r += Math.log(n - k + i) - Math.log(i)
  return r
}
