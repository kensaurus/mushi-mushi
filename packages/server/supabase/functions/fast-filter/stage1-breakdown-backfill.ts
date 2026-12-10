/**
 * FILE: packages/server/supabase/functions/fast-filter/stage1-breakdown-backfill.ts
 * PURPOSE: fast-filter's `stage1_breakdown_backfill` mode (P0-1 of the 2026-12-09 review). For
 *          the last 7 days' reports with no breakdown, asks the app's Stage 1 model for the
 *          provisional breakdown with live Stage 1's own input, the report itself
 *          (stage1-input.ts, review r3 P0-1, 2026-12-10), and writes only the breakdown, the way
 *          fast-filter does for a new report (source `stage1`, at most E1, only while the report
 *          still has none). The quick sort's category, severity and extract stay as they are.
 *          Nothing else of fast-filter runs: no Slack, points, dedup or Stage 2.
 *
 *          `redo: true` reads the first reads the extract-only backfill wrote again, from the
 *          body, over the last 30 days (rules: _shared/stage1-breakdown-backfill.ts). A redo
 *          that lands on mis, reg or dup does not force Stage 2 as the live path does
 *          (firstReadNeedsCheck); `changed` counts the first reads whose code moved.
 *          `redoDead: true` (review r7 S4) reads every stored `dead` first read again the same way,
 *          so border rule R1 (refuseDeadWithWorkaround) is checked on it.
 *
 *          Service role only (fast-filter checks it first). Rules and sizes:
 *          _shared/stage1-breakdown-backfill.ts. Driver: scripts/backfill-stage1-breakdowns.mjs,
 *          or one call from SQL:
 *            select mushi.cron_http_post('fast-filter',
 *              '{"mode":"stage1_breakdown_backfill","limit":25}'::jsonb, 150000);
 *            select mushi.cron_http_post('fast-filter',
 *              '{"mode":"stage1_breakdown_backfill","redo":true,"limit":25}'::jsonb, 150000);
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
import { checkFindingExperienceColumns, experienceFlagOn, stage1ExperienceColumns, writeExperience, type ExperienceTarget } from '../_shared/experience-writeback.ts'
import { CHECK_RULE_SOURCES, isEbCode } from '../_shared/experience-breakdown.ts'
import { buildStage1Input } from './stage1-input.ts'
import {
  STAGE1_BACKFILL_COLUMNS,
  STAGE1_BACKFILL_CONCURRENCY,
  STAGE1_BACKFILL_FUNCTION,
  STAGE1_BACKFILL_RULE_LIMIT,
  STAGE1_EXTRACT_BACKFILL_FUNCTION,
  stage1BackfillSkip,
  stage1RedoDeadSkip,
  stage1RedoSkip,
  type Stage1BackfillRequest,
  type Stage1BackfillResult,
  type Stage1BackfillRow,
} from '../_shared/stage1-breakdown-backfill.ts'

type Warn = (msg: string, meta?: Record<string, unknown>) => void

type Answer = { object: unknown; usage: { promptTokens?: number; completionTokens?: number } }

/** One live Stage 1 answer (the breakdown is read from it), through the app's own Stage 1 model and keys. */
async function askFirstRead(
  db: SupabaseClient,
  projectId: string,
  reportId: string,
  stage1Model: unknown,
  input: { system: string; user: string; schema: Awaited<ReturnType<typeof buildStage1Input>>['schema']; promptVersion: string | null },
): Promise<unknown> {
  const { system, user, schema } = input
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
          { role: 'system' as const, content: system },
          { role: 'user' as const, content: user },
        ]
        if (choice.messagesApi || key.model) {
          return out(await claudeGenerateObject({ apiKey: key.key, model: key.model ?? choice.model, schema, effort: 'low', messages }))
        }
        return out(await generateObject({ model: createAnthropic({ apiKey: key.key })(choice.model), schema, messages }))
      },
      async (key) => {
        keySource = key.source
        const openai = openAiProvider({ apiKey: key.key, ...(key.baseUrl ? { baseURL: key.baseUrl } : {}) })
        return out(await generateObject({
          model: openai(key.model ?? STAGE1_FALLBACK, { structuredOutputs: false }),
          schema,
          system,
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
      promptVersion: input.promptVersion,
    })
    return routed.result.object ?? null
  } catch (e) {
    const msg = String(e instanceof Error ? e.message : e).slice(0, 300)
    await logLlmInvocation(db, {
      projectId, reportId, functionName: STAGE1_BACKFILL_FUNCTION, stage: 'stage1',
      primaryModel: choice.model, usedModel: choice.model, fallbackUsed: false,
      status: 'error', errorMessage: msg, latencyMs: Date.now() - started, promptVersion: input.promptVersion,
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
    // Under a legal hold: no AI (restricted-reports.ts). The skip rules check it again.
    .is('restricted_at', null)
    .neq('status', 'dismissed')
    // Stage 1 ran on it (a heuristic run is skipped by the rules: no model).
    .not('stage1_model', 'is', null)
  // A redo: first reads not marked as read from the body (stage1RedoSkip checks the provenance).
  // A dead redo (review r7 S4): every first read that still names dead, so R1 is checked on it.
  q = req.redoDead
    ? q.eq('experience->>source', 'stage1').eq('eb_primary', 'dead')
    : req.redo
    ? q.eq('experience->>source', 'stage1').or('experience->>first_read_input.is.null,experience->>first_read_input.eq.extract')
    : q.is('eb_primary', null)
  if (req.projectId) q = q.eq('project_id', req.projectId)
  if (req.before) q = q.lt('created_at', req.before)
  const { data, error } = await q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(req.limit)
  if (error) throw new Error(`Backfill read failed: ${error.message}`)
  const rows = (data ?? []) as unknown as Array<Stage1BackfillRow & ExperienceTarget>

  const out: Stage1BackfillResult = { dryRun: req.dryRun, redo: req.redo, scanned: rows.length, written: 0, changed: 0, noCode: 0, failed: 0, skipped: {}, nextBefore: null, ruleWritten: 0 }
  // A redo's provenance: which of these reports the extract-only backfill answered.
  const extractRead = req.redo ? await extractReadIds(db, rows.map((r) => r.id)) : new Set<string>()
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
      const why = req.redoDead
        ? stage1RedoDeadSkip(row, HEURISTIC_STAGE1_MODEL)
        : req.redo ? stage1RedoSkip(row, HEURISTIC_STAGE1_MODEL, extractRead.has(row.id)) : stage1BackfillSkip(row, HEURISTIC_STAGE1_MODEL)
      if (why) { skip(why); continue }
      if (!(await flagOn(row.project_id))) { skip('flag_off'); continue }
      if (req.dryRun) { out.written++; continue }
      try {
        // Live Stage 1's own input: the scrubbed report, the native playbook, the reporter's choice.
        const input = await buildStage1Input(db, row.project_id, reportForModel(row), { breakdown: true, reporterFeeling: row.reporter_feeling })
        const object = await askFirstRead(db, row.project_id, row.id, await stage1ModelOf(row.project_id), {
          system: input.systemPrompt,
          user: input.userPrompt,
          schema: input.schema,
          promptVersion: input.promptSelection.promptVersion,
        })
        // Only the breakdown is written; the intent comes from this answer's action and expected
        // result, as on the live path. Category, severity and the stored extract are left alone.
        const cols = stage1ExperienceColumns(object, row)
        if (!cols) { out.noCode++; continue }
        const previous = isEbCode(row.eb_primary) ? row.eb_primary : null
        const rewrite = req.redo || req.redoDead
        const landed = rewrite && previous
          ? await writeExperience(db, row.id, cols, warn, { onlyIfFirstRead: previous })
          : await writeExperience(db, row.id, cols, warn, { onlyIfEmpty: true })
        if (landed) {
          out.written++
          if (rewrite && cols.eb_primary !== previous) out.changed++
        } else out.failed++
      } catch (e) {
        out.failed++
        warn('Backfill breakdown failed', { reportId: row.id, err: String(e instanceof Error ? e.message : e).slice(0, 200) })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(STAGE1_BACKFILL_CONCURRENCY, Math.max(1, rows.length)) }, worker))
  // A full page means more may wait behind it; a short one read the end of the window.
  out.nextBefore = rows.length === req.limit ? rows[rows.length - 1]!.created_at : null
  // Check findings: `none` by fixed rule, no model, on the first call of a backfill run only.
  if (!req.before && !req.redo && !req.redoDead) out.ruleWritten = await stampCheckFindings(db, req, since, flagOn, warn)
  return out
}

/** The reports among `ids` the extract-only backfill answered (a success line in llm_invocations). */
async function extractReadIds(db: SupabaseClient, ids: readonly string[]): Promise<Set<string>> {
  if (!ids.length) return new Set()
  const { data, error } = await db
    .from('llm_invocations')
    .select('report_id')
    .in('report_id', [...ids])
    .eq('function_name', STAGE1_EXTRACT_BACKFILL_FUNCTION)
    .eq('status', 'success')
  // Unread provenance fails the call before any model runs: a guess could redo live reads.
  if (error) throw new Error(`Backfill provenance read failed: ${error.message}`)
  return new Set(((data ?? []) as Array<{ report_id: string | null }>).flatMap((r) => (r.report_id ? [r.report_id] : [])))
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
