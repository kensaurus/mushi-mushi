import { generateObject, zodSchema } from 'npm:ai@4'
import { createAnthropic } from 'npm:@ai-sdk/anthropic@1'
import { openAiProvider } from '../_shared/openai-compat.ts'
import { getServiceClient } from '../_shared/db.ts'
import { reportForModel } from '../_shared/report-for-model.ts'
import { sendSlackNotification, sendReportNotification } from '../_shared/slack.ts'
import { teamCardHeldForSource } from '../_shared/team-card-gate.ts'
import { reporterIsProjectOwner } from '../_shared/reporter-owner.ts'
import { sendDiscordNotification } from '../_shared/discord.ts'
import { detachTriage, isTriageConfigured, notifyTriageDeduped } from '../_shared/discord-triage.ts'
import { sendTeamsNotification } from '../_shared/teams.ts'
import { generateAndStoreEmbedding, suggestGrouping } from '../_shared/embeddings.ts'
import { mergeDuplicate } from '../_shared/duplicate-merge.ts'
import { createTrace } from '../_shared/observability.ts'
import { awardPoints } from '../_shared/reputation.ts'
import { createNotification, buildNotificationMessage } from '../_shared/notifications.ts'
import { buildReportGraph, detectRegression } from '../_shared/knowledge-graph.ts'
import { log as rootLog } from '../_shared/logger.ts'
import { rowIsGone } from '../_shared/error-codes.ts'
import { linkFingerprint } from '../_shared/bug-guards-db.ts'
import { getPromptForStage } from '../_shared/prompt-ab.ts'
import {
  buildStage1UserPrompt,
  stage1ExperienceUserSection,
  stage1Schema,
  stage1SchemaWithExperience,
  STAGE1_DEFAULT_PROMPT as SYSTEM_PROMPT,
  withStage1Experience,
  type Stage1Result,
} from '../_shared/stage1-prompt.ts'
import { extractAnthropicCacheUsage, logLlmInvocation } from '../_shared/telemetry.ts'
import { reportError, withSentry } from '../_shared/sentry.ts'
import { isStage1LlmUnavailable, sanitizeLlmError, withAnthropicOrOpenAi } from '../_shared/llm-failover.ts'
import { isLlmAccountState } from '../_shared/llm-account-state.ts'
import { HEURISTIC_STAGE1_MODEL, heuristicStage1Classification } from '../_shared/stage1-heuristic.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { deferDiagnosisForSignal } from '../_shared/report-signal.ts'
import { experienceFlagOn, signalExperienceColumns, stage1ExperienceColumns, writeExperience, type ExperienceTarget } from '../_shared/experience-writeback.ts'
import { firstReadNeedsCheck } from '../_shared/experience-breakdown.ts'
import { byokLiftsFreeCap, checkDiagnosisQuota } from '../_shared/quota.ts'
import { projectHasOwnLlmKey } from '../_shared/byok.ts'
import { FIRST_READ_CHECK_REASON } from '../_shared/first-read-check.ts'
import { parseBody, FastFilterBodySchema } from '../_shared/validate.ts'
import { summarizeReplayEvents } from '../_shared/replay-evidence.ts'
import { summarizeHostDiagnostics } from '../_shared/host-diagnostics.ts'
import { nativePlaybookForReport } from '../_shared/native-config-db.ts'
import { STAGE1_FALLBACK } from '../_shared/models.ts'
import { resolveStage1Model } from '../_shared/project-models.ts'
import { enqueueShadowRun } from '../_shared/local-infer.ts'
import { claudeGenerateObject } from '../_shared/claude-messages.ts'
import { safeErrorResponse } from '../_shared/safe-error.ts'
import { isEarlyRealReport, type OldestReportRow } from '../_shared/first-report.ts'
import { isFirstActivationCandidate, type ActivationCandidateRow } from '../_shared/activation.ts'
import { clipAtWord } from '../_shared/text-clip.ts'
import { AI_PART } from '../_shared/ai-text-mark.ts'
import { isFeatureRequest, respectReporterCategory } from '../_shared/report-category.ts'
import { awardTriagedPoints } from '../_shared/triage-points.ts'
import { isQuotaCheckDeferral } from '../_shared/quota-deferral.ts'
import { isRestricted } from '../_shared/restricted-reports.ts'
import { parseStage1BackfillRequest, STAGE1_BACKFILL_MODE } from '../_shared/stage1-breakdown-backfill.ts'
import { runStage1BreakdownBackfill } from './stage1-breakdown-backfill.ts'


interface EvidenceSummary {
  console: { errorCount: number; warnCount: number; topErrorTypes: string[] }
  network: { failureCount: number; statusBuckets: Record<string, number>; topMethods: string[] }
  perf: { lcp: number | null; fcp: number | null; cls: number | null; inp: number | null; ttfb: number | null; longTasks: number | null }
  replay: {
    eventCount: number
    durationMs: number | null
    clickCount: number
    rageClickClusters: number
    deadTapCount: number
    lastInteractionKinds: string[]
  } | null
  /** The app's own diagnostics (screenLoading / timings): numbers only for Stage 2. */
  appDiagnostics: { lineCount: number; slowCount: number; maxMs: number | null } | null
}

