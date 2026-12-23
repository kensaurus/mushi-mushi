import { openAiProvider } from '../_shared/openai-compat.ts'
import { generateObject } from 'npm:ai@4'
import { getServiceClient } from '../_shared/db.ts'
import { createTrace } from '../_shared/observability.ts'
import { sendSlackNotification } from '../_shared/slack.ts'
import { log as rootLog } from '../_shared/logger.ts'
import { recordPromptResult, fileProposalIfReady, getPromptForStage, resolveJudgeWeights } from '../_shared/prompt-ab.ts'
import { buildJudgeUserPrompt, judgeSchema, judgeSystemPrompt, type JudgeEvaluation } from '../_shared/judge-prompt.ts'
import { JUDGED_STAGES, promptDriftAlerts, type WeeklyPromptScore } from '../_shared/prompt-governance.ts'
import { reportForModel } from '../_shared/report-for-model.ts'
import { startCronRun } from '../_shared/telemetry.ts'
import { recordLlmUsage } from '../_shared/llm-usage.ts'
import { withSentry } from '../_shared/sentry.ts'
import { withAnthropicOrOpenAi } from '../_shared/llm-failover.ts'
import { dispatchPluginEventDetached } from '../_shared/plugins.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { mapWithConcurrency } from '../_shared/concurrency.ts'
import { isLlmBudgetExceeded } from '../_shared/llm-account-state.ts'
import { JUDGE_EFFORT, JUDGE_MODEL, JUDGE_FALLBACK } from '../_shared/models.ts'
import { claudeGenerateObject } from '../_shared/claude-messages.ts'
import { escapeMrkdwn } from '../_shared/chat-text.ts'
import { resolveClaudeModel } from '../_shared/claude-request.ts'
import { safeErrorResponse } from '../_shared/safe-error.ts'
import { JUDGE_ELIGIBLE_STATUSES, judgeEmptyResult, onlyJudgeable } from '../_shared/judge-eligibility.ts'
import { breakdownGrade, correctionWithBreakdown } from '../_shared/judge-breakdown.ts'
import { categoryFreeVerdict } from '../_shared/judge-review.ts'
import { refreshFixOutcomeStrata, wantsStrataOnly } from '../_shared/fix-outcome-strata-db.ts'

/**
 * ADR 0131 (N7): each report's breakdown codes, read apart from the main select so a database
 * without reports.eb_primary (before 20261213300000) still judges. Empty on any error.
 */
async function readBreakdownCodes(
  db: ReturnType<typeof getServiceClient>,
  ids: string[],
): Promise<Map<string, { eb_primary: string | null; eb_secondary: string | null }>> {
  const out = new Map<string, { eb_primary: string | null; eb_secondary: string | null }>()
  if (ids.length === 0) return out
  const { data, error } = await db.from('reports').select('id, eb_primary, eb_secondary').in('id', ids)
  if (error) return out
  for (const r of (data ?? []) as Array<{ id: string; eb_primary: string | null; eb_secondary: string | null }>) {
    out.set(r.id, { eb_primary: r.eb_primary ?? null, eb_secondary: r.eb_secondary ?? null })
  }
  return out
}

