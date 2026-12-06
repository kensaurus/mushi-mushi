// =============================================================================
// Telemetry helpers — write structured events to llm_invocations, cron_runs,
// and anti_gaming_events. All writes are best-effort and never throw, so
// instrumentation can never break the request path it's instrumenting.
// =============================================================================

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log as rootLog } from './logger.ts'
import { LOCAL_PROVIDER, normalizeTokenUsage, priceLlmCall, providerForModel, type LlmCost } from './llm-cost.ts'
import { operatorServedModel } from './openai-model-id.ts'
import { otlpSpan, setGenAiAttributes, type GenAiProvider } from './otlp-exporter.ts'

const log = rootLog.child('telemetry')

// -----------------------------------------------------------------------------
// Prompt-cache usage extraction (AI SDK v4, @ai-sdk/anthropic v1, @ai-sdk/openai v1)
//
// LLM-5 (audit 2026-04-23): the cache-hit query returned 0/17 last 24 h. Root
// cause: callers logged `usage.promptTokens/completionTokens` but never
// reached into `providerMetadata` for the cache counters. This helper
// centralises the extraction so every stage can log cache metrics with one line.
//
// Where each provider reports it:
//   - Anthropic: `providerMetadata.anthropic.cacheReadInputTokens` /
//     `cacheCreationInputTokens` (raw body: `usage.cache_read_input_tokens` /
//     `usage.cache_creation_input_tokens`).
//   - OpenAI and OpenRouter (through @ai-sdk/openai): `providerMetadata.openai.
//     cachedPromptTokens`, read from `usage.prompt_tokens_details.cached_tokens`
//     (Chat Completions) or `usage.input_tokens_details.cached_tokens`
//     (Responses). Those cached tokens are INSIDE the reported input count;
//     `normalizeTokenUsage` (llm-cost.ts) is the one place that accounts for it.
//
// AI SDK v4 exposes the metadata as `result.experimental_providerMetadata` on
// `generateObject` / `generateText` results, and `await stream.providerMetadata`
// on streamed results. v5 renamed it to `providerMetadata` (no prefix).
// -----------------------------------------------------------------------------

export interface AnthropicCacheUsage {
  cacheCreationInputTokens: number | null
  cacheReadInputTokens: number | null
}

function tokenCount(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null
}

function objectAt(obj: unknown, key: string): Record<string, unknown> | null {
  if (!obj || typeof obj !== 'object') return null
  const v = (obj as Record<string, unknown>)[key]
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : null
}

/**
 * Cache reads and writes from a call's provider metadata, or, failing that,
 * from a raw provider body / usage object (`raw`). Null when the call says
 * nothing about the cache.
 */
export function extractCacheUsage(meta: unknown, raw?: unknown): AnthropicCacheUsage {
  const anthropic = objectAt(meta, 'anthropic')
  if (anthropic) {
    return {
      cacheCreationInputTokens: tokenCount(anthropic.cacheCreationInputTokens),
      cacheReadInputTokens: tokenCount(anthropic.cacheReadInputTokens),
    }
  }
  const openai = objectAt(meta, 'openai')
  const cachedPrompt = tokenCount(openai?.cachedPromptTokens)
  if (cachedPrompt !== null) return { cacheCreationInputTokens: null, cacheReadInputTokens: cachedPrompt }
  const usage = objectAt(raw, 'usage') ?? (raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null)
  if (!usage) return { cacheCreationInputTokens: null, cacheReadInputTokens: null }
  const wireCached = tokenCount(objectAt(usage, 'prompt_tokens_details')?.cached_tokens)
    ?? tokenCount(objectAt(usage, 'input_tokens_details')?.cached_tokens)
  return {
    cacheCreationInputTokens: tokenCount(usage.cache_creation_input_tokens),
    cacheReadInputTokens: tokenCount(usage.cache_read_input_tokens) ?? wireCached,
  }
}

