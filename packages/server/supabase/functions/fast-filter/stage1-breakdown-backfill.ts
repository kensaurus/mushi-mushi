/**
 * FILE: packages/server/supabase/functions/fast-filter/stage1-breakdown-backfill.ts
 * PURPOSE: fast-filter's `stage1_breakdown_backfill` mode (P0-1 of the 2026-12-09 review). For
 *          the last 7 days' reports with no breakdown, asks the app's Stage 1 model for the
 *          provisional breakdown from the extract Stage 1 already stored, and writes it the way
 *          fast-filter does for a new report (source `stage1`, at most E1, only while the report
 *          still has none). Nothing else of fast-filter runs: no Slack, points, dedup or Stage 2.
 *
 *          Service role only (fast-filter checks it first). Rules and sizes:
 *          _shared/stage1-breakdown-backfill.ts. Driver: scripts/backfill-stage1-breakdowns.mjs,
 *          or one call from SQL:
 *            select mushi.cron_http_post('fast-filter',
 *              '{"mode":"stage1_breakdown_backfill","limit":25}'::jsonb);
 *          (the answer lands in net._http_response; pass its nextBefore as `before` next time).
 */

import { generateObject } from 'npm:ai@4'
import { createAnthropic } from 'npm:@ai-sdk/anthropic@1'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { openAiProvider } from '../_shared/openai-compat.ts'
import { withAnthropicOrOpenAi } from '../_shared/llm-failover.ts'
import { claudeGenerateObject } from '../_shared/claude-messages.ts'
import { STAGE1_FALLBACK } from '../_shared/models.ts'
import { resolveStage1Model } from '../_shared/project-models.ts'
import { logLlmInvocation } from '../_shared/telemetry.ts'
import { HEURISTIC_STAGE1_MODEL } from '../_shared/stage1-heuristic.ts'
import { reportForModel } from '../_shared/report-for-model.ts'
import { buildStage1BreakdownUserPrompt, stage1BreakdownSchema, STAGE1_BREAKDOWN_SYSTEM } from '../_shared/stage1-prompt.ts'
import { checkFindingExperienceColumns, experienceFlagOn, stage1ExperienceColumns, writeExperience, type ExperienceTarget } from '../_shared/experience-writeback.ts'
import { CHECK_RULE_SOURCES } from '../_shared/experience-breakdown.ts'
import {
  STAGE1_BACKFILL_COLUMNS,
  STAGE1_BACKFILL_CONCURRENCY,
  STAGE1_BACKFILL_FUNCTION,
  STAGE1_BACKFILL_RULE_LIMIT,
  stage1BackfillSkip,
  type Stage1BackfillRequest,
  type Stage1BackfillResult,
  type Stage1BackfillRow,
} from '../_shared/stage1-breakdown-backfill.ts'

type Warn = (msg: string, meta?: Record<string, unknown>) => void

type Answer = { object: unknown; usage: { promptTokens?: number; completionTokens?: number } }

/** One breakdown from a stored extract, through the app's own Stage 1 model and keys. */
async function askBreakdown(db: SupabaseClient, projectId: string, reportId: string, stage1Model: unknown, user: string): Promise<unknown> {
  const choice = resolveStage1Model(stage1Model as string | null | undefined)
  const started = Date.now()
  let keySource: 'byok' | 'env' | null = null
  try {
    // One shape from every branch, so the router's type is one type.
    const out = (r: { object: unknown; usage?: unknown }): Answer => ({ object: r.object, usage: (r.usage ?? {}) as Answer['usage'] })
    const routed = await withAnthropicOrOpenAi<Answer>(
      db,
      projectId,
      async (key) => {
        keySource = key.source
        const messages = [
          { role: 'system' as const, content: STAGE1_BREAKDOWN_SYSTEM },
          { role: 'user' as const, content: user },
        ]
        if (choice.messagesApi || key.model) {
          return out(await claudeGenerateObject({ apiKey: key.key, model: key.model ?? choice.model, schema: stage1BreakdownSchema, effort: 'low', messages }))
        }
        return out(await generateObject({ model: createAnthropic({ apiKey: key.key })(choice.model), schema: stage1BreakdownSchema, messages }))
      },
      async (key) => {
        keySource = key.source
        const openai = openAiProvider({ apiKey: key.key, ...(key.baseUrl ? { baseURL: key.baseUrl } : {}) })
        return out(await generateObject({
          model: openai(key.model ?? STAGE1_FALLBACK, { structuredOutputs: false }),
          schema: stage1BreakdownSchema,
          system: STAGE1_BREAKDOWN_SYSTEM,
          prompt: user,
        }))
      },
      { feature: 'fast-filter', tier: 'fast' },
    )
    const usage = routed.result.usage
    await logLlmInvocation(db, {
      projectId, reportId, functionName: STAGE1_BACKFILL_FUNCTION, stage: 'stage1',
      primaryModel: choice.model, usedModel: routed.model ?? (routed.usedProvider === 'anthropic' ? choice.model : STAGE1_FALLBACK),
      fallbackUsed: routed.fallbackUsed, status: 'success', latencyMs: Date.now() - started,
      inputTokens: usage.promptTokens ?? null, outputTokens: usage.completionTokens ?? null, keySource: keySource ?? 'env',
    })
    return routed.result.object ?? null
  } catch (e) {
    const msg = String(e instanceof Error ? e.message : e).slice(0, 300)
    await logLlmInvocation(db, {
      projectId, reportId, functionName: STAGE1_BACKFILL_FUNCTION, stage: 'stage1',
      primaryModel: choice.model, usedModel: choice.model, fallbackUsed: false,
      status: 'error', errorMessage: msg, latencyMs: Date.now() - started,
    }).catch(() => {})
    throw e
  }
}

