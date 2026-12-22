// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/model-router-run.ts
 * PURPOSE: Record that a routed run ended (ADR 0140), the only router write the shared cloud-agent
 *          outcome path needs (agent-adapters.ts, bundled into the api functions). Kept alone so
 *          those bundles load nothing else of the router.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log } from './logger.ts'

const missing = (e: { code?: string; message?: string } | null | undefined) =>
  !!e && (['42703', '42P01', 'PGRST204', 'PGRST205'].includes(e.code ?? '') || /does not exist|Could not find/i.test(e.message ?? ''))

/**
 * A routed run ended: when, and for how long. The first caller wins (the poller, the webhook or the
 * GitHub indexer, whichever closes the attempt first). Best effort, never throws.
 */
export async function markRouterRunFinished(
  db: SupabaseClient,
  where: { attemptId: string; role: 'plan' | 'write' | 'review'; reviewId?: string | null },
  durationMs: number | null,
  now = new Date(),
): Promise<void> {
  try {
    let q = db
      .from('model_router_decisions')
      .update({ run_finished_at: now.toISOString(), run_duration_ms: durationMs !== null && Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : null })
      .eq('fix_attempt_id', where.attemptId)
      .eq('role', where.role)
      .is('run_finished_at', null)
      .not('run_agent_id', 'is', null)
    if (where.reviewId) q = q.eq('fix_review_id', where.reviewId)
    const { error } = await q
    if (error && !missing(error)) log.child('model-router').warn('run end not stored', { attemptId: where.attemptId, err: error.message })
  } catch {
    // best effort
  }
}
