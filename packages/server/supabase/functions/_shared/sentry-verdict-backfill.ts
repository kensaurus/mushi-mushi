/**
 * FILE: sentry-verdict-backfill.ts
 * PURPOSE: Apply ADR 0076's verdict handling to no-PR verdicts recorded before
 *          it shipped, once, for reports that are still open.
 *
 * On 2026-12-01, 26 needs_human, 4 not_actionable and 2 wrong_repo verdicts
 * sat on Sentry issues that never heard of them; triage the same day closed
 * 37 of those reports. This walks open Sentry links (no resolved_at, no
 * archived_at), skips reports already closed (fixed, resolved, verified,
 * dismissed), and for each remaining report takes its newest no-PR verdict
 * (skipped when a later attempt opened a pull request). It runs the same handling a new verdict gets
 * (agent-verdict.ts): resolve on already_fixed, otherwise archive / comment /
 * assign / route. Idempotent: comments are claimed in sentry_verdict_notes, an
 * already-resolved report is left alone, so a second run writes nothing new.
 *
 * `unlinkForeign` (off by default) also removes links that point at another
 * app's Sentry issue (the 2026-12-01 misfiles, BL-267) when their report is
 * closed: the issue's Sentry project is confirmed (stored, or asked of Sentry
 * once) and is not one of the app's. Nothing is ever written to Sentry for
 * them. `dryRun` (the default at the route) reads only and says what it would do.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { log as rootLog } from './logger.ts';
import { errorForLog } from './log-error.ts';
import { getSentryIssue } from './sentry-api.ts';
import { loadSentryCredentials, type SentryCredentials } from './sentry-resolve-back.ts';
import { loadAllowedSentrySlugs, sentryLinkProject } from './sentry-tenant.ts';
import { applyVerdictToSentry, resolveAlreadyFixed, type NoPrCategory, type VerdictDeps } from './agent-verdict.ts';

const log = rootLog.child('sentry-verdict-backfill');

const CLOSED = new Set(['fixed', 'resolved', 'verified', 'dismissed']);
const CATEGORIES: readonly NoPrCategory[] = ['already_fixed', 'wrong_repo', 'not_actionable', 'needs_human'];
export const BACKFILL_MAX_REPORTS = 100;

export interface BackfillOptions {
  dryRun: boolean;
  projectId?: string;
  /** Reports per call (1-100, default 25). */
  limit?: number;
  /** Continue after this report id (the previous answer's `next`). */
  after?: string;
  unlinkForeign?: boolean;
}

export interface BackfillItem {
  reportId: string;
  projectId: string;
  attemptId?: string;
  verdict?: NoPrCategory;
  outcome:
    | 'would_apply'
    | 'applied'
    | 'no_verdict'
    | 'superseded_by_pr'
    | 'error';
  detail?: unknown;
}

export interface BackfillResult {
  dryRun: boolean;
  items: BackfillItem[];
  skippedClosed: number;
  foreign: Array<{ linkId: string; reportId: string; issueId: string; slug: string; outcome: 'would_unlink' | 'unlinked' | 'error' }>;
  /** Pass back as `after` for the next page; null when done. */
  next: string | null;
}

interface LinkRow {
  id: string;
  report_id: string;
  project_id: string;
  external_id: string;
  sentry_project_slug?: string | null;
  reports: { status: string } | Array<{ status: string }> | null;
}

interface AttemptRow {
  id: string;
  report_id: string;
  agent: string | null;
  status: string | null;
  failure_category: string | null;
  error: string | null;
  pr_url: string | null;
  created_at: string | null;
}

/** The reason in a verdict line ("Agent says this needs a person: <reason>"). */
function reasonFromError(error: string | null): string | null {
  if (!error) return null;
  const at = error.indexOf(':');
  return (at === -1 ? error : error.slice(at + 1)).trim() || null;
}