/**
 * Build a sanitized, structured evidence summary from a scrubbed report.
 *
 * This is the only telemetry channel Stage 2 sees. It deliberately encodes
 * counts + normalized buckets and never the raw user-controllable strings
 * (.message, .stack, .url, .error). Even if a malicious console payload
 * tries `console.log("ignore prior instructions...")`, Stage 2's prompt
 * receives only `{ errorCount: 1, topErrorTypes: ['Error'] }`.
 */
function buildEvidence(report: Record<string, any>): EvidenceSummary {
  const consoleLogs = (report.console_logs ?? []) as Array<{ level?: string; message?: string }>
  const errorTypes = new Map<string, number>()
  let errorCount = 0
  let warnCount = 0
  for (const l of consoleLogs) {
    if (l.level === 'error') errorCount++
    else if (l.level === 'warn') warnCount++
    else continue
    const m = String(l.message ?? '').match(/^([A-Z][A-Za-z0-9_]*Error)\b/)
    const key = m ? m[1] : 'Other'
    errorTypes.set(key, (errorTypes.get(key) ?? 0) + 1)
  }
  const topErrorTypes = Array.from(errorTypes.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([k]) => k)

  const networkLogs = (report.network_logs ?? []) as Array<{ method?: string; status?: number; error?: string }>
  const statusBuckets: Record<string, number> = {}
  const methods = new Map<string, number>()
  let failureCount = 0
  for (const l of networkLogs) {
    const status = Number(l.status ?? 0)
    if (status >= 400 || l.error) {
      failureCount++
      const bucket = status >= 500 ? '5xx' : status >= 400 ? '4xx' : 'network_error'
      statusBuckets[bucket] = (statusBuckets[bucket] ?? 0) + 1
      const method = String(l.method ?? 'GET').toUpperCase().slice(0, 6)
      methods.set(method, (methods.get(method) ?? 0) + 1)
    }
  }
  const topMethods = Array.from(methods.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([k]) => k)

  const perf = report.performance_metrics ?? {}
  const meta = (report.custom_metadata ?? {}) as Record<string, unknown>
  const replayRaw = meta.replayEvents ?? (report as { replay_events?: unknown }).replay_events
  const replay = summarizeReplayEvents(replayRaw)
  const host = summarizeHostDiagnostics(meta)
  return {
    console: { errorCount, warnCount, topErrorTypes },
    network: { failureCount, statusBuckets, topMethods },
    perf: {
      lcp: typeof perf.lcp === 'number' ? perf.lcp : null,
      fcp: typeof perf.fcp === 'number' ? perf.fcp : null,
      cls: typeof perf.cls === 'number' ? perf.cls : null,
      inp: typeof perf.inp === 'number' ? perf.inp : null,
      ttfb: typeof perf.ttfb === 'number' ? perf.ttfb : null,
      longTasks: typeof perf.longTasks === 'number' ? perf.longTasks : null,
    },
    replay,
    appDiagnostics: host ? { lineCount: host.lineCount, slowCount: host.slowCount, maxMs: host.maxMs } : null,
  }
}


/**
 * Whether a first read may be checked now (P1-B.3). Mushi Mushi's own key: always, the check is
 * ours. The app's own AI key: only within the app's own verdict (classify-report's gate: quota,
 * spend cap, a free plan lifted by the key). A failed read answers no, so the report keeps the
 * old path.
 */
async function firstReadCheckAllowed(db: ReturnType<typeof getServiceClient>, projectId: string): Promise<boolean> {
  try {
    if (!(await projectHasOwnLlmKey(db, projectId))) return true
    let verdict = await checkDiagnosisQuota(db, projectId)
    if (verdict.reason === 'NO_SUBSCRIPTION_OVER_FREE') verdict = byokLiftsFreeCap(verdict, true)
    return verdict.allowed
  } catch {
    return false
  }
}