/** The name callers already use; reads every provider's cache fields, not only Anthropic's. */
export const extractAnthropicCacheUsage = extractCacheUsage


// -----------------------------------------------------------------------------
// LLM invocations
// -----------------------------------------------------------------------------

export interface LlmInvocationRecord {
  projectId?: string | null
  reportId?: string | null
  functionName: string
  stage?: string | null
  primaryModel: string
  usedModel: string
  fallbackUsed: boolean
  fallbackReason?: string | null
  status: 'success' | 'error' | 'timeout'
  errorMessage?: string | null
  latencyMs?: number | null
  inputTokens?: number | null
  outputTokens?: number | null
  promptVersion?: string | null
  /** C9: where the API key came from. Audited so customers can prove
   *  their BYOK key was actually used for billing/compliance reasons. */
  keySource?: 'byok' | 'env' | null
  /** Langfuse trace UUID, when observability is configured. Persisted so the
   *  admin UI can deep-link straight to the trace + cost + token breakdown
   *  without having to search Langfuse by metadata. */
  langfuseTraceId?: string | null
  /** LLM-3 (audit 2026-04-21): Anthropic prompt-caching tokens. `cache_creation`
   *  is billed at 1.25x regular input; `cache_read` is billed at 0.1x. Stage 2
   *  caches the ~1.2k-token system prompt, so on the 2nd+ call per day we
   *  should see cache_read_input_tokens >> input_tokens with dramatically
   *  lower cost. Tracking both lets the Billing rollup prove the cache is
   *  actually saving money (audit measured per-report cost at ~10x whitepaper
   *  claim; this plus the judge-model fix closes the gap). */
  cacheCreationInputTokens?: number | null
  cacheReadInputTokens?: number | null
  /**
   * Billable units for a model that is NOT priced per token — audio seconds
   * for speech-to-text, characters for text-to-speech. `kensaurus_model_prices`
   * stores these as `unit_kind='seconds'|'chars'` with a `per_unit_micro`
   * rate, and `computeProviderCostMicro` multiplies that rate by
   * `usage.units`.
   *
   * 2026-09-20 (Sentry MUSHI-MUSHI-SERVER-1Z): this field did not exist, so
   * the hosted-billing bridge below built `usage` from token counts ONLY.
   * A seconds-priced STT call therefore metered as `0 units * 75 micro` = 0
   * and was debited nothing — silently, once the missing price row was added.
   * Any caller of a non-token model MUST set this or the call cannot be
   * billed (and will be dead-lettered as unpriceable).
   */
  billableUnits?: number | null
  /**
   * Optional W3C traceparent from the caller's inbound span. When set,
   * `logLlmInvocation` automatically emits a child OTLP/GenAI span using
   * the OpenTelemetry GenAI semantic conventions so every LLM call is
   * visible in the user's APM without requiring callers to manually
   * import `otlpSpan` + `setGenAiAttributes` individually.
   */
  otlpTraceparent?: string | null
  /**
   * Write the cost row but never debit the hosted wallet for it. Set for
   * embeddings: they were never billed to the wallet, and the wallet price
   * table is not known to carry an embedding row (an unpriceable hosted call
   * is dead-lettered and paged). Turning embedding billing on is an owner
   * decision, not a side effect of recording the spend.
   */
  skipHostedBilling?: boolean
  /**
   * The cost the provider itself reported for this call (OpenRouter's
   * usage.cost). When set it is stored as the row's cost with price_source
   * 'vendor_actual': an actual charge beats the catalog estimate.
   */
  vendorCostUsd?: number | null
  /**
   * Who served the call, when the caller knows better than the model id:
   * `local` for a model on the caller's own hardware (a worker's model server).
   * Self-host calls the operator renamed are worked out here (`resolveServedRecord`).
   */
  provider?: string | null
  /** Where the call ran. Null on rows from callers that predate it (cloud). */
  execution?: 'cloud' | 'worker' | 'selfhost' | null
  /** `shadow`: a comparison run whose output decided nothing. */
  runMode?: 'primary' | 'shadow' | 'fallback' | null
  /** The work_hosts row of the worker that ran it. */
  hostId?: string | null
  /** The local model server's digest of the weights that answered (Ollama `digest`). */
  modelDigest?: string | null
}

