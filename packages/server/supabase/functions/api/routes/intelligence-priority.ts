/**
 * FILE: api/routes/intelligence-priority.ts
 * PURPOSE: Decide whether the newest intelligence generation job's failure is
 *          still the current state of the pipeline, for GET
 *          /v1/admin/intelligence/stats (intelligence-synthetic.ts).
 *
 *          Deliberately import-free so intelligence-priority.test.ts can run
 *          under CI's permission-less `deno test` (the route module pulls in
 *          _shared/*, which reads env at import time — see dispatch-dry-run.ts).
 */

export interface GenerationJobLike {
  status: string;
  created_at: string;
  finished_at?: string | null;
}

export interface DigestLike {
  created_at: string | null;
}

/**
 * True when the latest generation job failed but a digest was written after
 * it. The weekly cron writes `intelligence_reports` directly, not through
 * `intelligence_generation_jobs`, so the newest *job* can be months older than
 * the newest *digest*. Without this, glot.it's manual run that failed on
 * 2026-05-19 stayed the page's headline through seventeen successful weekly
 * digests. A failure with no newer digest is still current and still leads.
 */
export function isJobFailureSuperseded(
  job: GenerationJobLike | null,
  digests: readonly DigestLike[],
): boolean {
  if (!job || job.status !== 'failed') return false;
  const failedAt = Date.parse(job.finished_at ?? job.created_at);
  if (!Number.isFinite(failedAt)) return false;
  return digests.some((d) => d.created_at != null && Date.parse(d.created_at) > failedAt);
}

/**
 * The failed run in one plain sentence, never the raw error. Outside review
 * §4.11 (ADR 0075 batch 2): the weekly insights page led with a red raw JSON
 * error from a job six months old. The raw text stays in the jobs list for
 * whoever debugs it.
 */
export function jobFailureSentence(error: string | null | undefined): string {
  const raw = (error ?? '').toLowerCase();
  if (raw.includes('unauthorized_invalid_jwt_format') || raw.includes('invalid jwt')) {
    return 'The last weekly summary failed: Mushi Mushi could not reach its own summary service. Try again; if it fails again, contact support.';
  }
  if (raw.includes('429') || raw.includes('rate limit') || raw.includes('rate_limit') || raw.includes('overloaded')) {
    return 'The last weekly summary failed: the AI provider was busy. Try again in a few minutes.';
  }
  if (raw.includes('api key') || raw.includes('api_key') || raw.includes('x-api-key') || raw.includes('401') || raw.includes('authentication')) {
    return 'The last weekly summary failed: the AI provider did not accept the key. Check your AI key in Settings, then try again.';
  }
  if (raw.includes('credit') || raw.includes('billing') || raw.includes('quota')) {
    return 'The last weekly summary failed: the AI account is out of credit. Top it up or use another key, then try again.';
  }
  return 'The last weekly summary failed. Try again; if it fails again, check your AI key in Settings.';
}
