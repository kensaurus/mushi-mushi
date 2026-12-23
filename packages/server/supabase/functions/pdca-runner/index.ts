/**
 * pdca-runner — Supabase Edge Function that picks queued PDCA runs and
 * executes the Producer/Critic loop defined in packages/agents/src/pdca.ts.
 *
 * Phase 3b of the closed-loop evolution plan.
 *
 * Trigger: cron picks queued runs + manual trigger via POST.
 * POST body (manual): { run_id: string }
 * POST body (TDD improve): { mode: 'qa_story_improve', story_id?, project_id? }: one test, or one
 *   project's. `all_projects: true` is the schedule's; a body that names nothing is refused.
 *
 * A2A: publishes run-started and run-finished events via a2a-push-notify
 * so external agents (Cursor Cloud, Devin) can subscribe to progress.
 */

import { openAiProvider } from '../_shared/openai-compat.ts'
import { generateText, generateObject } from 'npm:ai@4'
import { z } from 'npm:zod@3'
import { getServiceClient } from '../_shared/db.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { log } from '../_shared/logger.ts'
import { safeFetch } from '../_shared/inventory-guards.ts'
import { withAnthropicOrOpenAi } from '../_shared/llm-failover.ts'
import { sendBotMessage, sendSlackText } from '../_shared/slack.ts'
import { createTrace } from '../_shared/observability.ts'
import { tagLangfuseTrace } from '../_shared/sentry.ts'
import { claudeGenerateObject, claudeGenerateText } from '../_shared/claude-messages.ts'
import { priceLlmCall } from '../_shared/llm-cost.ts'
import { withLlmUsage } from '../_shared/llm-usage.ts'
import { OPENAI_PRIMARY } from '../_shared/models.ts'
import { PDCA_DEFAULT_MODEL, resolvePdcaModel } from '../_shared/pdca-models.ts'
import { improveScope, type ImproveScope } from '../_shared/story-improve.ts'
import { criticPersonaBrief, personaFromRow, type PersonaRow } from '../_shared/personas.ts'

declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): void
  env: { get(name: string): string | undefined }
}

const rubricSchema = z.object({
  overall_score: z.number().min(0).max(1),
  dimensions: z.record(z.number().min(0).max(1)),
  critique_text: z.string().max(2000),
  top_issues: z.array(z.string()).max(5),
})

// ── QA Story PDCA Improver ────────────────────────────────────────────────
// Analyzes recent failed qa_story_runs and proposes improved test scripts.

const IMPROVE_SYSTEM = `You are a senior test engineer improving a failing Playwright test.

You receive:
- The original Playwright TypeScript test script
- A failure summary (assertion errors, error messages, console logs)

Produce an improved version of the test that:
1. Fixes the identified failures (wrong selectors, timing issues, flow changes)
2. Adds more resilient waits or retry logic where needed
3. Keeps the same user story coverage but makes assertions more robust
4. Stays in TypeScript using @playwright/test

Return ONLY the improved TypeScript test script, no explanation.`

const improveSchema = z.object({
  improved_script: z.string().describe('The full improved Playwright TypeScript test'),
  change_summary: z.string().max(500).describe('Brief description of what was changed and why'),
  confidence: z.number().min(0).max(1).describe('Confidence this will fix the failures (0-1)'),
})

// Same patterns the test-gen path uses — block LLM-emitted credentials from
// landing in an auto-approved (and for automation_mode='auto', auto-enabled)
// script that would then run unattended.
const SECRET_PATTERNS = [
  /sk-(ant-|or-|proj-|live-)?[a-zA-Z0-9_-]{20,}/,
  /ghp_[a-zA-Z0-9]{36}/,
  /AIza[a-zA-Z0-9_-]{35}/,
  /AKIA[A-Z0-9]{16}/,
]
function hasSecret(s: string): boolean { return SECRET_PATTERNS.some((p) => p.test(s)) }

/** The QA-story improver has no per-run model choice: the current Sonnet. */
const IMPROVE_MODEL = PDCA_DEFAULT_MODEL