/**
 * The record as it really ran. A self-hosted server's operator can rename an
 * OpenAI-pool id (`gpt-6-luna` → `qwen3:8b`, openai-model-id.ts); callers
 * still record the id they asked for. That row named a model that never ran
 * and, where a price book exists, was priced at its rate. Here the row gets
 * the renamed id; it is `local` ($0) when the operator's own private server
 * served it (MUSHI_ALLOW_PRIVATE_LLM_BASE_URL), and the caller's own key was
 * not a BYOK key that points elsewhere. Pure apart from the operator's
 * environment; exported for tests.
 */
export function resolveServedRecord(rec: LlmInvocationRecord): LlmInvocationRecord {
  if (rec.provider) return rec
  const served = operatorServedModel(rec.usedModel)
  if (!served) return rec
  const local = rec.keySource !== 'byok' && providerForModel(served) === LOCAL_PROVIDER
  return {
    ...rec,
    usedModel: served,
    ...(local ? { provider: LOCAL_PROVIDER, execution: rec.execution ?? 'selfhost' } : {}),
  }
}

/**
 * Resolves `{ error }` (null on success) and never rejects. Most callers
 * ignore the result; a caller whose run must fail when its spend cannot be
 * recorded (mistake-summarizer) awaits it.
 */
export function logLlmInvocation(
  db: SupabaseClient,
  asked: LlmInvocationRecord,
): Promise<{ error: string | null }> {
  const rec = resolveServedRecord(asked)
  // LLM-4 (audit 2026-04-21): Langfuse trace coverage measured 65% —
  // digest / modernizer / auto-tune stages weren't passing langfuseTraceId
  // through. Emit a single warn when Langfuse is configured in this isolate
  // but the caller didn't supply a trace id. Throttled visibility via the
  // log-child; we can't hard-fail without losing the cost data for ops
  // stages that legitimately pre-date Langfuse.
  // A worker's shadow run has no Langfuse trace by design (the local answer is compared, not traced).
  if (!rec.langfuseTraceId && rec.runMode !== 'shadow' && Deno.env.get('LANGFUSE_PUBLIC_KEY')) {
    log.warn('LLM invocation missing langfuse_trace_id — trace linkage degrades to 0 for this call', {
      functionName: rec.functionName,
      stage: rec.stage ?? null,
    })
  }
  // Price at write time from the shared KENSAURUS price book (llm-cost.ts),
  // so Health, Billing COGS and the Costs page read one column. The row
  // stores which price was used (price_source / price_version / price_tier),
  // or cost_usd NULL with unpriced_reason when the book has no price.
  // priceLlmCall never rejects.
  const vendor = rec.vendorCostUsd
  const priced: Promise<LlmCost> = typeof vendor === 'number' && Number.isFinite(vendor) && vendor >= 0
    ? Promise.resolve({
        costUsd: vendor,
        source: 'vendor_actual',
        version: null,
        tier: null,
        unpricedReason: null,
        provider: 'vendor',
        model: rec.usedModel,
      })
    : priceLlmCall({
        model: rec.usedModel,
        ...(rec.provider ? { provider: rec.provider } : {}),
        inputTokens: rec.inputTokens,
        outputTokens: rec.outputTokens,
        cacheReadTokens: rec.cacheReadInputTokens,
        cacheWriteTokens: rec.cacheCreationInputTokens,
        units: rec.billableUnits,
      })
  const done = priced.then((cost) => recordInvocation(db, rec, cost))
  // Most callers fire and forget (`void logLlmInvocation(...)`). The price
  // lookup now sits before the insert, so keep the isolate alive until the
  // row (and the hosted debit it schedules) is written.
  const edge = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime
  if (edge && typeof edge.waitUntil === 'function') edge.waitUntil(done)
  return done
}