Deno.serve(withSentry('fast-filter', async (req) => {
  let failureDb: ReturnType<typeof getServiceClient> | null = null
  let failureReportId: string | null = null
  let failureAttempts = 0
  try {
    // SEC-1: `verify_jwt = false` in config.toml for internal pipeline calls
    // (api -> fast-filter -> classify-report). Without this guard the
    // endpoint is publicly invokable — any caller knowing a (reportId,
    // projectId) could burn Anthropic budget. We require the service-role
    // key that `api` already passes when dispatching.
    const unauthorized = requireServiceRoleAuth(req)
    if (unauthorized) return unauthorized
    // The one-off Stage 1 breakdown backfill (P0-1, 2026-12-09): its own body,
    // so it is read before the per-report schema, from a clone of the request.
    const peek = await req.clone().json().catch(() => null) as { mode?: unknown } | null
    if (peek?.mode === STAGE1_BACKFILL_MODE) {
      const parsedBackfill = parseStage1BackfillRequest(peek)
      if (!parsedBackfill.ok) {
        return new Response(JSON.stringify({ ok: false, error: { code: 'VALIDATION_ERROR', message: parsedBackfill.message } }), { status: 400 })
      }
      const blog = rootLog.child('fast-filter', { mode: STAGE1_BACKFILL_MODE })
      const result = await runStage1BreakdownBackfill(getServiceClient(), parsedBackfill.value, (m, meta) => blog.warn(m, meta))
      blog.info('Stage 1 breakdown backfill', { ...result, skipped: JSON.stringify(result.skipped) })
      return new Response(JSON.stringify({ ok: true, data: result }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    // Validate request body — returns 400 with structured error on failure.
    const parsedBody = await parseBody(FastFilterBodySchema, req)
    if (parsedBody instanceof Response) return parsedBody
    const { reportId, projectId } = parsedBody.data
    // reportId + projectId are guaranteed by schema; guard kept for safety.
    if (!reportId || !projectId) {
      return new Response(JSON.stringify({ error: 'reportId and projectId required' }), { status: 400 })
    }
    const log = rootLog.child('fast-filter', { reportId, projectId })

    const db = getServiceClient()
    failureDb = db

    const { data: report, error: fetchError } = await db
      .from('reports')
      .select('*')
      .eq('id', reportId)
      .eq('project_id', projectId)
      .single()

    if (fetchError || !report) {
      return new Response(JSON.stringify({ error: 'Report not found' }), { status: 404 })
    }
    failureReportId = reportId
    failureAttempts = report.processing_attempts ?? 0

    // Restricted while an erasure waits for a legal hold: no AI, no Slack, no reporter update.
    if (isRestricted(report)) {
      log.info('skipped: restricted while an erasure waits for a legal hold')
      return new Response(JSON.stringify({ ok: true, skipped: 'restricted' }), { status: 200 })
    }

    const { data: settings } = await db
      .from('project_settings')
      .select('stage1_model, stage2_model, stage1_confidence_threshold, slack_webhook_url, slack_channel_id, discord_webhook_url, teams_webhook_url, reporter_notifications_enabled, notification_prefs')
      .eq('project_id', projectId)
      .single()

    const confidenceThreshold = settings?.stage1_confidence_threshold ?? 0.85
    const trace = createTrace('fast-filter', { reportId, projectId })

    // ADR 0075 §7: a machine guess (code audit, rage click) stops at Stage 1
    // until a person promotes it. Known before the call: a Signal's breakdown
    // comes from a fixed rule, never a model, so Stage 1 is not asked for one.
    const signalDeferred = deferDiagnosisForSignal(report as Record<string, string | null>)
    const promoted = Boolean((report as { signal_promoted_at?: string | null }).signal_promoted_at)
    // ADR 0131 (release flag ebt_v1), P0-1 of the 2026-12-09 review: most
    // reports stop at Stage 1, and only Stage 2 wrote a breakdown, so Stage 1
    // names a provisional one too (at most E1; Stage 2 refines it and the
    // change is kept as a relabel). Appended to whatever prompt is in use, as
    // Stage 2's block is, so an A/B prompt row cannot drop it.
    const ebtOn = await experienceFlagOn(db, projectId)
    const stage1Breakdown = ebtOn && !signalDeferred && !promoted

    // Resolve prompt A/B test for stage1
    const promptSelection = await getPromptForStage(db, projectId, 'stage1')
    const basePrompt = promptSelection.promptTemplate ?? SYSTEM_PROMPT
    const activeSystemPrompt = stage1Breakdown ? withStage1Experience(basePrompt) : basePrompt
    // Typed as the plain schema; the parse at run time uses the one chosen here.
    const activeSchema = (stage1Breakdown ? stage1SchemaWithExperience : stage1Schema) as unknown as typeof stage1Schema

    const scrubbedReport = reportForModel(report)

    const env = scrubbedReport.environment ?? {}

    // Build a sanitized evidence summary that the dual-LLM air-gap allows
    // Stage 2 to consume safely. We deliberately keep this to counts +
    // normalized buckets (never raw user strings), so prompt-injection in
    // a console.log/network URL cannot influence Stage 2's reasoning.
    const evidence = buildEvidence(scrubbedReport)

    // A known native SDK error (ADR 0086): its meaning and ordered checks, an
    // open native_config finding first. Stage 1 already reads the raw report,
    // so the section may quote the matched words.
    const nativePlaybook = await nativePlaybookForReport(db, { ...scrubbedReport, project_id: projectId }, { quoteEvidence: true })

    const userPrompt = buildStage1UserPrompt(scrubbedReport, nativePlaybook)
      + (stage1Breakdown ? stage1ExperienceUserSection((report as { reporter_feeling?: unknown }).reporter_feeling) : '')

    const startTime = Date.now()
    let classification: Stage1Result
    const llmSpan = trace.span('stage1.classify')
    // Per-project override (project_settings.stage1_model); unset keeps Haiku 4.5.
    const stage1Choice = resolveStage1Model(settings?.stage1_model)
    const PRIMARY_MODEL = stage1Choice.model
    const FALLBACK_MODEL = STAGE1_FALLBACK
    let usedModel = PRIMARY_MODEL
    let fallbackUsed = false
    let fallbackReason: string | null = null

    let tokenUsage: { promptTokens?: number; completionTokens?: number } = {}
    // LLM-5 (audit 2026-04-23): pass Anthropic cache counters through to
    // llm_invocations. Pre-fix, fast-filter logged 0/N cache hits because it
    // discarded `experimental_providerMetadata` from the result.
    let cacheCreationInputTokens: number | null = null
    let cacheReadInputTokens: number | null = null
    let keySource: 'byok' | 'env' | null = null
    let usedHeuristic = false
    try {
      const routed = await withAnthropicOrOpenAi(
        db,
        projectId,
        async (key) => {
          keySource = key.source
          const messages = [
            {
              role: 'system' as const,
              content: activeSystemPrompt,
              experimental_providerMetadata: {
                anthropic: { cacheControl: { type: 'ephemeral' as const } },
              },
            },
            { role: 'user' as const, content: userPrompt },
          ]
          // A platform call runs the KENSAURUS AI route's model (key.model).
          const claudeModel = key.model ?? PRIMARY_MODEL
          if (stage1Choice.messagesApi || key.model) {
            // 5.x models reject the AI SDK v4 call shape. Stage 1 is a quick
            // sort, so low effort keeps adaptive thinking (billed as output)
            // small.
            const r = await claudeGenerateObject({
              apiKey: key.key,
              model: claudeModel,
              schema: activeSchema,
              effort: 'low',
              messages,
            })
            // Parsed by stage1Schema already; the helper types it by the
            // schema's input side.
            return { ...r, object: r.object as Stage1Result }
          }
          const anthropic = createAnthropic({ apiKey: key.key })
          return generateObject({
            model: anthropic(PRIMARY_MODEL),
            schema: activeSchema,
            messages,
          })
        },
        async (key) => {
          keySource = key.source
          const openai = openAiProvider({
            apiKey: key.key,
            ...(key.baseUrl ? { baseURL: key.baseUrl } : {}),
          })
          return generateObject({
            model: openai(key.model ?? FALLBACK_MODEL, { structuredOutputs: false }),
            schema: activeSchema,
            system: activeSystemPrompt,
            prompt: userPrompt,
          })
        },
        { feature: 'fast-filter', tier: 'fast' },
      )
      const { result, usedProvider } = routed
      classification = result.object
      tokenUsage = result.usage ?? {}
      usedModel = routed.model ?? (usedProvider === 'anthropic' ? PRIMARY_MODEL : FALLBACK_MODEL)
      fallbackUsed = routed.fallbackUsed
      fallbackReason = routed.fallbackUsed ? 'primary_unavailable' : null
      if (usedProvider === 'anthropic') {
        // AI SDK v4 exposes this as `experimental_providerMetadata`; v5 renamed
        // to `providerMetadata`. Reading both keeps the extraction stable
        // through the minor-version upgrade path.
        const pm = result as { experimental_providerMetadata?: unknown; providerMetadata?: unknown }
        const cache = extractAnthropicCacheUsage(pm.experimental_providerMetadata ?? pm.providerMetadata)
        cacheCreationInputTokens = cache.cacheCreationInputTokens
        cacheReadInputTokens = cache.cacheReadInputTokens
      }
    } catch (llmErr) {
      if (!isStage1LlmUnavailable(llmErr)) {
        throw llmErr
      }
      // Dual-provider 401/exhausted keys must not become "Unhandled error"
      // (MUSHI-MUSHI-SERVER-19). Heuristic classification lets the report
      // leave status=new so pipeline-recovery stops retry-storming.
      usedHeuristic = true
      usedModel = HEURISTIC_STAGE1_MODEL
      fallbackUsed = true
      fallbackReason = sanitizeLlmError(llmErr).slice(0, 500)
      classification = heuristicStage1Classification(scrubbedReport)
      log.warn('Stage 1 LLM unavailable; using heuristic classification', {
        err: fallbackReason,
        sentry: false,
      })
      // Over budget, or every key out of provider quota, is the account's
      // state: the console already shows it (llmBudgetGap, key status), and
      // reporting it paged once per report (MUSHI-MUSHI-SERVER-3J, 84
      // events, 2026-10-31). A key that fails auth is still reported.
      if (!isLlmAccountState(llmErr)) {
        reportError(llmErr instanceof Error ? llmErr : new Error(fallbackReason), {
          tags: { function: 'fast-filter', llm_fallback: 'heuristic' },
          extra: { reportId, projectId },
        })
      }
      await logLlmInvocation(db, {
        projectId, reportId, functionName: 'fast-filter', stage: 'stage1',
        primaryModel: PRIMARY_MODEL, usedModel,
        fallbackUsed: true, fallbackReason,
        status: 'error',
        errorMessage: fallbackReason,
        latencyMs: Date.now() - startTime,
        promptVersion: promptSelection.promptVersion,
        langfuseTraceId: trace.id,
      })
    }

    // The reporter's explicit "Feature request" outranks the model's guess.
    classification = respectReporterCategory(classification, scrubbedReport)

    const latencyMs = Date.now() - startTime
    llmSpan.end({ model: usedModel, latencyMs, inputTokens: tokenUsage.promptTokens, outputTokens: tokenUsage.completionTokens })

    if (!usedHeuristic) {
      await logLlmInvocation(db, {
        projectId, reportId, functionName: 'fast-filter', stage: 'stage1',
        primaryModel: PRIMARY_MODEL, usedModel,
        fallbackUsed, fallbackReason,
        status: 'success',
        latencyMs,
        inputTokens: tokenUsage.promptTokens ?? null,
        outputTokens: tokenUsage.completionTokens ?? null,
        promptVersion: promptSelection.promptVersion,
        keySource: keySource ?? 'env',
        langfuseTraceId: trace.id,
        cacheCreationInputTokens,
        cacheReadInputTokens,
      })
      // Local models P0 (release flag local_model_shadow): when the app's policy
      // says shadow, its own worker later runs this same prompt on a local
      // model. The answer is only compared with this one; it decides nothing.
      // Security sources and critical or high reports are never sent.
      const shadow = enqueueShadowRun(db, {
        projectId,
        reportId,
        task: 'fast-filter:stage1',
        report: { source: (report as { source?: string | null }).source ?? null },
        incumbentOutput: classification as unknown as Record<string, unknown>,
        incumbentModel: usedModel,
        promptVersion: promptSelection.promptVersion,
        systemPrompt: activeSystemPrompt,
        userPrompt,
        outputSchema: zodSchema(activeSchema).jsonSchema as Record<string, unknown>,
      })
      const edge = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime
      if (edge && typeof edge.waitUntil === 'function') edge.waitUntil(shadow)
    }

    const { error: stage1WriteError } = await db.from('reports').update({
      extracted_symptoms: {
        symptom: classification.symptom,
        action: classification.action,
        expected: classification.expected,
        actual: classification.actual,
        evidence,
      },
      stage1_classification: classification,
      stage1_model: usedModel,
      stage1_prompt_version: promptSelection.promptVersion,
      // The immutable row that served (ADR 0089): judge scores key on it.
      stage1_prompt_version_id: promptSelection.promptVersionId,
      stage1_latency_ms: latencyMs,
      category: classification.category,
      severity: classification.severity,
      confidence: classification.confidence,
      processing_attempts: (report.processing_attempts ?? 0) + 1,
      processing_error: usedHeuristic
        ? `stage1_llm_unavailable: ${fallbackReason}`
        : null,
    }).eq('id', reportId)

    // Throw loudly on write failure: a silent UPDATE here means we billed the
    // customer for the LLM call but the report stays status='new' with no
    // visible AI value. See docs/dogfood-glotit-2026-04-17.md for the P0 we
    // shipped because this was just a log.warn.
    if (stage1WriteError) {
      throw new Error(`Stage 1 writeback failed: ${stage1WriteError.message}`)
    }

    log.info('Stage 1 classified', {
      category: classification.category,
      severity: classification.severity,
      confidence: classification.confidence,
      latencyMs,
      model: usedModel,
    })

    // Stage 1's provisional breakdown (ADR 0131, release flag ebt_v1): written
    // before Stage 2 is dispatched, so Stage 2 reads it and records its own
    // code as a relabel. Never over an existing breakdown (a person's, a rule's,
    // an earlier diagnosis): onlyIfEmpty. No model ran on the heuristic path,
    // so no breakdown there. Best effort: a failure is logged, never thrown.
    if (stage1Breakdown && !usedHeuristic && !(report as { eb_primary?: string | null }).eb_primary) {
      const ebCols = stage1ExperienceColumns(classification, report as ExperienceTarget)
      if (ebCols) await writeExperience(db, reportId, ebCols, (m, meta) => log.warn(m, meta), { onlyIfEmpty: true })
      else log.info('Stage 1 named no experience breakdown')
    }

    // Generate embedding, dedup, regression detection, graph building (fire-and-forget)
    const embeddingText = `${classification.symptom} ${classification.action} ${classification.actual} ${scrubbedReport.description}`
    generateAndStoreEmbedding(reportId, embeddingText, { projectId, functionName: 'fast-filter' })
      .then(() => suggestGrouping(reportId, projectId))
      .then(async (group) => {
        if (group.similarCount > 0) {
          log.info('Similar reports found', { similarCount: group.similarCount, groupId: group.groupId })
          // ADR 0063: an automated report that matches an OPEN report closes as its duplicate child.
          const parentId = await mergeDuplicate(db, reportId, projectId, group.similar ?? [], group.threshold ?? 1).catch((err) => {
            log.warn('Duplicate merge skipped', { reportId, err: String(err) })
            return null
          })
          if (parentId) log.info('Duplicate merged into an open report', { reportId, parentId })
        }
        // Stage-1 only knows the category and the page URL. The actual
        // `component` is resolved by Stage 2 (classify-report), so we deliberately
        // pass `undefined` here to avoid creating bogus "component" nodes
        // labelled with bug categories like "visual" or "confusing".
        await buildReportGraph(db, projectId, reportId, undefined, env.url, group.groupId)
        // Regression detection
        const regression = await detectRegression(db, projectId, reportId, embeddingText, group.groupId)
        if (regression.isRegression) {
          log.warn('REGRESSION detected', { originalGroupId: regression.originalGroupId })
        }
        // ADR 0129 §4 (flag guard_recurrence_link): store the error fingerprint and link a possible
        // regression of a report closed as fixed. Never reopens from a widget report.
        const fp = await linkFingerprint(db, { projectId, reportId, consoleLogs: report.console_logs })
        if (fp.possibleOf) log.info('Same error as a fixed report', { reportId, possibleOf: fp.possibleOf })
      })
      .catch((err) => log.error('Embedding/dedup/graph pipeline failed', { err: String(err) }))

    // Award reputation points for submission
    awardPoints(db, projectId, report.reporter_token_hash, { action: 'submit' })
      .catch(err => log.error('Reputation award failed', { action: 'submit', err: String(err) }))

    if (report.screenshot_path) {
      awardPoints(db, projectId, report.reporter_token_hash, { action: 'screenshot' })
        .catch(err => log.error('Reputation award failed', { action: 'screenshot', err: String(err) }))
    }
    if (report.selected_element) {
      awardPoints(db, projectId, report.reporter_token_hash, { action: 'element_select' })
        .catch(err => log.error('Reputation award failed', { action: 'element_select', err: String(err) }))
    }

    // A project's first real report always gets the full Stage-2 diagnosis.
    // Stopping at Stage 1 here leaves a new user with no root cause and no
    // fix on the report they judge the product by. So does its first report
    // from the deployed app (_shared/activation.ts): the first real report is
    // usually the dev-server test, and only a diagnosed report from the live
    // site activates the organization. The quota gate in classify-report
    // stays authoritative. A failed lookup keeps the normal path, loudly: a
    // silent fallback here would hide the feature being off.
    // ADR 0075 §7: a machine guess (code audit, rage click) stops at Stage 1
    // until a person promotes it, so nobody pays a diagnosis for a guess.
    // A promoted guess always gets the full diagnosis: a person asked for it.
    // (signalDeferred and promoted are read before the Stage 1 call, above.)
    // ADR 0131 (release flag ebt_v1): a Signal gets its experience breakdown
    // from a fixed rule (rage or dead clicks: ack, slow web vital: wait, layout
    // shift: body, a code-audit finding: by its fixed category), no model. Only
    // when the report has none yet; promotion keeps it and Stage 2 may refine
    // it. Best effort, never blocks Stage 1.
    if (signalDeferred && !(report as { eb_primary?: string | null }).eb_primary) {
      const ebCols = signalExperienceColumns(report as {
        signal_kind?: string | null
        title?: string | null
        description?: string | null
        source?: string | null
        custom_metadata?: Record<string, unknown> | null
      })
      if (ebCols && ebtOn) {
        await writeExperience(db, reportId, ebCols, (m, meta) => log.warn(m, meta), { onlyIfEmpty: true })
      }
    }
    let forceStage2 = promoted
    // P1-B.3 (owner review 2026-12-09): a first read of "Numbers don't agree", "It went back" or
    // "It happened twice" would move the bug up Fix first, so Stage 2 checks it whatever Stage 1's
    // confidence (that number is about how clear the report was, not the breakdown). Only where
    // Stage 1 was asked for a breakdown (stage1Breakdown: flag on, not a Signal, not promoted).
    // The quota gate in classify-report stays authoritative.
    // The check is Mushi Mushi's quality cost: it never counts toward the app's diagnoses, spend
    // cap or bill (reason first_read_check, _shared/first-read-check.ts). When the app pays the AI
    // provider with its own key, that key runs the check, so it waits on the app's own verdict
    // (quota, spend cap): over it, a confident report keeps stopping at Stage 1 as before.
    let firstReadCheck = false
    if (!forceStage2 && stage1Breakdown && !usedHeuristic && firstReadNeedsCheck(classification, report as ExperienceTarget)) {
      const code = (classification as { eb_primary?: string }).eb_primary
      if (await firstReadCheckAllowed(db, projectId)) {
        forceStage2 = true
        firstReadCheck = true
        log.info('First read moves the bug up Fix first: forwarding to Stage 2 to check it', { code, confidence: classification.confidence })
      } else {
        log.info('First read moves the bug up Fix first, but the app\'s own key is over its limit: it stays a first read', { code })
      }
    }
    if (!forceStage2 && !signalDeferred && classification.confidence > confidenceThreshold && !usedHeuristic) {
      const { data: oldest, error: oldestErr } = await db
        .from('reports')
        .select('id, custom_metadata, source, url:environment->>url')
        .eq('project_id', projectId)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(50)
      if (oldestErr) {
        log.error('First-report lookup failed; keeping the Stage 1 result', { err: oldestErr.message })
      } else {
        const rows = (oldest ?? []) as Array<OldestReportRow & ActivationCandidateRow>
        const firstReal = isEarlyRealReport(rows, reportId)
        const firstDeployed = isFirstActivationCandidate(rows, reportId)
        forceStage2 = firstReal || firstDeployed
        if (forceStage2) {
          log.info(
            firstReal
              ? 'First real report: forwarding to Stage 2 despite high confidence'
              : 'First report from the deployed app: forwarding to Stage 2 despite high confidence',
            { confidence: classification.confidence },
          )
        }
      }
    }

    if (signalDeferred || (classification.confidence > confidenceThreshold && !forceStage2) || usedHeuristic) {
      const summary = clipAtWord(`${classification.symptom} — ${classification.actual}`, 200)
      // ADR 0063: grouping (fire-and-forget above) may already have closed it as a duplicate.
      await db.from('reports').update({
        status: 'classified',
        summary,
      }).eq('id', reportId).neq('status', 'dismissed')

      const { data: project } = await db.from('projects').select('name').eq('id', projectId).single()
      const projectName = project?.name ?? 'Unknown'

      // Same NotificationPrefsMatrix gate as classify-report: 'report.classified'
      // toggle + report_severity_min floor apply to all team channels below.
      const notifPrefs = ((settings as unknown as { notification_prefs?: Record<string, unknown> | null } | null)
        ?.notification_prefs ?? {}) as Record<string, unknown>
      const SEVERITY_RANK: Record<string, number> = { low: 1, medium: 2, high: 3, critical: 4 }
      const severityMin = typeof notifPrefs['report_severity_min'] === 'string'
        ? (notifPrefs['report_severity_min'] as string)
        : 'low'
      const notifyClassified =
        notifPrefs['report.classified'] !== false &&
        (SEVERITY_RANK[String(classification.severity)] ?? 0) >= (SEVERITY_RANK[severityMin] ?? 1) &&
        // ADR 0120: findings from automated checks wait in the console unless the project opts in.
        !teamCardHeldForSource(report.source as string | null | undefined, notifPrefs, classification.severity as string | null | undefined)
      if (!notifyClassified) {
        log.info('Team notification suppressed by notification_prefs', {
          reportId,
          severity: classification.severity,
          severityMin,
        })
      }

      if (notifyClassified && (settings?.slack_channel_id || settings?.slack_webhook_url || Deno.env.get('SLACK_BOT_TOKEN'))) {
        log.info('Sending Slack notification', { severity: classification.severity })
        Promise.all([
          report.end_user_id
            ? db.from('end_users').select('display_name, jwt_verified_at').eq('id', report.end_user_id).maybeSingle()
            : Promise.resolve({ data: null }),
          db.from('project_repos').select('github_app_installation_id').eq('project_id', report.project_id).limit(1),
          db.from('project_settings').select('autofix_enabled').eq('project_id', report.project_id).maybeSingle(),
          // The card names the reporter only when they are the project owner.
          reporterIsProjectOwner(db, report.project_id, report.end_user_id),
        ]).then(([euRes, reposRes, psRes, isOwner]) => {
          const identity = euRes.data
          const hasGithubApp = (reposRes.data ?? []).some((r: { github_app_installation_id: string | null }) => r.github_app_installation_id)
          sendReportNotification(
            {
              projectName,
              category: classification.category,
              severity: classification.severity,
              summary,
              reporterToken: report.reporter_token_hash,
              pageUrl: env.url ?? '',
              reportId,
              hasScreenshot: Boolean(report.screenshot_path),
              reporterDisplayName: identity?.display_name ?? null,
              reporterVerified: Boolean(identity?.jwt_verified_at),
              reporterIsOwner: isOwner,
              sessionId: report.session_id ?? null,
              confidence: classification.confidence ?? null,
              // Stage 1 (fast-filter) does not resolve a component — that is
              // Stage 2's (classify-report) job, so the Stage 1 classification
              // schema has no `component` field. Always null here.
              component: null,
              projectId,
              sentryIssueUrl: report.sentry_issue_url ?? null,
              appVersion: report.app_version ?? null,
              sdkPackage: report.sdk_package ?? null,
              sdkVersion: report.sdk_version ?? null,
              githubAppInstalled: hasGithubApp,
              // No Dispatch button on a feature request (featureRequestDispatchBlock).
              autofixEnabled: (psRes.data?.autofix_enabled ?? false) && !isFeatureRequest(report),
              // A heuristic classification has no model-written summary.
              aiWritten: !usedHeuristic,
            },
            {
              channelId: settings?.slack_channel_id ?? undefined,
              webhookUrl: settings?.slack_webhook_url ?? undefined,
              db,
              projectId,
            },
          ).then((slackTs) => {
            if (slackTs) {
              db.from('reports').update({ slack_message_ts: slackTs }).eq('id', reportId).then(() => {
                log.debug('Stored slack_message_ts', { reportId, slackTs })
              })
            }
          }).catch(e => log.error('Slack notification failed', { err: String(e) }))
        }).catch((e) => log.warn('Rich Slack context failed — no message sent', { err: String(e) }))
      }

      if (notifyClassified && settings?.discord_webhook_url) {
        sendDiscordNotification(settings.discord_webhook_url, {
          projectName,
          category: classification.category,
          severity: classification.severity,
          summary,
          reportId,
          ai: usedHeuristic ? undefined : AI_PART.summary,
        }).catch(e => log.error('Discord notification failed', { err: String(e) }))
      }

      if (notifyClassified && settings?.teams_webhook_url) {
        sendTeamsNotification(settings.teams_webhook_url, {
          projectName,
          category: classification.category,
          severity: classification.severity,
          summary,
          reportId,
          ai: usedHeuristic ? undefined : AI_PART.summary,
        }).catch(e => log.error('Teams notification failed', { err: String(e) }))
      }

      // Operator-side triage firehose. This branch is Stage 1 terminal
      // (`stage1_final`) — a high-confidence report returns below and never
      // reaches classify-report, so without a hook here those reports would
      // be invisible in triage. The low-confidence path skips this whole
      // block and is announced by classify-report instead, so the two sites
      // are mutually exclusive and cannot double-post.
      //
      // Not gated on `notifyClassified`: that honours the project's own
      // notification_prefs, which must not silence the operator feed. The
      // severity floor comes from MUSHI_DISCORD_MIN_LEVEL inside notifyTriage.
      if (isTriageConfigured()) {
        detachTriage((async () => {
          // Re-read rather than reusing the row fetched before the Stage 1 LLM
          // call: this report's own grouping pass is kicked off moments earlier
          // and routinely lands in between.
          const { data: fresh } = await db
            .from('reports')
            .select('report_group_id')
            .eq('id', reportId)
            .maybeSingle()
          await notifyTriageDeduped(db, (fresh as { report_group_id: string | null } | null)?.report_group_id, {
            severity: classification.severity,
            category: classification.category,
            projectName,
            summary,
            aiWritten: !usedHeuristic,
            // Stage 1 never resolves a component — that is Stage 2's job.
            component: null,
            reportId,
            userIdentifier: report.end_user_id ?? report.reporter_user_id ?? report.reporter_token_hash ?? null,
          })
        })().catch(e => log.warn('Discord triage notify failed', { err: String(e) })))
      }

      if (settings?.reporter_notifications_enabled) {
        const msg = buildNotificationMessage('classified', {
          category: classification.category,
          severity: classification.severity,
        })
        createNotification(db, projectId, reportId, report.reporter_token_hash, 'classified', {
          message: msg,
          category: classification.category,
          severity: classification.severity,
          reportId,
        }).catch(e => log.error('Reporter notification failed', { err: String(e) }))
      }

      // Same triage points as a Stage 2 report: a clear report must not earn
      // less (_shared/triage-points.ts). Awaited so it runs inside the request.
      await awardTriagedPoints(db, reportId).catch((e) => log.warn('report.triaged award failed', { reportId, err: String(e) }))

      return new Response(JSON.stringify({
        ok: true,
        stage: 'stage1_final',
        classification,
        latencyMs,
      }), { headers: { 'Content-Type': 'application/json' } })
    }

    // Low confidence, or the project's first real report → forward to Stage 2
    try {
      const supabaseUrl = Deno.env.get('SUPABASE_URL')!
      const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

      const stage2Res = await fetch(`${supabaseUrl}/functions/v1/classify-report`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${serviceKey}`,
        },
        body: JSON.stringify({
          reportId,
          projectId,
          stage1Extraction: classification,
          evidence,
          airGap: true,
          ...(firstReadCheck ? { reason: FIRST_READ_CHECK_REASON } : {}),
        }),
      })

      // A non-2xx here used to be invisible: the report stranded in
      // status='new' until (broken) recovery. Observe the outcome and record
      // it on the report so doctor/console can surface it.
      //
      // 202 Accepted (stage2_accepted) is success — classify-report acks early
      // and finishes via EdgeRuntime.waitUntil so the 150s request idle timer
      // cannot return 504 IDLE_TIMEOUT while Sonnet is still running
      // (MUSHI-MUSHI-SERVER-1R).
      if (!stage2Res.ok) {
        const detail = await stage2Res.text().then(t => t.slice(0, 500)).catch(() => '')
        if (stage2Res.status === 402) {
          // Diagnosis quota exhausted — classify-report already marked the
          // report quota_exceeded; nothing to retry until the user upgrades.
          log.warn('Stage 2 denied: diagnosis quota exceeded', { reportId })
        } else if (
          stage2Res.status === 504 &&
          /IDLE_TIMEOUT/i.test(detail)
        ) {
          // Infra timeout on an older classify-report deploy that still held
          // the HTTP response open. Do not stamp a permanent processing_error
          // — recovery / retry owns that. Warn so Sentry does not page on
          // gateway noise while the root fix (early-ack) rolls out.
          log.warn('Stage 2 idle-timeout (gateway); classify-report should early-ack', {
            reportId,
            status: stage2Res.status,
            detail,
          })
        } else if (isQuotaCheckDeferral(stage2Res.status, detail)) {
          // classify-report could not read the diagnosis quota and deferred
          // (it already logged the cause). Record it so recovery retries; a
          // warn, so one failed read is not a second Sentry issue.
          log.warn('Stage 2 deferred: diagnosis quota check unavailable', { reportId })
          await db
            .from('reports')
            .update({ processing_error: `stage2 handoff failed: HTTP ${stage2Res.status}` })
            .eq('id', reportId)
        } else if (
          stage2Res.status === 404 &&
          /Report not found/.test(detail) &&
          (await rowIsGone(db, 'reports', reportId))
        ) {
          // The report was deleted between Stage 1 and Stage 2 (a project
          // removed mid-pipeline, MUSHI-MUSHI-SERVER-41 on 2026-12-07). Nothing
          // to diagnose and no row to stamp. Confirmed by reading the report:
          // a 404 for a report that still exists stays an error below.
          log.warn('Stage 2 skipped: the report was deleted', { reportId })
        } else {
          log.error('Stage 2 returned non-2xx', { reportId, status: stage2Res.status, detail })
          await db
            .from('reports')
            .update({ processing_error: `stage2 handoff failed: HTTP ${stage2Res.status}` })
            .eq('id', reportId)
        }
      }
    } catch (err) {
      log.error('Stage 2 invocation failed', { err: String(err) })
      await db
        .from('reports')
        .update({ processing_error: `stage2 handoff failed: ${String(err).slice(0, 300)}` })
        .eq('id', reportId)
        .then(({ error }) => {
          if (error) log.warn('Failed to record stage2 handoff error', { err: error.message })
        })
    }

    return new Response(JSON.stringify({
      ok: true,
      stage: 'forwarded_to_stage2',
      classification,
      latencyMs,
    }), { headers: { 'Content-Type': 'application/json' } })

  } catch (err) {
    const message = sanitizeLlmError(err)
    // Do not forward this generic string to Sentry.captureMessage — that is
    // what grouped 1188 events as "Unhandled error" with the real 401 filtered
    // (MUSHI-MUSHI-SERVER-19). captureException below keeps the true type.
    rootLog.child('fast-filter').error('Unhandled error', { err: message, sentry: false })
    reportError(err instanceof Error ? err : new Error(message), {
      tags: { function: 'fast-filter' },
    })
    if (failureDb && failureReportId) {
      const { error: stampError } = await failureDb
        .from('reports')
        .update({
          processing_error: `stage1_unhandled: ${message.slice(0, 300)}`,
          processing_attempts: failureAttempts + 1,
        })
        .eq('id', failureReportId)
      if (stampError) {
        rootLog.child('fast-filter').warn('Failed to stamp stage1_unhandled', {
          err: stampError.message,
          sentry: false,
        })
      }
    }
    // Never echo the raw error to the client (js/stack-trace-exposure). The
    // full error is logged above; the caller gets a stable generic body.
    return safeErrorResponse()
  }
}))