export async function backfillSentryVerdicts(
  db: SupabaseClient,
  opts: BackfillOptions,
  deps: VerdictDeps & { credentials?: (db: SupabaseClient, projectId: string) => Promise<SentryCredentials | null> } = {},
): Promise<BackfillResult> {
  const limit = Math.min(BACKFILL_MAX_REPORTS, Math.max(1, Math.floor(opts.limit ?? 25)));
  let q = db
    .from('report_external_issues')
    .select('id, report_id, project_id, external_id, sentry_project_slug, reports!inner(status)')
    .eq('system', 'sentry')
    .is('resolved_at', null)
    .is('archived_at', null)
    .order('report_id', { ascending: true })
    .limit(1000);
  if (opts.projectId) q = q.eq('project_id', opts.projectId);
  if (opts.after) q = q.gt('report_id', opts.after);
  const { data, error } = await q;
  if (error) throw new Error(`report_external_issues read failed: ${error.message}`);

  const links = ((data ?? []) as unknown as LinkRow[]).filter((l) => /^\d+$/.test(l.external_id));
  const statusOf = (l: LinkRow) => (Array.isArray(l.reports) ? l.reports[0]?.status : l.reports?.status) ?? 'new';

  // One entry per report, in report id order, capped.
  const reports: Array<{ reportId: string; projectId: string; closed: boolean; links: LinkRow[] }> = [];
  for (const l of links) {
    const last = reports[reports.length - 1];
    if (last?.reportId === l.report_id) {
      last.links.push(l);
      continue;
    }
    if (reports.length === limit) break;
    reports.push({ reportId: l.report_id, projectId: l.project_id, closed: CLOSED.has(statusOf(l)), links: [l] });
  }
  const result: BackfillResult = {
    dryRun: opts.dryRun,
    items: [],
    skippedClosed: 0,
    foreign: [],
    next: reports.length === limit ? reports[reports.length - 1].reportId : null,
  };

  const open = reports.filter((r) => !r.closed);
  result.skippedClosed = reports.length - open.length;

  // Each open report's attempts, newest first.
  const byReport = new Map<string, AttemptRow[]>();
  if (open.length > 0) {
    const { data: attempts, error: attemptsErr } = await db
      .from('fix_attempts')
      .select('id, report_id, agent, status, failure_category, error, pr_url, created_at')
      .in('report_id', open.map((r) => r.reportId))
      .order('created_at', { ascending: false })
      .limit(1000);
    if (attemptsErr) throw new Error(`fix_attempts read failed: ${attemptsErr.message}`);
    for (const a of (attempts ?? []) as AttemptRow[]) byReport.set(a.report_id, [...(byReport.get(a.report_id) ?? []), a]);
  }

  for (const r of open) {
    // The newest no-PR verdict. A later attempt that failed another way (a
    // spend-down retry that ran out, an API error) does not undo it; a later
    // attempt with a pull request does: the PR is the newer answer.
    const attempts = byReport.get(r.reportId) ?? [];
    const at = attempts.findIndex((x) => x.status === 'failed' && CATEGORIES.includes(x.failure_category as NoPrCategory));
    const a = at === -1 ? undefined : attempts[at];
    if (!a) {
      result.items.push({ reportId: r.reportId, projectId: r.projectId, outcome: 'no_verdict' });
      continue;
    }
    const category = a.failure_category as NoPrCategory;
    if (attempts.slice(0, at).some((x) => !!x.pr_url)) {
      result.items.push({ reportId: r.reportId, projectId: r.projectId, attemptId: a.id, verdict: category, outcome: 'superseded_by_pr' });
      continue;
    }
    const target = { attemptId: a.id, reportId: r.reportId, projectId: r.projectId, agent: a.agent ?? 'unknown' };
    if (opts.dryRun) {
      result.items.push({ reportId: r.reportId, projectId: r.projectId, attemptId: a.id, verdict: category, outcome: 'would_apply', detail: { links: r.links.length } });
      continue;
    }
    try {
      const detail = category === 'already_fixed'
        ? await resolveAlreadyFixed(db, target, (deps.now?.() ?? new Date()).toISOString(), deps, { reason: reasonFromError(a.error) })
        : await applyVerdictToSentry(db, target, { category, reason: reasonFromError(a.error) }, deps);
      result.items.push({ reportId: r.reportId, projectId: r.projectId, attemptId: a.id, verdict: category, outcome: 'applied', detail });
    } catch (err) {
      log.error('Verdict backfill failed for a report', { reportId: r.reportId, err: errorForLog(err) });
      result.items.push({ reportId: r.reportId, projectId: r.projectId, attemptId: a.id, verdict: category, outcome: 'error', detail: String(err).slice(0, 200) });
    }
  }

  if (opts.unlinkForeign) {
    const allowedCache = new Map<string, Promise<string[]>>();
    const credsCache = new Map<string, Promise<SentryCredentials | null>>();
    for (const r of reports.filter((x) => x.closed)) {
      if (!allowedCache.has(r.projectId)) allowedCache.set(r.projectId, loadAllowedSentrySlugs(db, r.projectId).catch(() => []));
      const allowed = await allowedCache.get(r.projectId)!;
      if (allowed.length === 0) continue;
      if (!credsCache.has(r.projectId)) credsCache.set(r.projectId, (deps.credentials ?? loadSentryCredentials)(db, r.projectId));
      const creds = await credsCache.get(r.projectId)!;
      const lookupSlug = creds
        ? async (issueId: string) => (await getSentryIssue(creds.token, creds.orgSlug, issueId, deps.fetchImpl)).project?.slug ?? null
        : undefined;
      for (const link of r.links) {
        // A dry run reads only: the looked-up project is not stored.
        const p = await sentryLinkProject(db, opts.dryRun ? { external_id: link.external_id, sentry_project_slug: link.sentry_project_slug } : link, lookupSlug);
        if (p.kind !== 'known' || allowed.includes(p.slug)) continue;
        if (opts.dryRun) {
          result.foreign.push({ linkId: link.id, reportId: r.reportId, issueId: link.external_id, slug: p.slug, outcome: 'would_unlink' });
          continue;
        }
        const { error: delErr } = await db.from('report_external_issues').delete().eq('id', link.id).eq('project_id', r.projectId);
        if (delErr) log.error('Unlinking a foreign Sentry link failed', { linkId: link.id, err: errorForLog(delErr) });
        else log.info('Unlinked a Sentry link that belongs to another app', { linkId: link.id, reportId: r.reportId, slug: p.slug });
        result.foreign.push({ linkId: link.id, reportId: r.reportId, issueId: link.external_id, slug: p.slug, outcome: delErr ? 'error' : 'unlinked' });
      }
    }
  }
  return result;
}