/**
 * The usage the hosted wallet is debited for. The wallet adds input and
 * cached input together, so input must be the uncached part only: an OpenAI
 * or OpenRouter input count already holds its cache hits (normalizeTokenUsage).
 * Anthropic cache writes are billed at 1.25x, but the wallet price table has
 * no cache-write rate, so they are folded into input at 1.0x: a small,
 * deliberate undercharge rather than an unpriced call. Pure; exported for tests.
 */
export function hostedWalletUsage(rec: LlmInvocationRecord): {
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  units: number | undefined
} {
  const t = normalizeTokenUsage(providerForModel(rec.usedModel), {
    inputTokens: rec.inputTokens,
    cacheReadTokens: rec.cacheReadInputTokens,
    cacheWriteTokens: rec.cacheCreationInputTokens,
  })
  return {
    inputTokens: t.uncachedInput + t.cacheWrite,
    outputTokens: rec.outputTokens ?? 0,
    cachedInputTokens: t.cacheRead,
    // Non-token models (STT seconds, TTS chars) price off `units`. Left
    // undefined for token models so the cost falls out of the token branch.
    units: rec.billableUnits ?? undefined,
  }
}

function recordInvocation(
  db: SupabaseClient,
  rec: LlmInvocationRecord,
  cost: LlmCost,
): Promise<{ error: string | null }> {
  // Never rejects: a synchronous throw (a broken client) resolves an error.
  try {
    return writeInvocation(db, rec, cost)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    log.warn('llm_invocations insert threw', { error: message })
    return Promise.resolve({ error: message })
  }
}