Deno.serve(withSentry('judge-batch', async (req) => {
  // Declared outside the try so the catch can mark the run as failed instead
  // of writing a duplicate cron_runs row.
  let cronRun: Awaited<ReturnType<typeof startCronRun>> | null = null
  let db: ReturnType<typeof getServiceClient> | null = null

  try {
    // SEC-1 (Wave S1 / D-14): unify internal auth across all internal-only
    // Edge Functions on `requireServiceRoleAuth`. Accepts both the
    // service-role key (edge-to-edge) and MUSHI_INTERNAL_CALLER_SECRET
    // (pg_net cron). Ad-hoc header checks used to drift per-file.
    const unauthorized = requireServiceRoleAuth(req)
    if (unauthorized) return unauthorized

    db = getServiceClient()
    const body = await req.json().catch(() => ({}))
    const projectId = body.projectId as string | undefined
    const trigger = (body.trigger ?? 'http') as 'cron' | 'manual' | 'http'

    // ADR 0134: `{ "mode": "strata_only" }` refits the kinds of report and nothing else: no LLM
    // judging, no judge-batch cron row (the fit records its own). Used right after a deploy, so
    // automatic fixes, lanes and spend-down need not wait for the 03:14 UTC run.
    if (wantsStrataOnly(body)) {
      const fit = await refreshFixOutcomeStrata(db, trigger)
      return new Response(JSON.stringify({ ok: fit.ok, data: { mode: 'strata_only', ...fit } }), {
        status: fit.ok ? 200 : 500,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    cronRun = await startCronRun(db, 'judge-batch', trigger)

    const projectFilter = projectId
      ? db.from('projects').select('id, name').eq('id', projectId)
      : db.from('projects').select('id, name')

    const { data: projects } = await projectFilter
    if (!projects?.length) {
      const empty = judgeEmptyResult({ projectsChecked: 0, judgeEnabledProjects: 0, eligibleReports: 0 })
      await cronRun.finish({ rowsAffected: 0, metadata: { reason: empty?.reason ?? 'no_projects' } })
      return new Response(JSON.stringify({ ok: true, data: { totalEvaluated: 0, driftAlerts: [], ...empty } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    let totalEvaluated = 0
    // Counted so a 0-eval run can say WHY (judge off vs nothing new to grade)
    // instead of returning a bare 200 the console renders as success.
    let judgeEnabledProjects = 0
    let eligibleReports = 0
    const driftAlerts: string[] = []
    // Capture per-report failures so the operator can see WHY rows_affected=0
    // without fishing through edge-function stdout. Surfaced on cron_runs.metadata.
    const evalErrors: Array<{ reportId: string; err: string }> = []

    // Wave S (2026-04-23, PERF): the previous loop issued one
    // project_settings SELECT per project. For cron runs that span 50+
    // tenants, that was a 50 round-trip tax before any LLM work. Fetch
    // all settings once and index in-memory — the table has exactly one
    // row per project.
    const { data: allSettings } = await db
      .from('project_settings')
      .select('project_id, judge_enabled, judge_model, judge_sample_size, slack_webhook_url, discord_webhook_url, judge_fallback_provider, judge_fallback_model')
      .in('project_id', projects.map(p => p.id))
    const settingsByProject = new Map<string, {
      judge_enabled: boolean | null
      judge_model: string | null
      judge_sample_size: number | null
      slack_webhook_url: string | null
      discord_webhook_url: string | null
      judge_fallback_provider: string | null
      judge_fallback_model: string | null
    }>(
      (allSettings ?? []).map((s) => [s.project_id, s as unknown as {
        judge_enabled: boolean | null
        judge_model: string | null
        judge_sample_size: number | null
        slack_webhook_url: string | null
        discord_webhook_url: string | null
        judge_fallback_provider: string | null
        judge_fallback_model: string | null
      }]),
    )

    for (const project of projects) {
      const settings = settingsByProject.get(project.id)

      if (!settings?.judge_enabled) continue
      judgeEnabledProjects++

      const sampleSize = settings.judge_sample_size ?? 50
      // `project_settings.judge_model` overrides the default; retired ids map
      // to the default (see `resolveClaudeModel`). Every Claude judge call goes
      // through `claude-messages.ts`, so Opus 4.7+ / Sonnet 5.5 overrides work.
      const modelId = resolveClaudeModel(settings.judge_model, JUDGE_MODEL)
      const fallbackProvider = (settings.judge_fallback_provider ?? 'openai') as 'openai' | 'none'
      const fallbackModelId = settings.judge_fallback_model ?? JUDGE_FALLBACK

      const { data: reports } = await onlyJudgeable(
        db
          .from('reports')
          .select('id, description, source, user_category, category, severity, summary, component, confidence, stage1_classification, stage2_analysis, reproduction_steps, environment, console_logs, sentry_frames:custom_metadata->sentryFrames, sentry_users:custom_metadata->sentryUserCount, sentry_events:custom_metadata->sentryEventCount, stage1_prompt_version, stage2_prompt_version, stage1_prompt_version_id, stage2_prompt_version_id')
          .eq('project_id', project.id)
          .in('status', [...JUDGE_ELIGIBLE_STATUSES])
          .is('restricted_at', null)
          .is('judge_evaluated_at', null),
      )
        .order('created_at', { ascending: false })
        .limit(sampleSize)

      if (!reports?.length) continue
      eligibleReports += reports.length
      const breakdownCodes = await readBreakdownCodes(db, reports.map((r) => r.id))

      const trace = createTrace('judge-batch', { projectId: project.id, reportCount: reports.length })

      // Wave S (2026-04-23, PERF): resolve the judge prompt ONCE per project
      // instead of per report. The prior implementation re-queried
      // prompt_versions inside the fan-out, making the lookup N+1 and
      // shifting A/B traffic decisions per report rather than per batch
      // (which breaks stable versioning in the evaluations table).
      const judgePromptSelection = await getPromptForStage(db, project.id, 'judge')
      // Writing rules and the untrusted-data rule are appended in code: a
      // managed prompt row cannot drop them (ADR 0089).
      const SYSTEM_PROMPT = judgeSystemPrompt(judgePromptSelection.promptTemplate ?? null)
      // Wave S (2026-04-23): the composite score weights now come from
      // `prompt_versions.judge_rubric` (per-project override) with the
      // historical 0.35/0.25/0.2/0.2 as fallback. resolveJudgeWeights
      // guarantees the weights are positive and sum to 1 regardless of
      // operator input.
      const weights = resolveJudgeWeights(judgePromptSelection.judgeRubric)

      // Wave S3 (PERF): fan out judge evaluations with concurrency=5 so a
      // 50-report batch completes in ~10× fewer wall-clock seconds. The
      // provider rate limit (~50 req/min) tolerates this; DB pool pressure
      // stays bounded because the per-report insert is a single round-trip.
      // Over its monthly AI budget, every report in this project fails the
      // same way. Stop judging it after the first and log one warning; it
      // was one Sentry error per report (MUSHI-MUSHI-SERVER-3N, 2026-10-31).
      // The console shows the budget as a setup gap (llmBudgetGap).
      let budgetExceeded = false
      await mapWithConcurrency(reports, 5, async (report) => {
        if (budgetExceeded) return
        const span = trace.span('judge.evaluate')
        const start = Date.now()

        try {
          // Report text and the classifier's output are fenced as untrusted
          // data the text cannot close (ADR 0089, untrusted-fence.ts).
          const codes = breakdownCodes.get(report.id)
          const USER_PROMPT = buildJudgeUserPrompt(reportForModel({ ...report, eb_primary: codes?.eb_primary ?? null, eb_secondary: codes?.eb_secondary ?? null }))

          // The app's own Claude key first, then its OpenAI key (judge_fallback_provider
          // 'none' turns that leg off), then the platform keys through the
          // judge-batch route (provider and model from kenji, CONTRACT 2026-11-21).
          const judgeUsageCtx = {
            functionName: 'judge-batch',
            stage: 'judge',
            projectId: project.id,
            reportId: report.id,
            primaryModel: modelId,
            promptVersion: judgePromptSelection.promptVersion ?? null,
            langfuseTraceId: trace.id,
          }
          const record = <R,>(model: string, keySource: 'byok' | 'env', call: () => Promise<R>) => {
            const ctx = { ...judgeUsageCtx, model, keySource, startedAt: Date.now() } as const
            return call().then(
              (result) => {
                void recordLlmUsage(db, ctx, { result: result as never })
                return result
              },
              (err: unknown) => {
                void recordLlmUsage(db, ctx, { error: err })
                throw err
              },
            )
          }
          const routed = await withAnthropicOrOpenAi(
            db!,
            project.id,
            (key) => {
              const model = key.model ?? modelId
              // Sentry MUSHI-MUSHI-SERVER-9: `claudeGenerateObject` uses native
              // structured outputs and no sampling knobs, which Sonnet 5.5 requires.
              return record(model, key.source, () => claudeGenerateObject({
                apiKey: key.key,
                model,
                schema: judgeSchema,
                effort: JUDGE_EFFORT,
                messages: [
                  {
                    role: 'system',
                    content: SYSTEM_PROMPT,
                    experimental_providerMetadata: {
                      anthropic: { cacheControl: { type: 'ephemeral' } },
                    },
                  },
                  { role: 'user', content: USER_PROMPT },
                ],
              })).then((r) => ({ object: r.object, usage: r.usage, model }))
            },
            (key) => {
              if (key.source === 'byok' && fallbackProvider !== 'openai') {
                return Promise.reject(new Error('This project turned the OpenAI fallback judge off'))
              }
              // openAiProvider prefixes the id only for OpenRouter
              // (MUSHI-MUSHI-SERVER-3N: OpenAI rejects `openai/gpt-5.4`).
              const model = key.model ?? fallbackModelId
              const openai = openAiProvider({
                apiKey: key.key,
                ...(key.baseUrl ? { baseURL: key.baseUrl } : {}),
              })
              return record(model, key.source, () => generateObject({
                // structuredOutputs:false: judgeSchema's breakdown fields are .optional() (ADR 0131),
                // which OpenAI's strict mode rejects (MUSHI-MUSHI-SERVER-1V guard).
                model: openai(model, { structuredOutputs: false }),
                schema: judgeSchema,
                system: SYSTEM_PROMPT,
                prompt: USER_PROMPT,
              })).then((r) => ({ object: r.object, usage: r.usage, model }))
            },
            { feature: 'judge-batch', tier: 'standard' },
          )
          const evaluation: JudgeEvaluation = routed.result.object
          const usage: { promptTokens?: number; completionTokens?: number } | undefined = routed.result.usage
          const usedJudgeModel = routed.result.model
          const judgeFallbackUsed = routed.fallbackUsed


          // The breakdown grade is stored beside the correction; it never enters the composite score.
          const breakdown = breakdownGrade(evaluation, codes?.eb_primary ?? null)
          // Review r3 P1-4: the category never decides agreement (judge-review.ts categoryFreeVerdict).
          const verdict = categoryFreeVerdict(evaluation, {
            category: report.category ?? null,
            severity: report.severity ?? null,
            component: report.component ?? null,
          })

          const compositeScore = (
            evaluation.accuracy * weights.accuracy +
            evaluation.severity_calibration * weights.severity +
            evaluation.component_tagging * weights.component +
            evaluation.repro_quality * weights.repro
          )

          await db!.from('classification_evaluations').insert({
            project_id: project.id,
            report_id: report.id,
            judge_model: usedJudgeModel,
            judge_fallback_used: judgeFallbackUsed,
            judge_score: compositeScore,
            accuracy_score: evaluation.accuracy,
            severity_score: evaluation.severity_calibration,
            component_score: evaluation.component_tagging,
            repro_score: evaluation.repro_quality,
            judge_reasoning: evaluation.reasoning,
            classification_agreed: verdict.classification_agreed,
            // ADR 0131: `breakdown` ({ graded, agreed, suggested }) rides in this jsonb (judge-breakdown.ts).
            suggested_correction: correctionWithBreakdown(evaluation.suggested_correction ?? null, breakdown),
            // §4: link the eval back to the prompt that was used so
            // prompt-auto-tune can bucket failures by prompt version. Stage 2
            // wins when both are present (it's the deciding classification).
            prompt_version: report.stage2_prompt_version ?? report.stage1_prompt_version ?? null,
            // Only meaningful when classification_agreed is false; the judge
            // schema enforces null otherwise.
            disagreement_reason: verdict.disagreement_reason,
            langfuse_trace_id: trace.id,
          })

          await db!.from('reports').update({
            judge_score: compositeScore,
            judge_model: usedJudgeModel,
            judge_evaluated_at: new Date().toISOString(),
          }).eq('id', report.id)

          // D1: surface judge scores to webhook plugins (e.g. low-score
          // alerts to Slack/Linear). Async; failures must not affect batch.
          try {
            dispatchPluginEventDetached(db!, project.id, 'judge.score_recorded', {
              report: { id: report.id },
              judge: {
                model: usedJudgeModel,
                fallback: judgeFallbackUsed,
                score: compositeScore,
                accuracy: evaluation.accuracy,
                severity: evaluation.severity_calibration,
                component: evaluation.component_tagging,
                repro: evaluation.repro_quality,
                classificationAgreed: verdict.classification_agreed,
              },
            }).catch((e) => rootLog.child('judge').warn('Plugin dispatch failed', { event: 'judge.score_recorded', err: String(e) }))
          } catch (e) {
            rootLog.child('judge').warn('Plugin dispatch failed (sync)', { event: 'judge.score_recorded', err: String(e) })
          }

          // V5.3 §2.7 (M-cross-cutting): MUST scope by project_id and stage
          // so two projects sharing a version string don't corrupt each other's
          // running averages.
          // ADR 0089: score the immutable row that served the report (the id
          // since 20261202210000; the version string for older reports). The
          // judge's own stage is never scored.
          if (report.stage1_prompt_version) {
            recordPromptResult(db!, report.id, report.stage1_prompt_version, compositeScore, {
              projectId: project.id,
              stage: 'stage1',
              promptVersionId: report.stage1_prompt_version_id ?? null,
            }).catch(e => rootLog.child('judge').error('recordPromptResult stage1 failed', { err: String(e) }))
          }
          if (report.stage2_prompt_version) {
            recordPromptResult(db!, report.id, report.stage2_prompt_version, compositeScore, {
              projectId: project.id,
              stage: 'stage2',
              promptVersionId: report.stage2_prompt_version_id ?? null,
            }).catch(e => rootLog.child('judge').error('recordPromptResult stage2 failed', { err: String(e) }))
          }

          totalEvaluated++
          span.end({ model: usedJudgeModel, fallback: judgeFallbackUsed, latencyMs: Date.now() - start, score: compositeScore, inputTokens: usage?.promptTokens, outputTokens: usage?.completionTokens })
        } catch (err) {
          if (isLlmBudgetExceeded(err)) {
            if (!budgetExceeded) {
              budgetExceeded = true
              rootLog.child('judge').warn('judge skipped: project is over its monthly AI budget', {
                projectId: project.id,
                err: err instanceof Error ? err.message : String(err),
              })
            }
            span.end({ error: 'llm_budget_exceeded' })
            return
          }
          // AI SDK wraps provider errors in AI_APICallError — pull the raw
          // response body / status when available so the operator can see
          // "model not found" vs "rate limit" vs "invalid key" at a glance.
          //
          // Sentry MUSHI-MUSHI-SERVER-9 follow-up (2026-04-24): when the
          // SERVER-9 root cause was the Opus-4.7 400, this catch also caught
          // `AI_NoObjectGeneratedError` (raw-text path) but stringified it as
          // just "No object generated: response did not match schema." with
          // no payload — making the second-order fix invisible. AI SDK
          // exposes the offending text on `err.text` and the Zod issues on
          // `err.cause` (`ZodError.issues`). Surface both, capped, so the
          // operator can tell "Sonnet returned the wrong enum value" apart
          // from "model returned plain prose, not a tool_use" without
          // re-running judge with debug instrumentation.
          const e = err as {
            responseBody?: string
            statusCode?: number
            cause?: unknown
            message?: string
            name?: string
            text?: string
          }
          let extra = ''
          if (e.name === 'AI_NoObjectGeneratedError' || e.message?.startsWith('No object generated')) {
            const cause = e.cause as
              | { issues?: Array<{ path?: unknown[]; message?: string; code?: string }>; message?: string; name?: string }
              | undefined
            const issuesArr = cause?.issues
            const issuesStr = issuesArr
              ? issuesArr
                  .map(i => `${(i.path ?? []).join('.') || '<root>'}:${i.code ?? ''}:${i.message ?? ''}`)
                  .join(' | ')
                  .slice(0, 400)
              : `<no .issues> causeName=${cause?.name ?? 'na'} causeMsg=${(cause?.message ?? '').slice(0, 200)}`
            const rawText = e.text?.slice(0, 600)
            extra = ` | issues=${issuesStr} | text=${rawText ?? '<none>'}`
          }
          const detail = e.responseBody?.slice(0, 300) ?? e.message ?? String(err)
          const errMsg = `${e.statusCode ? `[${e.statusCode}] ` : ''}${detail}${extra}`.slice(0, 1500)
          rootLog.child('judge').error('Failed to evaluate report', { reportId: report.id, err: errMsg })
          evalErrors.push({ reportId: report.id, err: errMsg })
          span.end({ error: errMsg })
        }
      })

      // Drift detection: the project-wide weekly score, as before.
      const { data: drift } = await db!.rpc('weekly_judge_scores', {
        p_project_id: project.id,
        p_weeks: 3,
      })

      if (drift && drift.length >= 2) {
        const [current, previous] = drift
        if (previous.avg_score > 0) {
          const dropPct = ((previous.avg_score - current.avg_score) / previous.avg_score) * 100
          if (dropPct > 10) {
            const alert = `Classification drift alert for ${project.name}: score dropped ${dropPct.toFixed(1)}% (${previous.avg_score.toFixed(2)} → ${current.avg_score.toFixed(2)})`
            driftAlerts.push(alert)

            if (settings.slack_webhook_url) {
              await sendSlackNotification(settings.slack_webhook_url, {
                text: `⚠️ ${escapeMrkdwn(alert)}`,
              }).catch(e => rootLog.child('judge').error('Slack drift alert failed', { err: String(e) }))
            }
          }
        }
      }

      // ADR 0089: drift per (stage, prompt version, model), so a model change
      // or one prompt version going bad is named, not averaged away.
      const { data: versionWeeks, error: versionWeeksError } = await db!.rpc('weekly_prompt_scores', {
        p_project_id: project.id,
        p_weeks: 3,
      })
      if (versionWeeksError) {
        rootLog.child('judge').warn('weekly_prompt_scores failed', { projectId: project.id, err: versionWeeksError.message })
      } else {
        for (const a of promptDriftAlerts((versionWeeks ?? []) as WeeklyPromptScore[])) {
          const alert = `${project.name}: ${a.message}`
          driftAlerts.push(alert)
          if (settings.slack_webhook_url) {
            await sendSlackNotification(settings.slack_webhook_url, {
              text: `⚠️ Prompt drift. ${escapeMrkdwn(alert)} Open the Judge page to compare versions.`,
            }).catch(e => rootLog.child('judge').error('Slack prompt drift alert failed', { err: String(e) }))
          }
        }
      }

      // ADR 0089: no automatic promotion. A candidate that clears the lift
      // rule gets a "ready to promote" proposal; a named owner or admin
      // promotes it in Prompt Lab after a golden-set check. The judge stage
      // is never in this loop: it would be graded by its own verdicts.
      for (const stage of JUDGED_STAGES) {
        try {
          await fileProposalIfReady(db!, project.id, stage)
        } catch (e) {
          rootLog.child('judge').error('Promotion proposal check failed', { projectId: project.id, stage, err: String(e) })
        }
      }

      trace.end()
    }

    // ADR 0134: refit how often fixes for each kind of report shipped. Global, so only on the full
    // nightly run; it records its own cron_runs row and never throws into this one.
    if (!projectId) await refreshFixOutcomeStrata(db!, trigger)

    const empty = totalEvaluated === 0
      ? judgeEmptyResult({ projectsChecked: projects.length, judgeEnabledProjects, eligibleReports })
      : null

    await cronRun.finish({
      rowsAffected: totalEvaluated,
      metadata: {
        ...(empty ? { reason: empty.reason } : {}),
        driftAlerts,
        projectsChecked: projects.length,
        // Trim to first few — we only need a fingerprint, not 50 copies of the
        // same error.
        evalErrors: evalErrors.slice(0, 3),
        evalErrorCount: evalErrors.length,
      },
    })

    return new Response(JSON.stringify({
      ok: true,
      data: { totalEvaluated, driftAlerts, ...(empty ? empty : {}) },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  } catch (err) {
    rootLog.child('judge-batch').fatal('Unhandled error', { err: String(err) })
    try {
      if (cronRun) {
        await cronRun.fail(err)
      } else if (db) {
        // startCronRun never produced a handle (e.g. failed before running) —
        // record a synthetic failed row so the admin console still sees it.
        await db.from('cron_runs').insert({
          job_name: 'judge-batch',
          trigger: 'http',
          finished_at: new Date().toISOString(),
          status: 'error',
          error_message: String(err),
        })
      }
    } catch { /* best-effort */ }
    // Never echo the raw error to the client (js/stack-trace-exposure). The
    // full error is logged above and recorded on cron_runs.
    return safeErrorResponse()
  }
}))
