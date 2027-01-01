/**
 * FILE: packages/server/supabase/functions/api/routes/ingest-sender-limit.ts
 * PURPOSE: One sender's share of an app's report ingest (OWASP API4:2023, unrestricted resource
 *          consumption). An app's SDK key is public, so anyone holding it can send reports. The
 *          per-app burst (claimReportIngestBurst, public.ts) caps the app as a whole; these caps
 *          keep one IP address, or one device's reporter token, from using it all up, and from
 *          spending the app's month of diagnoses (each report is diagnosed).
 *
 *          The IP is the signed caller address the edge proxy passes on. The reporter token comes
 *          from the report and can be rotated freely, so it is never the only key: the IP limit
 *          holds whatever token is sent. A backend that reports through the node SDK sends from
 *          one IP, so the IP caps leave room for it.
 *
 *          Fails closed on an unexpected error, like the per-app burst; the one fail-open is the
 *          claim function missing during a migration window (classifyIngestRateLimitError).
 */
import { log } from '../../_shared/logger.ts';
import { errorForLog } from '../../_shared/log-error.ts';
import { ipRateLimitActorId } from '../../_shared/rate-limit-actor.ts';
import { classifyIngestRateLimitError } from './ingest-rate-limit.ts';

type Db = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ error: { message?: string; code?: string } | null }> };

/** @internal Exported for tests. Per app: a sender's caps, by IP and by reporter token. */
export const SENDER_LIMITS = [
  { by: 'ip', window: '1 minute', max: 30, retryAfterSeconds: 60 },
  { by: 'ip', window: '1 day', max: 500, retryAfterSeconds: 3600 },
  { by: 'token', window: '1 minute', max: 10, retryAfterSeconds: 60 },
  { by: 'token', window: '1 day', max: 100, retryAfterSeconds: 3600 },
] as const;

/**
 * Claim `count` reports for this sender against every cap. `tokens`: the reporter token of each
 * report (a batch may carry several). Returns null when the sender is under every cap, otherwise
 * the Retry-After and message for the 429.
 */
export async function claimSenderLimits(
  db: Db,
  projectId: string,
  ip: string | undefined,
  tokens: ReadonlyArray<string | undefined>,
): Promise<{ retryAfterSeconds: number; message: string } | null> {
  const perToken = new Map<string, number>();
  for (const t of tokens) if (typeof t === 'string' && t.length > 0) perToken.set(t, (perToken.get(t) ?? 0) + 1);
  const claims: Array<{ key: string; count: number; limit: (typeof SENDER_LIMITS)[number] }> = [];
  for (const limit of SENDER_LIMITS) {
    if (limit.by === 'ip') claims.push({ key: ip ?? 'unknown', count: Math.max(1, tokens.length), limit });
    else for (const [token, count] of perToken) claims.push({ key: token, count, limit });
  }

  const results = await Promise.all(claims.map(async ({ key, count, limit }) => {
    const scope = `report_ingest_${limit.by}_${limit.window.replace(' ', '')}:${projectId}`;
    const actor = await ipRateLimitActorId(key, scope);
    // One slot per report, stopped at the first breach (the RPC has no weight argument).
    for (let i = 0; i < count; i++) {
      const { error } = await db.rpc('scoped_rate_limit_claim', { p_user_id: actor, p_scope: scope, p_max_per_window: limit.max, p_window: limit.window });
      const outcome = classifyIngestRateLimitError(error);
      if (outcome === 'breach') return { retryAfterSeconds: limit.retryAfterSeconds, message: 'Too many reports from this sender. Retry later.' };
      if (outcome === 'fail-open') return null;
      if (outcome === 'fail-closed') {
        log.error('sender ingest limit check failed — failing closed', { scope: limit.by, err: error ? errorForLog(error) : undefined });
        return { retryAfterSeconds: 30, message: 'Report ingest temporarily throttled. Retry in 30 seconds.' };
      }
    }
    return null;
  }));
  return results.reduce<{ retryAfterSeconds: number; message: string } | null>(
    (worst, r) => (r && (!worst || r.retryAfterSeconds > worst.retryAfterSeconds) ? r : worst),
    null,
  );
}