function writeInvocation(
  db: SupabaseClient,
  rec: LlmInvocationRecord,
  cost: LlmCost,
): Promise<{ error: string | null }> {
  const costUsd = cost.costUsd

  // Hosted-LLM billing: a call that ran on a platform key (`key_source='env'`)
  // spent kensaurus's provider budget, so the project owner's KENSAURUS wallet
  // is debited for it. BYOK calls are never charged — the customer already
  // paid their own provider. This is the one place in the codebase that sees
  // project, model, key source, and token counts together, which is why the
  // debit lives here rather than at each route. Scheduled on `waitUntil`
  // because most callers invoke this as `void logLlmInvocation(...)`.
  // Disabled entirely unless MUSHI_HOSTED_LLM_BILLING is set — see
  // `_shared/hosted-llm-billing.README.md`.
  // A local call (the caller's own hardware) never paid a provider, so never debits.
  if (rec.status === 'success' && rec.keySource === 'env' && rec.projectId && !rec.skipHostedBilling && cost.source !== LOCAL_PROVIDER) {
    // Imported lazily: the billing chain reaches Deno-only globals, and
    // Node-side vitest suites import this module transitively (via
    // status-reconciler). A static import breaks their collection with
    // `Deno is not defined`. Deferring also keeps the wallet code out of
    // cold starts that never bill.
    // Captured before the closure: the `if` above narrows rec.projectId, but
    // that narrowing does not survive into a deferred callback.
    const billedProjectId = rec.projectId;
    void import('./hosted-llm-billing.ts').then(
      ({ providerFromModel, scheduleHostedLlmCharge }) =>
        scheduleHostedLlmCharge({
          db,
          projectId: billedProjectId,
      feature: rec.stage ? `${rec.functionName}.${rec.stage}` : rec.functionName,
      provider: providerFromModel(rec.usedModel),
      model: rec.usedModel,
      usage: hostedWalletUsage(rec),
      traceId: rec.langfuseTraceId,
      metadata: {
        function_name: rec.functionName,
        stage: rec.stage ?? null,
        report_id: rec.reportId ?? null,
        fallback_used: rec.fallbackUsed,
        cost_usd_estimate: costUsd,
          },
        }),
    );
  }

  // P2: Emit OTLP/GenAI span on every LLM invocation so users see model usage
  // in their APM without per-call boilerplate. Uses the caller's traceparent
  // when available (creates a child span); falls back to a new root span.
  // Fire-and-forget — OTLP is best-effort and must never block the DB write.
  if (Deno.env.get('OTEL_EXPORTER_OTLP_ENDPOINT')) {
    const provider: GenAiProvider = rec.usedModel.toLowerCase().startsWith('claude-')
      ? 'anthropic'
      : rec.usedModel.toLowerCase().startsWith('gpt-')
      ? 'openai'
      : 'unknown'
    const span = otlpSpan(
      `gen_ai.${rec.stage ?? rec.functionName ?? 'llm'}.invoke`,
      rec.otlpTraceparent ?? null,
      {
        'gen_ai.system': provider,
        'mushi.function': rec.functionName,
        ...(rec.stage ? { 'mushi.stage': rec.stage } : {}),
        ...(rec.projectId ? { 'mushi.project_id': rec.projectId } : {}),
        ...(rec.reportId ? { 'mushi.report_id': rec.reportId } : {}),
      },
    )
    setGenAiAttributes(span, {
      operationName: 'chat',
      provider,
      requestModel: rec.primaryModel,
      responseModel: rec.usedModel !== rec.primaryModel ? rec.usedModel : undefined,
      inputTokens: rec.inputTokens,
      outputTokens: rec.outputTokens,
      cacheReadInputTokens: rec.cacheReadInputTokens,
      cacheCreationInputTokens: rec.cacheCreationInputTokens,
      costUsd: costUsd ?? undefined,
    })
    span.setStatus(rec.status === 'success' ? 'ok' : 'error', rec.errorMessage ?? undefined)
    span.end().catch(() => {}) // non-fatal
  }

  return Promise.resolve(db.from('llm_invocations').insert({
    project_id: rec.projectId ?? null,
    report_id: rec.reportId ?? null,
    function_name: rec.functionName,
    stage: rec.stage ?? null,
    primary_model: rec.primaryModel,
    used_model: rec.usedModel,
    fallback_used: rec.fallbackUsed,
    fallback_reason: rec.fallbackReason ?? null,
    status: rec.status,
    error_message: rec.errorMessage ?? null,
    latency_ms: rec.latencyMs ?? null,
    input_tokens: rec.inputTokens ?? null,
    output_tokens: rec.outputTokens ?? null,
    cost_usd: costUsd,
    price_source: cost.source,
    price_version: cost.version,
    price_tier: cost.tier,
    unpriced_reason: cost.unpricedReason,
    prompt_version: rec.promptVersion ?? null,
    key_source: rec.keySource ?? null,
    langfuse_trace_id: rec.langfuseTraceId ?? null,
    cache_creation_input_tokens: rec.cacheCreationInputTokens ?? null,
    cache_read_input_tokens: rec.cacheReadInputTokens ?? null,
    // Written only when set, so rows from a function deployed before the
    // migration (20261206800000) are never rejected for an unknown column.
    ...(rec.provider ? { provider: rec.provider } : {}),
    ...(rec.execution ? { execution: rec.execution } : {}),
    ...(rec.runMode ? { run_mode: rec.runMode } : {}),
    ...(rec.hostId ? { host_id: rec.hostId } : {}),
    ...(rec.modelDigest ? { model_digest: rec.modelDigest.slice(0, 100) } : {}),
  }).then(
    ({ error }) => {
      if (error) {
        log.warn('llm_invocations insert failed', { error: error.message })
        return { error: error.message }
      }
      return { error: null }
    },
    // Network / JSON-parse / abort failures rejecting the insert PromiseLike
    // itself (distinct from a PostgREST `{ error }` payload). Callers commonly
    // invoke this as `void logLlmInvocation(...)` on the hot request path, so
    // an unhandled rejection here would crash the isolate on Deploy. Swallow
    // + log so telemetry is strictly best-effort.
    // NOTE: use two-arg .then() instead of .catch() because the Supabase query
    // builder returns PromiseLike which lacks .catch() in Deno's strict types.
    (err: unknown) => {
      const message = err instanceof Error ? err.message : String(err)
      log.warn('llm_invocations insert threw', { error: message })
      return { error: message }
    },
  ))
}

