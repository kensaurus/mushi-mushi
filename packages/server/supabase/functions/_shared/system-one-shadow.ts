/**
 * FILE: packages/server/supabase/functions/_shared/system-one-shadow.ts
 * PURPOSE: Wires the System One shadow (system-one.ts) to the database, the keys and the spend
 *          log, for classify-report. Called after Stage 2 is stored, on waitUntil, so it never
 *          delays the diagnosis. Release flags ebt_v1 and ebt_sys1_shadow (ADR 0122).
 *
 *          Key: the app's own OpenRouter keys (own, organization, owner's universal) through
 *          resolveLlmKeys with ownOnly. Mushi's own OPENROUTER_API_KEY only for an operator's
 *          app, checked here and not only by the flag, so it still holds once the flag reaches
 *          everyone. The monthly budget and AI switches are enforced first.
 *
 *          Spend: one llm_invocations row per call (function classify-report, stage sys1), with
 *          OpenRouter's reported usage.cost as the cost. The hosted wallet is never debited: the
 *          shadow is Mushi's measurement and the person never sees its answer. llm_invocations has
 *          no provider column; the served model id (typesafe/…) and key_source say where it ran.
 *
 *          Store: report_experience_set_sys1 (migration 20261214200000), an atomic jsonb merge that
 *          sets only `experience.sys1`. Until that migration is applied the store fails, is logged
 *          and changes nothing.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { releaseFlagOn } from './rollout.ts'
import { enforceLlmBudget, markKeyUsed, projectOpenRouterPrivacy, resolveLlmKeys } from './byok.ts'
import { isOperatorProject } from './operator-gate.ts'
import { logLlmInvocation } from './telemetry.ts'
import { pickSys1Key, runSys1Shadow, SYS1_MODEL, type Sys1Key, type Sys1Outcome, type Sys1StateInput } from './system-one.ts'

type Warn = (msg: string, meta?: Record<string, unknown>) => void

async function resolveSys1Key(db: SupabaseClient, projectId: string): Promise<Sys1Key | null> {
  await enforceLlmBudget(db, projectId, 'openrouter')
  const own = (await resolveLlmKeys(db, projectId, 'openrouter', { ownOnly: true }))[0] ?? null
  const privacy = await projectOpenRouterPrivacy(db, projectId)
  return pickSys1Key({
    own,
    isOperator: own ? false : await isOperatorProject(db, projectId),
    envKey: Deno.env.get('OPENROUTER_API_KEY'),
    privacy,
  })
}

/** Ask Jev about one report and store its answer in experience.sys1. Never throws. */
export function sys1Shadow(
  db: SupabaseClient,
  ids: { projectId: string; reportId: string; langfuseTraceId?: string | null },
  input: Sys1StateInput,
  warn: Warn,
): Promise<Sys1Outcome> {
  const { projectId, reportId } = ids
  return runSys1Shadow(
    {
      isOperator: () => isOperatorProject(db, projectId),
      flagOn: (name) => releaseFlagOn(db, projectId, name),
      resolveKey: () => resolveSys1Key(db, projectId),
      store: async (sys1) => {
        const { data, error } = await db.rpc('report_experience_set_sys1', { p_report_id: reportId, p_sys1: sys1 })
        if (error) {
          warn('System One answer not stored', { reportId, err: error.message, code: error.code ?? null })
          return false
        }
        return data === true
      },
      logInvocation: (rec) =>
        logLlmInvocation(db, {
          projectId,
          reportId,
          functionName: 'classify-report',
          stage: 'sys1',
          primaryModel: SYS1_MODEL,
          usedModel: rec.usedModel,
          fallbackUsed: false,
          status: rec.status,
          errorMessage: rec.errorMessage,
          latencyMs: rec.latencyMs,
          inputTokens: rec.inputTokens,
          outputTokens: rec.outputTokens,
          keySource: rec.keySource,
          langfuseTraceId: ids.langfuseTraceId ?? null,
          vendorCostUsd: rec.vendorCostUsd,
          skipHostedBilling: true,
        }),
      markKeyUsed: (key) => markKeyUsed(db, projectId, 'openrouter', key.keyId),
      warn,
    },
    input,
  )
}