async function runQaStoryImprover(
  db: ReturnType<typeof getServiceClient>,
  scope: ImproveScope,
): Promise<Response> {
  const MAX_PER_RUN = 5

  // Only consider failures from the last 24h so the cron doesn't keep
  // improving stories off stale, long-resolved runs (wasted LLM spend/noise).
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()

  // Find failed qa_stories with recent runs (last 24h) whose automation_mode allows PDCA
  let q = db
    .from('qa_stories')
    .select('id, project_id, name, prompt, script, automation_mode, pdca_iteration, origin_story_node_id')
    .in('automation_mode', ['auto', 'review'])
    .not('script', 'is', null)
    .eq('source', 'test_gen_from_story')
    .order('updated_at', { ascending: true })
    .limit(MAX_PER_RUN)

  if (scope.projectId) q = q.eq('project_id', scope.projectId)
  if (scope.storyId) q = q.eq('id', scope.storyId)

  const { data: stories, error: storiesError } = await q
  if (storiesError) {
    log.error('reading the stories to improve failed', { scope: 'pdca-runner', err: storiesError.message })
    return new Response(JSON.stringify({ ok: false, error: 'Could not read the tests to improve' }), {
      status: 500, headers: { 'content-type': 'application/json' },
    })
  }
  if (!stories || stories.length === 0) {
    return new Response(JSON.stringify({ ok: true, message: 'no stories to improve', improved: 0, ...(scope.storyId ? { reason: 'not_eligible' } : {}) }), {
      headers: { 'content-type': 'application/json' },
    })
  }

  let improved = 0
  let failed = 0
  // For a run that names one story: why it kept no new version, or how the new one is approved.
  let reason: string | null = null
  let approval: string | null = null
  for (const story of stories) {
    // Get last 3 failed runs for this story within the 24h window
    const { data: failedRuns } = await db
      .from('qa_story_runs')
      .select('status, error_message, summary, assertion_failures')
      .eq('story_id', story.id as string)
      .in('status', ['failed', 'error'])
      .gte('started_at', since24h)
      .order('started_at', { ascending: false })
      .limit(3)

    if (!failedRuns || failedRuns.length === 0) {
      reason = 'no_recent_failure'
      continue
    }

    // Idempotency: the selector only ever picks the original
    // (source='test_gen_from_story') parent and its updated_at is not bumped
    // by inserting a child, so without this guard every cron tick (every 6h)
    // would clone the same still-failing parent again → unbounded duplicate
    // qa_stories. Improve a given parent at most once; a human can re-trigger
    // by deleting the prior pdca child if a fresh attempt is wanted.
    const { count: existingChildren } = await db
      .from('qa_stories')
      .select('id', { count: 'exact', head: true })
      .eq('parent_story_id', story.id as string)
      .eq('source', 'pdca')
    if ((existingChildren ?? 0) > 0) {
      reason = 'already_improved'
      continue
    }

    const failureSummary = failedRuns
      .map((r, i) => {
        const failures = (r.assertion_failures as Array<{ step?: string; expected?: string; actual?: string }> | null)?.map(f =>
          `  - ${f.step ?? 'unknown step'}: expected ${f.expected ?? '?'}, got ${f.actual ?? '?'}`
        ).join('\n') ?? ''
        return `Run ${i + 1} (${r.status}):\n  Error: ${r.error_message ?? r.summary ?? 'unknown'}\n${failures}`
      })
      .join('\n\n')

    try {
      const trace = createTrace('pdca-runner', {
        projectId: story.project_id as string,
        storyId: story.id as string,
        mode: 'qa_story_improve',
      })
      tagLangfuseTrace(trace.id)
      const llmSpan = trace.span('improve-script')
      const improveUsage = {
        functionName: 'pdca-runner',
        stage: 'qa-story-improve',
        projectId: story.project_id as string,
        primaryModel: IMPROVE_MODEL,
        langfuseTraceId: trace.id,
      }

      const { result } = await withAnthropicOrOpenAi(
        db,
        story.project_id as string,
        async (anthropicKey) => {
          // claude-messages, not AI SDK v4: Sonnet 5.5 rejects the
          // temperature + forced tool_choice that generateObject sends. The
          // default max_tokens leaves room for adaptive thinking.
          const { object } = await withLlmUsage(db, { ...improveUsage, model: anthropicKey.model ?? IMPROVE_MODEL, keySource: anthropicKey.source }, () => claudeGenerateObject({
            apiKey: anthropicKey.key,
            model: anthropicKey.model ?? IMPROVE_MODEL,
            system: IMPROVE_SYSTEM,
            schema: improveSchema,
            prompt: `ORIGINAL TEST:\n\`\`\`typescript\n${(story.script as string).slice(0, 4000)}\n\`\`\`\n\nRECENT FAILURES:\n${failureSummary}`,
          }))
          return object
        },
        async (openaiKey) => {
          const { object } = await withLlmUsage(db, { ...improveUsage, model: openaiKey.model ?? OPENAI_PRIMARY, keySource: openaiKey.source }, () => generateObject({
            model: openAiProvider({ apiKey: openaiKey.key, baseURL: openaiKey.baseUrl })(openaiKey.model ?? OPENAI_PRIMARY, { structuredOutputs: false }),
            system: IMPROVE_SYSTEM,
            schema: improveSchema,
            prompt: `ORIGINAL TEST:\n\`\`\`typescript\n${(story.script as string).slice(0, 4000)}\n\`\`\`\n\nRECENT FAILURES:\n${failureSummary}`,
            maxTokens: 6000,
          }))
          return object
        },
        { feature: 'pdca-improve', tier: 'standard' },
      )

      if (result.confidence < 0.3) {
        reason = 'low_confidence'
        llmSpan.end({ model: IMPROVE_MODEL, error: reason })
        await trace.end()
        continue
      }

      // Never persist/enable an improved script that contains a credential.
      if (hasSecret(result.improved_script)) {
        reason = 'secret_detected'
        llmSpan.end({ model: IMPROVE_MODEL, error: reason })
        await trace.end()
        log.warn('improved script contained a secret — skipped', {
          scope: 'pdca-runner',
          storyId: story.id,
        })
        continue
      }

      llmSpan.end({ model: IMPROVE_MODEL })
      await trace.end()

      const automationMode = story.automation_mode as 'auto' | 'review' | 'approve'
      const approvalStatus = automationMode === 'auto' ? 'approved' : 'pending_review'

      const { error: insertError } = await db.from('qa_stories').insert({
        project_id: story.project_id,
        name: `${story.name as string} (PDCA v${(story.pdca_iteration as number) + 1})`,
        // Preserve the original natural-language prompt so future PDCA
        // iterations stay interpretable; don't overwrite it with the script.
        prompt: story.prompt,
        script: result.improved_script,
        script_lang: 'playwright-ts',
        browser_provider: 'local',
        source: 'pdca',
        approval_status: approvalStatus,
        automation_mode: automationMode,
        origin_story_node_id: story.origin_story_node_id,
        parent_story_id: story.id,
        pdca_iteration: (story.pdca_iteration as number) + 1,
        generation_model: IMPROVE_MODEL,
        enabled: approvalStatus === 'approved',
      })

      if (insertError) throw new Error(insertError.message)

      approval = approvalStatus
      improved++
    } catch (err) {
      // Non-fatal: continue to next story, but say so in the answer.
      failed++
      log.warn('improving a story failed', { scope: 'pdca-runner', storyId: story.id, err: String(err) })
    }
  }

  return new Response(
    JSON.stringify({ ok: true, message: `improved ${improved} stories`, improved, failed, ...(scope.storyId ? { reason, approval } : {}) }),
    { headers: { 'content-type': 'application/json' } },
  )
}