// -----------------------------------------------------------------------------
// Cron runs — wrap a job body so that telemetry is always written, even on throw
// -----------------------------------------------------------------------------

export interface CronRunHandle {
  finish: (result: { rowsAffected?: number; metadata?: Record<string, unknown> }) => Promise<void>
  fail: (error: unknown) => Promise<void>
}

export async function startCronRun(
  db: SupabaseClient,
  jobName: string,
  trigger: 'cron' | 'manual' | 'http' = 'http',
): Promise<CronRunHandle> {
  const startedAt = new Date()
  const { data, error } = await db
    .from('cron_runs')
    .insert({ job_name: jobName, trigger, status: 'running', started_at: startedAt.toISOString() })
    .select('id')
    .single()

  if (error) {
    log.warn('cron_runs insert failed', { jobName, error: error.message })
  }

  const runId = data?.id as string | undefined

  return {
    async finish({ rowsAffected, metadata }) {
      if (!runId) return
      const finishedAt = new Date()
      await db.from('cron_runs').update({
        finished_at: finishedAt.toISOString(),
        duration_ms: finishedAt.getTime() - startedAt.getTime(),
        status: 'success',
        rows_affected: rowsAffected ?? null,
        metadata: metadata ?? {},
      }).eq('id', runId)
    },
    async fail(err) {
      if (!runId) return
      const finishedAt = new Date()
      await db.from('cron_runs').update({
        finished_at: finishedAt.toISOString(),
        duration_ms: finishedAt.getTime() - startedAt.getTime(),
        status: 'error',
        error_message: err instanceof Error ? err.message : String(err),
      }).eq('id', runId)
    },
  }
}

// -----------------------------------------------------------------------------
// Anti-gaming audit events — written every time a flag/unflag decision is made
// -----------------------------------------------------------------------------

export interface AntiGamingEventRecord {
  projectId: string
  reporterTokenHash: string
  deviceFingerprint?: string | null
  ipAddress?: string | null
  userAgent?: string | null
  eventType: 'multi_account' | 'velocity_anomaly' | 'manual_flag' | 'unflag'
  reason?: string | null
  metadata?: Record<string, unknown>
  /** Mushi Bounties: optional FK columns added in 20260523030000 migration. */
  testerId?: string
  appId?: string
}

export function logAntiGamingEvent(
  db: SupabaseClient,
  rec: AntiGamingEventRecord,
): Promise<void> {
  return Promise.resolve(
    db.from('anti_gaming_events').insert({
      project_id: rec.projectId,
      reporter_token_hash: rec.reporterTokenHash,
      device_fingerprint: rec.deviceFingerprint ?? null,
      ip_address: rec.ipAddress ?? null,
      user_agent: rec.userAgent ?? null,
      event_type: rec.eventType,
      reason: rec.reason ?? null,
      metadata: rec.metadata ?? {},
      ...(rec.testerId ? { tester_id: rec.testerId } : {}),
      ...(rec.appId ? { app_id: rec.appId } : {}),
    }),
  ).then(({ error }) => {
    if (error) log.warn('anti_gaming_events insert failed', { error: error.message })
  }).catch((err: unknown) => {
    log.warn('anti_gaming_events insert rejected', { error: String(err) })
  })
}
