/**
 * FILE: packages/server/supabase/functions/_shared/sentry-event-enrich.ts
 * PURPOSE: Sentry's issue webhook (`issue.created`) carries only the issue summary: no event, so
 *          no stack, no `extra` (where a `log.error` keeps the real error) and no location tags.
 *          Since the webhook started being accepted on 2026-11-30 it files most Sentry reports
 *          before the poll sees them, and the poll then only answered "linked". 45 reports were
 *          diagnosed and graded with the title alone ("Failed to store embedding … the underlying
 *          error is unavailable", while the event's extra named the foreign key that failed).
 *
 *          After an issue-only delivery files a new report, this reads the issue's latest event
 *          with the project's Sentry token and fills the report (sentry-ingest.ts
 *          fillSentryEvidence) BEFORE classification starts, so stage 1 and stage 2 read it.
 *
 * Never throws: with no token, a Sentry error, or an issue in another Sentry project, the report
 * stays as filed and classification still runs.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { runInBackground } from './background.ts';
import { log as rootLog } from './logger.ts';
import { errorForLog } from './log-error.ts';
import { getLatestSentryEvent, restEventToWebhookEvent, type FetchLike, type SentryRestEvent, type SentryRestIssue } from './sentry-api.ts';
import { fillSentryEvidence, type SentryEventPayload, type SentryIssuePayload } from './sentry-ingest.ts';

const log = rootLog.child('sentry-event-enrich');

/** A webhook delivery with an issue and no event: the report it files has no evidence. */
export function isIssueOnlyDelivery(event: unknown, issue: unknown): boolean {
  return !event && !!issue && typeof issue === 'object';
}

export type EnrichOutcome = 'filled' | 'unchanged' | 'no_credentials' | 'other_project' | 'no_event' | 'error';

export interface EnrichDeps {
  /** Token and org for the project (sentry-resolve-back.ts loadSentryCredentials). */
  loadCredentials: (db: SupabaseClient, projectId: string) => Promise<{ token: string; orgSlug: string } | null>;
  /** The project's own Sentry project slugs (sentry-tenant.ts loadAllowedSentrySlugs). */
  loadAllowedSlugs: (db: SupabaseClient, projectId: string) => Promise<string[]>;
  latestEvent?: (token: string, org: string, issueId: string, fetchImpl?: FetchLike) => Promise<SentryRestEvent>;
  fetchImpl?: FetchLike;
  /** How long the read may take before the report is classified without it (default 10 s). */
  timeoutMs?: number;
}

const READ_TIMEOUT_MS = 10_000;

/** `work`, or a rejection after `ms`: a hung Sentry read must never hold a report unclassified. */
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Sentry latest-event read took over ${ms} ms`)), ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/**
 * Fill a report filed from an issue-only delivery with the issue's latest event. The issue must be
 * in one of the project's own Sentry projects (ADR 0076: an org-wide token never fills a report
 * from another app's issue); an issue whose project is unknown is left alone.
 */
export async function enrichFromLatestEvent(
  db: SupabaseClient,
  input: { projectId: string; reportId: string; issue: SentryIssuePayload },
  deps: EnrichDeps,
): Promise<EnrichOutcome> {
  const { projectId, reportId, issue } = input;
  const issueId = issue.id != null ? String(issue.id) : '';
  if (!issueId) return 'no_event';
  try {
    const slug = issue.project?.slug?.toLowerCase() ?? null;
    const allowed = (await deps.loadAllowedSlugs(db, projectId)).map((s) => s.toLowerCase());
    if (!slug || !allowed.includes(slug)) return 'other_project';
    const creds = await deps.loadCredentials(db, projectId);
    if (!creds) return 'no_credentials';
    const rest = await withDeadline(
      (deps.latestEvent ?? getLatestSentryEvent)(creds.token, creds.orgSlug, issueId, deps.fetchImpl),
      deps.timeoutMs ?? READ_TIMEOUT_MS,
    );
    if (!rest || !(rest.eventID ?? rest.id)) return 'no_event';
    const restIssue: SentryRestIssue = {
      id: issueId,
      title: issue.title,
      culprit: issue.culprit,
      level: issue.level,
      permalink: issue.permalink,
      platform: issue.platform,
      shortId: issue.shortId,
      project: { slug },
    };
    const event: SentryEventPayload = restEventToWebhookEvent(restIssue, rest);
    return await fillSentryEvidence(db, { projectId, reportId, event, issue });
  } catch (err) {
    log.warn('Latest Sentry event not read; the report keeps the issue summary only', { reportId, issueId, err: errorForLog(err) });
    return 'error';
  }
}

/**
 * The classification trigger for an issue-only delivery: fill the new report from the latest event
 * in the background, then classify, so the diagnosis reads the evidence. The webhook answers Sentry
 * at once; Sentry gives a webhook about a second.
 */
export function classifyAfterEnrich(
  db: SupabaseClient,
  issue: SentryIssuePayload,
  trigger: (reportId: string, projectId: string) => void,
  deps?: EnrichDeps,
): (reportId: string, projectId: string) => void {
  return (reportId, projectId) => {
    const work = (async () => {
      const resolved = deps ?? (await defaultDeps())
      const outcome = await enrichFromLatestEvent(db, { projectId, reportId, issue }, resolved)
      log.info('Issue-only Sentry delivery: latest event read', { reportId, outcome })
    })().catch((err: unknown) => log.warn('Sentry enrichment failed', { reportId, err: errorForLog(err) }))
      .finally(() => trigger(reportId, projectId))
    runInBackground(work, 'sentry-event-enrich')
  }
}

async function defaultDeps(): Promise<EnrichDeps> {
  const [{ loadSentryCredentials }, { loadAllowedSentrySlugs }] = await Promise.all([
    import('./sentry-resolve-back.ts'),
    import('./sentry-tenant.ts'),
  ])
  return { loadCredentials: loadSentryCredentials, loadAllowedSlugs: loadAllowedSentrySlugs }
}