Deno.serve(
  withSentry(async (req: Request) => {
    if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 })

    const authErr = requireServiceRoleAuth(req)
    if (authErr) return authErr

    const db = getServiceClient()
    const body = await req.json().catch(() => ({}))

    // ── Phase 3: QA story PDCA auto-improve mode ──────────────────────────
    if (body.mode === 'qa_story_improve') {
      const scope = improveScope(body)
      if ('refused' in scope) {
        return new Response(JSON.stringify({ ok: false, error: scope.refused }), {
          status: 400, headers: { 'content-type': 'application/json' },
        })
      }
      return await runQaStoryImprover(db, scope)
    }

    let runId: string | null = body.run_id ?? null

    // If no run_id given, pick oldest queued run
    if (!runId) {
      const { data } = await db
        .from('pdca_runs')
        .select('id')
        .eq('status', 'queued')
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle()
      runId = data?.id as string ?? null
    }

    if (!runId) {
      return new Response(JSON.stringify({ ok: true, message: 'no queued runs' }), {
        headers: { 'content-type': 'application/json' },
      })
    }

    // Lock the run
    const { data: run, error: lockErr } = await db
      .from('pdca_runs')
      .update({ status: 'running', started_at: new Date().toISOString() })
      .eq('id', runId)
      .eq('status', 'queued')
      .select()
      .single()

    if (lockErr || !run) {
      return new Response(JSON.stringify({ ok: false, error: 'Run not found or already taken' }), {
        status: 409, headers: { 'content-type': 'application/json' },
      })
    }

    log.info('run.started', { scope: 'pdca-runner', runId })

    // Load persona
    const { data: personaData } = await db
      .from('agent_personas')
      .select('prompt')
      .eq('slug', run.persona as string)
      .maybeSingle()
    const rubricPrompt = personaData?.prompt as string ?? 'You are a UX expert. Evaluate the UI for usability, clarity, and visual hierarchy.'
    // The user the critic judges for (a project persona, ADR 0073): one short paragraph on top of the rubric.
    let personaPrompt = rubricPrompt
    if (run.project_persona_id) {
      const { data: up } = await db
        .from('project_personas')
        .select('id, project_id, name, preset, goal, locale, device, expertise, accessibility, patience_steps, cost_cap_usd, notes, created_at, updated_at')
        .eq('id', run.project_persona_id as string)
        .eq('project_id', run.project_id as string)
        .maybeSingle()
      if (up) personaPrompt = `${rubricPrompt}\n\n${criticPersonaBrief(personaFromRow(up as PersonaRow))}`
    }

    // Fetch initial page content
    let currentInput = ''
    try {
      const res = await safeFetch(run.target_url as string, { headers: { Accept: 'text/html' } }, { url: {} })
      currentInput = await res.text()
    } catch {
      currentInput = `<!-- Could not fetch ${run.target_url} -->`
    }

    // A stored run may name a retired or non-Claude model (older consoles
    // offered gpt-5.4, which this runner then sent to Anthropic).
    const primaryModel = resolvePdcaModel(run.primary_model as string | null)
    const judgeModel = resolvePdcaModel(run.judge_model as string | null)
    const goal = run.goal as string
    const targetScore = run.target_score as number
    const iterationsTarget = run.iterations_target as number

    let lastScore = -1
    let exitReason = 'max_iterations'
    let finalStatus = 'succeeded'
    const iterations: Array<{score: number; critique: string}> = []

    for (let i = 0; i < iterationsTarget; i++) {
      const iterStart = Date.now()
      try {
        // Producer — use multi-key failover
        const historyCtx = iterations.length > 0
          ? `\n\nPrevious critique:\n${iterations.at(-1)!.critique}`
          : ''

        let draft = ''
        const producerUsage = {
          functionName: 'pdca-runner',
          stage: 'producer',
          projectId: run.project_id as string,
          primaryModel,
        }
        const criticUsage = {
          functionName: 'pdca-runner',
          stage: 'critic',
          projectId: run.project_id as string,
          primaryModel: judgeModel,
        }
        const { result: producerResult } = await withAnthropicOrOpenAi(
          db,
          run.project_id as string,
          async (k) => {
            const { text } = await withLlmUsage(db, { ...producerUsage, model: k.model ?? primaryModel, keySource: k.source }, () => claudeGenerateText({
              apiKey: k.key,
              model: k.model ?? primaryModel,
              prompt: `You are a senior UI engineer.\nGoal: ${goal}${historyCtx}\n\nCurrent page:\n${currentInput.slice(0, 6000)}\n\nReturn only improved markup.`,
            }))
            return text.trim()
          },
          async (k) => {
            const openai = openAiProvider({ apiKey: k.key, ...(k.baseUrl ? { baseURL: k.baseUrl } : {}) })
            const { text } = await withLlmUsage(db, { ...producerUsage, model: k.model ?? OPENAI_PRIMARY, keySource: k.source }, () => generateText({
              model: openai(k.model ?? OPENAI_PRIMARY),
              prompt: `You are a senior UI engineer.\nGoal: ${goal}${historyCtx}\n\nCurrent page:\n${currentInput.slice(0, 6000)}\n\nReturn only improved markup.`,
              maxTokens: 3000,
            }))
            return text.trim()
          },
          { feature: 'pdca-producer', tier: 'standard' },
        )
        draft = producerResult

        // Critic — use multi-key failover
        let critiqueResult: z.infer<typeof rubricSchema>
        let costUsd: number | null = 0
        const { result: criticResult } = await withAnthropicOrOpenAi(
          db,
          run.project_id as string,
          async (k) => {
            const { object, usage } = await withLlmUsage(db, { ...criticUsage, model: k.model ?? judgeModel, keySource: k.source }, () => claudeGenerateObject({
              apiKey: k.key,
              model: k.model ?? judgeModel,
              schema: rubricSchema,
              prompt: `${personaPrompt}\n\nGoal: ${goal}\n\nPage:\n${draft.slice(0, 5000)}\n\nEvaluate critically.`,
            }))
            costUsd = (await priceLlmCall({ model: k.model ?? judgeModel, inputTokens: usage.promptTokens, outputTokens: usage.completionTokens })).costUsd
            return object
          },
          async (k) => {
            const openai = openAiProvider({ apiKey: k.key, ...(k.baseUrl ? { baseURL: k.baseUrl } : {}) })
            const { object, usage } = await withLlmUsage(db, { ...criticUsage, model: k.model ?? OPENAI_PRIMARY, keySource: k.source }, () => generateObject({
              model: openai(k.model ?? OPENAI_PRIMARY, { structuredOutputs: false }),
              schema: rubricSchema,
              prompt: `${personaPrompt}\n\nGoal: ${goal}\n\nPage:\n${draft.slice(0, 5000)}\n\nEvaluate critically.`,
            }))
            costUsd = (await priceLlmCall({ model: k.model ?? OPENAI_PRIMARY, inputTokens: usage.promptTokens, outputTokens: usage.completionTokens })).costUsd
            return object
          },
          { feature: 'pdca-critic', tier: 'standard' },
        )
        critiqueResult = criticResult

        // Persist iteration
        await db.from('pdca_iterations').insert({
          run_id: runId,
          iteration_n: i + 1,
          critique_text: critiqueResult.critique_text,
          score: critiqueResult.overall_score,
          score_breakdown: critiqueResult.dimensions,
          model_cost_usd: costUsd,
          ms_elapsed: Date.now() - iterStart,
        })

        // Update run progress
        await db.from('pdca_runs').update({ current_iteration: i + 1 }).eq('id', runId)

        // Spend is recorded per call in llm_invocations (withLlmUsage). The
        // legacy llm_cost_usd row here would count the critic call twice on
        // the Costs page and against the budget.

        iterations.push({ score: critiqueResult.overall_score, critique: critiqueResult.critique_text })

        // Monotonicity guard
        if (i > 1 && critiqueResult.overall_score < lastScore) {
          exitReason = 'monotonicity_guard'
          break
        }

        // Target reached
        if (critiqueResult.overall_score >= targetScore) {
          exitReason = 'target_reached'
          if (critiqueResult.overall_score > lastScore) currentInput = draft
          break
        }

        if (critiqueResult.overall_score > lastScore) currentInput = draft
        lastScore = critiqueResult.overall_score

      } catch (err) {
        log.error('iteration error', {
          scope: 'pdca-runner',
          iteration: i + 1,
          err: err instanceof Error ? err.message : String(err),
        })
        finalStatus = 'failed'
        exitReason = 'error'
        break
      }
    }

    const finalScore = iterations.at(-1)?.score ?? 0

    await db.from('pdca_runs').update({
      status: finalStatus,
      final_score: finalScore,
      finished_at: new Date().toISOString(),
    }).eq('id', runId)

    log.info('run.finished', { scope: 'pdca-runner', runId, finalScore, exitReason, status: finalStatus })

    // Slack notification for completed PDCA runs — non-fatal, no SLACK_BOT_TOKEN = silent.
    try {
      const projectId = run.project_id as string | null
      if (projectId) {
        const { data: ps } = await db
          .from('project_settings')
          .select('slack_channel_id, slack_webhook_url')
          .eq('project_id', projectId)
          .single()

        if (ps?.slack_channel_id || ps?.slack_webhook_url) {
          const scoreLabel = `${Math.round(finalScore * 100)}%`
          const statusEmoji = finalStatus === 'completed' ? '✅' : '⚠️'
          const text = `${statusEmoji} PDCA run finished — score: *${scoreLabel}*, exit: \`${exitReason}\`, status: \`${finalStatus}\``
          if (ps?.slack_channel_id) {
            await sendBotMessage({ channel: ps.slack_channel_id, text })
          } else if (ps?.slack_webhook_url) {
            await sendSlackText(ps.slack_webhook_url, text)
          }
        }
      }
    } catch { /* Slack notification is best-effort */ }

    return new Response(
      JSON.stringify({ ok: true, runId, finalScore, exitReason, status: finalStatus }),
      { headers: { 'content-type': 'application/json' } },
    )
  }),
)