export async function runStage1BreakdownBackfill(db: SupabaseClient, req: Stage1BackfillRequest, warn: Warn): Promise<Stage1BackfillResult> {
  const since = new Date(Date.now() - req.days * 86_400_000).toISOString()
  let q = db
    .from('reports')
    .select(STAGE1_BACKFILL_COLUMNS)
    .gte('created_at', since)
    .is('eb_primary', null)
    // Under a legal hold: no AI (restricted-reports.ts). stage1BackfillSkip checks it again.
    .is('restricted_at', null)
    .neq('status', 'dismissed')
    .not('extracted_symptoms', 'is', null)
  if (req.projectId) q = q.eq('project_id', req.projectId)
  if (req.before) q = q.lt('created_at', req.before)
  const { data, error } = await q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(req.limit)
  if (error) throw new Error(`Backfill read failed: ${error.message}`)
  const rows = (data ?? []) as unknown as Array<Stage1BackfillRow & ExperienceTarget>

  const out: Stage1BackfillResult = { dryRun: req.dryRun, scanned: rows.length, written: 0, noCode: 0, failed: 0, skipped: {}, nextBefore: null, ruleWritten: 0 }
  const skip = (why: keyof Stage1BackfillResult['skipped']) => {
    out.skipped[why] = (out.skipped[why] ?? 0) + 1
  }
  const flags = new Map<string, Promise<boolean>>()
  const settings = new Map<string, Promise<unknown>>()
  const flagOn = (pid: string) => {
    if (!flags.has(pid)) flags.set(pid, experienceFlagOn(db, pid))
    return flags.get(pid)!
  }
  const stage1ModelOf = (pid: string) => {
    if (!settings.has(pid)) {
      settings.set(pid, Promise.resolve(db.from('project_settings').select('stage1_model').eq('project_id', pid).maybeSingle())
        .then((r) => (r.data as { stage1_model?: unknown } | null)?.stage1_model ?? null)
        .catch(() => null))
    }
    return settings.get(pid)!
  }

  let next = 0
  const worker = async () => {
    while (next < rows.length) {
      const row = rows[next++]!
      const why = stage1BackfillSkip(row, HEURISTIC_STAGE1_MODEL)
      if (why) { skip(why); continue }
      if (!(await flagOn(row.project_id))) { skip('flag_off'); continue }
      // The extract goes through the same scrub as every report-derived text sent to a model.
      const scrubbed = reportForModel({ extracted_symptoms: row.extracted_symptoms })
      const user = buildStage1BreakdownUserPrompt(scrubbed.extracted_symptoms, row.reporter_feeling)
      if (!user) { skip('no_extract'); continue }
      if (req.dryRun) { out.written++; continue }
      try {
        const object = await askBreakdown(db, row.project_id, row.id, await stage1ModelOf(row.project_id), user)
        // The breakdown-only answer has no action or expected result: the intent comes from the extract.
        const cols = stage1ExperienceColumns(object, row, row.extracted_symptoms)
        if (!cols) { out.noCode++; continue }
        if (await writeExperience(db, row.id, cols, warn, { onlyIfEmpty: true })) out.written++
        else out.failed++
      } catch (e) {
        out.failed++
        warn('Backfill breakdown failed', { reportId: row.id, err: String(e instanceof Error ? e.message : e).slice(0, 200) })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(STAGE1_BACKFILL_CONCURRENCY, Math.max(1, rows.length)) }, worker))
  // A full page means more may wait behind it; a short one read the end of the window.
  out.nextBefore = rows.length === req.limit ? rows[rows.length - 1]!.created_at : null
  // Check findings: `none` by fixed rule, no model, on the first call of a run only.
  if (!req.before) out.ruleWritten = await stampCheckFindings(db, req, since, flagOn, warn)
  return out
}

/**
 * The window's check findings (CHECK_RULE_SOURCES) with no breakdown, stamped `none` with the same
 * only-if-empty write the filing paths use. Returns how many were written (dry run: would be).
 */
async function stampCheckFindings(
  db: SupabaseClient,
  req: Stage1BackfillRequest,
  since: string,
  flagOn: (pid: string) => Promise<boolean>,
  warn: Warn,
): Promise<number> {
  let q = db
    .from('reports')
    .select('id, project_id, source')
    .gte('created_at', since)
    .is('eb_primary', null)
    .neq('status', 'dismissed')
    .in('source', [...CHECK_RULE_SOURCES])
  if (req.projectId) q = q.eq('project_id', req.projectId)
  const { data, error } = await q.order('created_at', { ascending: false }).limit(STAGE1_BACKFILL_RULE_LIMIT)
  if (error) {
    warn('Backfill check findings not read', { err: error.message })
    return 0
  }
  let written = 0
  for (const row of (data ?? []) as Array<{ id: string; project_id: string; source: string | null }>) {
    if (!(await flagOn(row.project_id))) continue
    const cols = checkFindingExperienceColumns(row)
    if (!cols) continue
    if (req.dryRun) written++
    else if (await writeExperience(db, row.id, cols, warn, { onlyIfEmpty: true })) written++
  }
  return written
}
