/**
 * FILE: sentry-ingest.ts
 * PURPOSE: Turn Sentry error webhooks into first-class Mushi reports.
 *
 * Before this module, the hosted `/v1/webhooks/sentry` endpoint consumed ONLY
 * Sentry User Feedback — an error issue firing an alert was `{action:
 * 'ignored'}`. That made "Mushi sits between your monitoring and your fix
 * loop" a docs-only claim: real crash telemetry never entered the queue.
 *
 * Handles two Sentry webhook resources:
 *   - `event_alert` (issue alert fired): `data.event` carries the full event —
 *     title, culprit, level, exception stack, tags, request URL.
 *   - `issue` (action created/resolved/…): `data.issue` carries the grouped
 *     issue summary.
 *
 * Platform-outage text "Project not specified." is not filed (hosted gateway
 * 400). A caller's own "project was not specified" sentence still is.
 *
 * Dedup: one Mushi report per Sentry issue, linked through
 * `report_external_issues (system='sentry', external_id=<issueId>)` — the same
 * table plugin-sentry uses for the outbound mirror, so the resolve loop is
 * genuinely bidirectional: Mushi fix → Sentry resolve (plugin), Sentry
 * resolve → Mushi resolved (here). A repeat alert for an already-fixed report
 * reopens it and bumps `regression_count` instead of filing a duplicate.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { log as rootLog } from './logger.ts';
import { withdrawClosedNotices } from './notifications.ts';
import { applyReportStatusTransition, runStatusTransitionSideEffects } from './report-transition.ts';
import { extractFramePaths } from './sentry-frames.ts';
import { scrubCode } from './pii-scrubber.ts';
import { cutText, REPORT_LIMITS } from './report-limits.ts';
// Ops hub: forwarded to api-ext, so `api` (deploy size limit) never bundles the emitter.
import { forwardSentryOps } from './ops-forward.ts';
import { isMachineGuess } from './report-signal.ts';
import {
  classifySentryNoise,
  loadSentryNoisePolicy,
  meetsSentryThreshold,
  sentryCountsKnown,
  type SentryNoisePolicy,
  type SentrySignalKind,
} from './sentry-noise.ts';
import { bumpSentryIntakeCount, isMissingColumn } from './sentry-tenant.ts';
import { promoteSignalReport } from './signal-promote.ts';
import { monitoringCount } from './monitoring-impact.ts';

const log = rootLog.child('sentry-ingest');

/** Sentry event level → Mushi severity. */
export function mapSentryLevelToSeverity(level: string | undefined | null): string {
  switch ((level ?? '').toLowerCase()) {
    case 'fatal':
      return 'critical';
    case 'error':
      return 'high';
    case 'warning':
      return 'medium';
    default:
      return 'low';
  }
}

interface SentryFrame {
  filename?: string;
  abs_path?: string;
  function?: string;
  lineno?: number;
  colno?: number;
  in_app?: boolean;
}

interface SentryExceptionValue {
  type?: string;
  value?: string;
  stacktrace?: { frames?: SentryFrame[] };
}

export interface SentryEventPayload {
  event_id?: string;
  /** When the event happened: ISO (`datetime`) or epoch seconds (`timestamp`). */
  datetime?: string;
  timestamp?: number;
  title?: string;
  culprit?: string;
  level?: string;
  environment?: string;
  release?: string;
  platform?: string;
  web_url?: string;
  issue_url?: string;
  issue_id?: string | number;
  request?: { url?: string };
  tags?: Array<[string, string]>;
  exception?: { values?: SentryExceptionValue[] };
  /** `extra` context. Message-type events (`logger.error('x', { error })`)
   *  carry their only detail here. */
  extra?: Record<string, unknown> | null;
}

export interface SentryIssuePayload {
  id?: string | number;
  title?: string;
  culprit?: string;
  shortId?: string;
  level?: string;
  permalink?: string;
  firstSeen?: string;
  /** When Sentry last saw the issue (issue webhooks and the issues API carry it). */
  lastSeen?: string;
  platform?: string;
  /** Times seen and users affected (issue webhooks and the issues API send strings). */
  count?: string | number;
  userCount?: string | number;
  /** The Sentry project the issue lives in (issue webhooks and the issues API). */
  project?: { slug?: string | null } | null;
}

/**
 * Sentry's own counts for the issue, as custom_metadata keys (D27, 2026-12-10): how many users it
 * affected and how many times it was seen, so Stage 1 and the grader can tell an error nobody met
 * (a background job, 0 users) from one people met. Only counts Sentry sent; none when unknown
 * (event alerts carry no counts).
 */
function sentryCountsMeta(issue: SentryIssuePayload | null | undefined): { sentryUserCount?: number; sentryEventCount?: number } {
  const users = monitoringCount(issue?.userCount);
  const events = monitoringCount(issue?.count);
  return { ...(users !== null ? { sentryUserCount: users } : {}), ...(events !== null ? { sentryEventCount: events } : {}) };
}

/**
 * When Sentry last saw the issue, as Sentry says it: the issue's `lastSeen`,
 * else the alert event's own time. Never the issue's firstSeen or "now".
 * null when the payload carries neither.
 */
export function sentryLastSeenAt(event: SentryEventPayload | null | undefined, issue: SentryIssuePayload | null | undefined): string | null {
  const fromIso = (v: unknown) => (typeof v === 'string' ? Date.parse(v) : NaN);
  const candidates = [fromIso(issue?.lastSeen), fromIso(event?.datetime), typeof event?.timestamp === 'number' ? event.timestamp * 1000 : NaN];
  const ms = candidates.find((n) => Number.isFinite(n));
  return ms === undefined ? null : new Date(ms).toISOString();
}

/**
 * Store when Sentry last saw a linked issue (report_external_issues.last_seen_at),
 * only moving it forward. One cheap update; never throws, so a failure (or the
 * column before its migration lands) never fails the ingest around it.
 */
export async function recordSentryLastSeen(db: SupabaseClient, projectId: string, sentryIssueId: string, at: string | null): Promise<void> {
  if (!at) return;
  try {
    const { error } = await db
      .from('report_external_issues')
      .update({ last_seen_at: at })
      .eq('project_id', projectId)
      .eq('system', 'sentry')
      .eq('external_id', sentryIssueId)
      .or(`last_seen_at.is.null,last_seen_at.lt.${at}`);
    if (error) log.warn('Sentry last seen not stored', { sentryIssueId, code: error.code ?? null, err: error.message });
  } catch (err) {
    log.warn('Sentry last seen not stored', { sentryIssueId, err: String(err).slice(0, 200) });
  }
}

/** The event's wall-clock time in ms (event datetime → event timestamp → issue firstSeen → now). */
export function sentryEventTimeMs(event: SentryEventPayload | null | undefined, issue: SentryIssuePayload | null | undefined): number {
  const fromIso = (v: unknown) => (typeof v === 'string' ? Date.parse(v) : NaN)
  const candidates = [fromIso(event?.datetime), typeof event?.timestamp === 'number' ? event.timestamp * 1000 : NaN, fromIso(issue?.firstSeen)]
  return candidates.find((n) => Number.isFinite(n)) ?? Date.now()
}

function tagValue(tags: Array<[string, string]> | undefined, key: string): string | null {
  if (!Array.isArray(tags)) return null;
  const hit = tags.find((t) => Array.isArray(t) && t[0] === key);
  return hit?.[1] ?? null;
}

/**
 * Tags that say where a handled server error happened. A shared handler such
 * as `dbError` is called from hundreds of routes, so its stack frame alone
 * does not locate the failing query; the `path` tag does (MUSHI-MUSHI-SERVER-2E:
 * the fix agent could not find the route because intake dropped it).
 * Allow-listed: user, IP and device tags never reach the report.
 */
const LOCATION_TAGS = ['transaction', 'route', 'path', 'method', 'url', 'scope', 'error_type', 'db_code'] as const;

export function sentryLocationTags(tags: Array<[string, string]> | undefined): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const key of LOCATION_TAGS) {
    const value = tagValue(tags, key);
    if (typeof value === 'string' && value.trim()) out[key] = value.trim().slice(0, 300);
  }
  return Object.keys(out).length ? out : null;
}

/** Render the first exception's stack as compact text for `console_logs` —
 *  the same evidence bucket the SDK fills, so Stage 1/2 triage reads it with
 *  zero special-casing. Bounded to the last 10 frames. */
export function renderStackText(exception: SentryEventPayload['exception']): string | null {
  const first = exception?.values?.[0];
  if (!first) return null;
  const frames = first.stacktrace?.frames ?? [];
  const shown = frames.slice(-10).reverse();
  const lines = shown.map((f) => {
    const loc = [f.filename ?? '?', f.lineno].filter((v) => v != null).join(':');
    return `  at ${f.function ?? '<anonymous>'} (${loc})`;
  });
  return [`${first.type ?? 'Error'}: ${first.value ?? ''}`, ...lines].join('\n');
}

const NO_USER_DESCRIPTION = '(captured by Sentry — no user description)';

/**
 * What a Sentry event tells about where and why it failed, as the report stores it: the
 * description (title, culprit, location tags, `extra`), console_logs (the stack, else the error
 * `extra` keeps), repo-relative frame paths, and the location tags. One builder for a new report,
 * a linked report filled from a later event, and the background fill of an issue-only delivery,
 * so the wording and scrubbing never drift apart.
 */
export function buildSentryEvidence(
  event: SentryEventPayload | null | undefined,
  issue: SentryIssuePayload | null | undefined,
  title: string,
): {
  description: string;
  consoleLogs: Array<Record<string, unknown>> | null;
  framePaths: string[];
  location: Record<string, string> | null;
  culprit: string | null;
} {
  const culprit = event?.culprit ?? issue?.culprit ?? null;
  const stackText = renderStackText(event?.exception);
  const extraText = formatSentryExtra(event?.extra);
  const extraError = stackText ? null : sentryExtraError(event?.extra);
  const location = sentryLocationTags(event?.tags);
  const description = [
    [title, culprit ? `in ${culprit}` : null, NO_USER_DESCRIPTION]
      .filter(Boolean)
      .join(' '),
    location ? `Where: ${Object.entries(location).map(([k, v]) => `${k}=${v}`).join(' ')}` : null,
    extraText ? `Event extra:\n${extraText}` : null,
  ]
    .filter(Boolean)
    .join('\n\n');
  // No exception: the error the event kept in `extra` is the evidence (F9), so the bug page and a fix
  // agent's "Console errors" show it instead of nothing.
  const consoleLogs = stackText
    ? [{ level: 'error', message: cutText(title, REPORT_LIMITS.message), stack: cutText(stackText, REPORT_LIMITS.stack), timestamp: sentryEventTimeMs(event, issue) }]
    : extraError
      ? [{ level: 'error', message: extraError, timestamp: sentryEventTimeMs(event, issue) }]
      : null;
  return { description: cutText(description, REPORT_LIMITS.description), consoleLogs, framePaths: extractFramePaths(event?.exception?.values), location, culprit };
}

/**
 * The one line buildSentryEvidence writes when there is no event (no location, no extra). The
 * event's title can differ from the issue's, so the shape is checked, not the exact text.
 */
function isIssueOnlyDescription(description: string | null | undefined): boolean {
  return typeof description === 'string' && !description.includes('\n') && description.endsWith(NO_USER_DESCRIPTION);
}

/**
 * A linked report filed from a delivery with no event (Sentry's issue webhook sends only the issue
 * summary) gets the event's evidence once one is seen: the poll, an import, a later alert, or the
 * background fill after an issue webhook. Only while the report has no sentry_event_id, so it runs
 * once. The description is replaced only while it is still the issue-only text (never a person's
 * edit). Never throws. 2026-11-30 to 12-09: 45 Sentry reports were filed this way and lost the
 * error, the location tags and the stack (fold-holds follow-up, judge agreement P0-B).
 */
export async function fillSentryEvidence(
  db: SupabaseClient,
  input: {
    projectId: string;
    reportId: string;
    event: SentryEventPayload;
    issue?: SentryIssuePayload | null;
  },
): Promise<'filled' | 'unchanged' | 'error'> {
  const { projectId, reportId, event, issue } = input;
  try {
    if (!event.event_id) return 'unchanged';
    const { data, error } = await db
      .from('reports')
      .select('description, console_logs, custom_metadata, sentry_event_id')
      .eq('id', reportId)
      .eq('project_id', projectId)
      .maybeSingle();
    if (error || !data) return error ? 'error' : 'unchanged';
    const row = data as { description?: string | null; console_logs?: unknown; custom_metadata?: Record<string, unknown> | null; sentry_event_id?: string | null };
    if (row.sentry_event_id) return 'unchanged';
    const title = event.title ?? issue?.title ?? '';
    if (!title) return 'unchanged';
    const evidence = buildSentryEvidence(event, issue, title);
    const meta = row.custom_metadata && typeof row.custom_metadata === 'object' ? row.custom_metadata : {};
    const patch: Record<string, unknown> = {
      sentry_event_id: event.event_id,
      custom_metadata: {
        ...meta,
        sentryFrames: evidence.framePaths,
        sentryLocation: evidence.location,
        culprit: evidence.culprit,
        platform: event.platform ?? (meta.platform as string | null | undefined) ?? null,
        evidenceFrom: 'latest_event',
        ...sentryCountsMeta(issue),
      },
    };
    if (isIssueOnlyDescription(row.description)) patch.description = evidence.description;
    if (row.console_logs == null && evidence.consoleLogs) patch.console_logs = evidence.consoleLogs;
    const release = event.release ?? tagValue(event.tags, 'release');
    const environment = event.environment ?? tagValue(event.tags, 'environment');
    if (release) patch.sentry_release = release;
    if (environment) patch.sentry_environment = environment;
    const { data: done, error: upErr } = await db
      .from('reports')
      .update(patch)
      .eq('id', reportId)
      .eq('project_id', projectId)
      .is('sentry_event_id', null)
      .select('id')
      .maybeSingle();
    if (upErr) {
      log.warn('Sentry evidence not filled', { reportId, err: upErr.message });
      return 'error';
    }
    return done ? 'filled' : 'unchanged';
  } catch (err) {
    log.warn('Sentry evidence not filled', { reportId, err: String(err).slice(0, 200) });
    return 'error';
  }
}

export interface SentryIngestResult {
  /** `linked`: an import found the issue already linked to a report. */
  outcome: 'created' | 'deduped' | 'reopened' | 'resolved' | 'ignored' | 'linked' | 'promoted';
  reportId?: string;
  /** Why an issue was ignored: an outage, or the project's own level/environment filter (ADR 0076). */
  reason?: 'platform_outage' | 'below_min_level' | 'environment_filtered';
  /** Set when the report was filed in the Signals lane, not Bugs (ADR 0076). */
  signalKind?: SentrySignalKind;
}

/** Render `extra` as `key: value` lines for the report description, each
 *  value capped at 300 chars and the whole block at `max`. */
export function formatSentryExtra(extra: Record<string, unknown> | null | undefined, max = 1500): string | null {
  if (!extra || typeof extra !== 'object') return null;
  const lines: string[] = [];
  for (const [key, value] of Object.entries(extra)) {
    if (value === null || value === undefined || value === '') continue;
    let text: string;
    try {
      text = typeof value === 'string' ? value : JSON.stringify(value);
    } catch {
      text = String(value);
    }
    lines.push(`${key}: ${text.length > 300 ? `${text.slice(0, 300)}…` : text}`);
  }
  if (lines.length === 0) return null;
  const block = lines.join('\n');
  return block.length > max ? `${block.slice(0, max)}…` : block;
}

/** `extra` keys a message-type event keeps its error under (`log.error('x', { err })`), most specific first. */
const EXTRA_ERROR_KEYS = ['err', 'error', 'exception', 'cause', 'reason'] as const;

/**
 * The error a message-type event carries only in `extra` (no exception, no stack): `extra.err` as
 * a string, or an error object's "Name: message". Scrubbed with the code profile (emails, keys and
 * tokens go; positions and line numbers stay) and capped. Null when there is none. A fix agent read
 * "no exception message" on a report whose event said "SyntaxError: Expected property name or '}'
 * in JSON at position 78" only in `extra.err` (owner walk 2026-12-09, F9).
 */
export function sentryExtraError(extra: Record<string, unknown> | null | undefined, max = 1000): string | null {
  if (!extra || typeof extra !== 'object') return null;
  const byKey = new Map(Object.entries(extra).map(([k, v]) => [k.toLowerCase(), v] as const));
  for (const key of EXTRA_ERROR_KEYS) {
    const v = byKey.get(key);
    let text: string | null = null;
    if (typeof v === 'string') text = v;
    else if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      const message = typeof o.message === 'string' ? o.message : null;
      const name = typeof o.name === 'string' ? o.name : typeof o.type === 'string' ? o.type : null;
      text = message ? (name && !message.startsWith(name) ? `${name}: ${message}` : message) : null;
    }
    const clean = text?.trim();
    if (clean) return scrubCode(clean.length > max ? `${clean.slice(0, max)}…` : clean);
  }
  return null;
}

/**
 * Supabase platform-outage signatures only: the Envoy pooler reset,
 * PostgREST reloading its schema cache (PGRST002), and the hosted gateway
 * body "Project not specified." (the period is part of that body).
 * Deliberately narrower than isTransientDbConnectionError: a bare ECONNRESET,
 * "socket hang up" or "connection reset by peer" in a user's own backend is
 * often a real bug (a crashed upstream, a missing retry) and still gets filed.
 */
const PLATFORM_OUTAGE_RE =
  /upstream connect error or disconnect\/reset before headers|delayed connect error: 111|remote connection failure|\bPGRST002\b|could not query the database for the schema cache|project not specified\./i;

/**
 * True when the issue is a Supabase platform outage (PLATFORM_OUTAGE_RE) in
 * its title, culprit, exception or `extra`. That is infrastructure noise, not
 * a bug in anyone's code; the 2026-10-14 pooler outage reached the queue this
 * way through the auto-import poll. Message events from `log.error` keep the
 * cause only in `extra`, so it is searched too. A statement timeout is not
 * matched and still files a report.
 */
function isTransientInfraSentryError(
  event: SentryEventPayload | null | undefined,
  issue: SentryIssuePayload | null | undefined,
): boolean {
  const parts: string[] = [event?.title, issue?.title, event?.culprit, issue?.culprit].filter(
    (v): v is string => typeof v === 'string',
  );
  for (const v of event?.exception?.values ?? []) parts.push(`${v.type ?? ''}: ${v.value ?? ''}`);
  if (event?.extra && typeof event.extra === 'object') {
    try {
      parts.push(JSON.stringify(event.extra));
    } catch {
      /* unserialisable extra: judge on the rest */
    }
  }
  return PLATFORM_OUTAGE_RE.test(parts.join('\n'));
}

/** Statuses that mean "this was considered done" — a fresh Sentry alert on
 *  one of these is a regression, not a duplicate. */
const DONE_STATUSES = new Set(['fixed', 'resolved', 'verified', 'dismissed']);

interface LinkedReport {
  reportId: string;
  status: string;
  regressionCount: number;
  reopenedAt: string | null;
  reporterTokenHash: string | null;
  firstSeenAt: string | null;
  guess: boolean;
  signalKind: string | null;
  promoted: boolean;
  /** Null when the report was filed without an event (Sentry's issue webhook). */
  sentryEventId: string | null;
}

async function findLinkedReport(db: SupabaseClient, projectId: string, sentryIssueId: string): Promise<LinkedReport | null> {
  // Both reads are scoped to this project: the same Sentry issue linked in
  // another Mushi project (a misfiled delivery, ADR 0076) never dedups,
  // reopens or resolves anything here.
  const { data: link } = await db
    .from('report_external_issues')
    .select('report_id')
    .eq('project_id', projectId)
    .eq('system', 'sentry')
    .eq('external_id', sentryIssueId)
    .maybeSingle();
  if (!link?.report_id) return null;
  const readReport = async (columns: string) => {
    const { data, error } = await db.from('reports').select(columns).eq('id', link.report_id).eq('project_id', projectId).maybeSingle();
    return { report: (data ?? null) as Record<string, unknown> | null, error };
  };
  let read = await readReport('id, status, regression_count, reopened_at, reporter_token_hash, created_at, source, description, signal_kind, signal_promoted_at, sentry_event_id');
  if (isMissingColumn(read.error)) {
    // signal_kind before its migration (ADR 0076): read as before, so the
    // issue still dedups instead of looking unlinked.
    read = await readReport('id, status, regression_count, reopened_at, reporter_token_hash, created_at, source, description, signal_promoted_at, sentry_event_id');
  }
  const report = read.report;
  if (!report) return null;
  const signalKind = (report.signal_kind as string | null | undefined) ?? null;
  return {
    reportId: report.id as string,
    status: (report.status as string) ?? 'new',
    regressionCount: (report.regression_count as number) ?? 0,
    reopenedAt: (report.reopened_at as string | null | undefined) ?? null,
    reporterTokenHash: (report.reporter_token_hash as string | null | undefined) ?? null,
    firstSeenAt: (report.created_at as string | null) ?? null,
    guess: isMachineGuess({ source: report.source as string | null, description: report.description as string | null, signal_kind: signalKind }),
    signalKind,
    promoted: !!report.signal_promoted_at,
    sentryEventId: (report.sentry_event_id as string | null | undefined) ?? null,
  };
}

/** A rage-click guess a person dismissed stays dismissed (ADR 0075 §7): reopening it would move it to Bugs as "came back after a fix". */
const staysDismissed = (r: LinkedReport): boolean => r.status === 'dismissed' && r.guess;

/**
 * Reopen a closed report, only over the status it was read with, and with the fields a person's reopening
 * sets. Answers the report as it was before, or null when a person or another alert was faster: theirs
 * has already told everybody.
 */
async function claimReopening(db: SupabaseClient, projectId: string, sentryIssueId: string, linked: LinkedReport): Promise<LinkedReport | null> {
  let before: LinkedReport | null = linked;
  for (let round = 1; before && DONE_STATUSES.has(before.status) && !staysDismissed(before); round++) {
    if (round > 5) throw new Error('Sentry ingest reopen failed: the report was changed by others at the same moment');
    const at = new Date().toISOString();
    const { data, error } = await db
      .from('reports')
      .update({ status: 'reopened', reopened_at: at, regressed_at: at, regression_count: before.regressionCount + 1, fixed_at: null, closed_reason: null })
      .eq('id', before.reportId)
      .eq('status', before.status)
      .select('id');
    if (error) throw new Error(`Sentry ingest reopen failed: ${error.message}`);
    if (data?.length) return before;
    // Still closed, for example confirmed by its reporter meanwhile: the bug is back all the same.
    before = await findLinkedReport(db, projectId, sentryIssueId);
  }
  return null;
}

/**
 * Ingest a Sentry error (event-alert or new-issue webhook) as a Mushi report.
 * Returns the outcome so the route can answer Sentry meaningfully.
 * `triggerClassification` is injected so this module stays free of the api
 * function's helper graph (and unit-testable).
 */
export async function ingestSentryError(
  db: SupabaseClient,
  input: {
    projectId: string;
    event?: SentryEventPayload | null;
    issue?: SentryIssuePayload | null;
    triggerClassification: (reportId: string, projectId: string) => void;
    /** `import` = an operator pulled an existing issue. A linked issue then
     *  answers `linked` and is never reopened: re-importing is not a
     *  regression signal, a fresh alert is. `poll` = the auto-import found
     *  the issue unresolved and seen in its window, which is the same signal
     *  as a fresh alert: a fixed report is reopened, an open one is left
     *  alone (`linked`). Default `webhook`. */
    intake?: 'webhook' | 'import' | 'poll';
    /** The Sentry project the issue lives in (sentry-tenant.ts), stored on the link. */
    sentryProjectSlug?: string | null;
    /** The project's noise policy; read from project_settings when omitted. */
    policy?: SentryNoisePolicy;
    /** Tests: the auto-promotion of a signal that reached the threshold. */
    promote?: typeof promoteSignalReport;
  },
): Promise<SentryIngestResult> {
  const { projectId, event, issue } = input;
  const intake = input.intake ?? 'webhook';

  const sentryIssueId = String(event?.issue_id ?? issue?.id ?? '') || null;
  const title = event?.title ?? issue?.title ?? null;
  if (!title) return { outcome: 'ignored' };
  // An operator importing an issue by hand asked for it, so only alerts and
  // the auto-import poll are filtered.
  if (intake !== 'import' && isTransientInfraSentryError(event, issue)) {
    log.info('Sentry issue is a transient database outage — not filed', { sentryIssueId, intake });
    await bumpSentryIntakeCount(db, projectId, 'platform_outage');
    return { outcome: 'ignored', reason: 'platform_outage' };
  }
  let policy: SentryNoisePolicy | null = input.policy ?? null;
  const policyFor = async () => (policy ??= await loadSentryNoisePolicy(db, projectId));

  // ── Dedup / regression on the Sentry issue id ─────────────────────────────
  if (sentryIssueId) {
    const linked = await findLinkedReport(db, projectId, sentryIssueId);
    if (linked) {
      // Every repeat (alert, poll, import) tells when Sentry last saw it.
      await recordSentryLastSeen(db, projectId, sentryIssueId, sentryLastSeenAt(event, issue));
      // Filed from an issue webhook (no event): this delivery's event fills what it lacks.
      if (!linked.sentryEventId && event?.event_id) await fillSentryEvidence(db, { projectId, reportId: linked.reportId, event, issue });
      if (intake === 'import') return { outcome: 'linked', reportId: linked.reportId };
      if (staysDismissed(linked)) {
        return { outcome: 'deduped', reportId: linked.reportId };
      }
      // A signal filed under the project's event/user threshold becomes a bug
      // once Sentry shows it reached it (ADR 0076): Mushi then diagnoses it,
      // as if a person had promoted it. Re-checked only when the issue is seen
      // again (an alert, or the auto-import poll).
      if (
        linked.signalKind === 'below_threshold' &&
        !linked.promoted &&
        linked.status !== 'dismissed' &&
        sentryCountsKnown(issue) &&
        meetsSentryThreshold(issue ?? {}, await policyFor())
      ) {
        const promoted = await (input.promote ?? promoteSignalReport)(db, {
          reportId: linked.reportId,
          projectId,
          trigger: input.triggerClassification,
        });
        if (promoted === 'promoted' || promoted === 'promoted_not_diagnosed' || promoted === 'kept') {
          await bumpSentryIntakeCount(db, projectId, 'promoted_threshold');
          log.info('Sentry signal reached the threshold — promoted to a bug', { reportId: linked.reportId, sentryIssueId, promoted });
          return { outcome: 'promoted', reportId: linked.reportId };
        }
        if (promoted === 'error') log.error('Promoting a Sentry signal that reached the threshold failed', { reportId: linked.reportId, sentryIssueId });
      }
      if (DONE_STATUSES.has(linked.status)) {
        // The fix didn't hold — reopen instead of filing a duplicate.
        const before = await claimReopening(db, projectId, sentryIssueId, linked);
        if (!before) return { outcome: intake === 'poll' ? 'linked' : 'deduped', reportId: linked.reportId };
        log.info('Sentry alert reopened a fixed report', {
          reportId: linked.reportId,
          sentryIssueId,
        });
        // It is broken again: a "fixed" that waits for the daily email must not go out.
        await withdrawClosedNotices(db, linked.reportId);
        // The steps of a reopening by a person. Its links count as open again, so marking the
        // report fixed later resolves the issue instead of skipping it.
        runStatusTransitionSideEffects(db, {
          reportId: before.reportId,
          projectId,
          reporterTokenHash: before.reporterTokenHash,
          previousStatus: before.status,
          newStatus: 'reopened',
          actor: { kind: 'system', id: intake === 'poll' ? 'sentry-poll' : 'sentry-webhook' },
          seenAgainInSentry: { previousReopenedAt: before.reopenedAt },
        });
        // Ops hub: a regression goes to the team's #alerts (only when its Slack bot is on).
        forwardSentryOps(projectId, {
          outcome: 'reopened',
          issueId: sentryIssueId,
          title: event?.title ?? issue?.title ?? null,
          culprit: event?.culprit ?? issue?.culprit ?? null,
          level: event?.level ?? issue?.level ?? null,
          environment: event?.environment ?? tagValue(event?.tags, 'environment'),
          release: event?.release ?? tagValue(event?.tags, 'release'),
          url: event?.web_url ?? issue?.permalink ?? null,
          // "Regressed: …, first seen <date>": Sentry's own date, else when the report was filed.
          firstSeen: issue?.firstSeen ?? before.firstSeenAt,
          regressionCount: before.regressionCount + 1,
        });
        return { outcome: 'reopened', reportId: linked.reportId };
      }
      if (intake === 'poll') return { outcome: 'linked', reportId: linked.reportId };
      return { outcome: 'deduped', reportId: linked.reportId };
    }
  }

  // ── Create the report ─────────────────────────────────────────────────────
  const reportId = crypto.randomUUID();
  const evidence = buildSentryEvidence(event, issue, title);
  const culprit = evidence.culprit;
  const level = event?.level ?? issue?.level ?? 'error';
  const pageUrl = event?.request?.url ?? '';
  const sentryUrl = event?.web_url ?? issue?.permalink ?? null;
  const release = event?.release ?? tagValue(event?.tags, 'release');
  const environment = event?.environment ?? tagValue(event?.tags, 'environment');

  // ── Noise policy (ADR 0076) ───────────────────────────────────────────────
  // A hand import is filed as asked; alerts and the poll follow the project's
  // policy. Nothing is dropped silently: every skip and signal is counted.
  let signalKind: SentrySignalKind | null = null;
  if (intake !== 'import') {
    const decision = classifySentryNoise(
      { title, level, environment, count: issue?.count, userCount: issue?.userCount },
      await policyFor(),
    );
    if (decision.file === 'none') {
      await bumpSentryIntakeCount(db, projectId, decision.reason);
      log.info('Sentry issue not filed: outside the project filter', { sentryIssueId, reason: decision.reason, intake });
      return { outcome: 'ignored', reason: decision.reason };
    }
    if (decision.file === 'signal') {
      signalKind = decision.kind;
      await bumpSentryIntakeCount(db, projectId, decision.reason);
    }
  }

  const { description, framePaths, location } = evidence;

  const reportRow: Record<string, unknown> = {
    id: reportId,
    project_id: projectId,
    // Without it the column default 'widget' showed a Sentry error as a
    // report someone filed from the in-app widget.
    source: 'sentry',
    description,
    user_category: 'bug',
    category: 'bug',
    severity: mapSentryLevelToSeverity(level),
    status: 'new',
    reporter_token_hash: 'sentry-webhook',
    sentry_event_id: event?.event_id ?? null,
    sentry_issue_url: sentryUrl,
    sentry_release: release,
    sentry_environment: environment,
    // Signals lane (ADR 0075 §7, ADR 0076): listed, not diagnosed or metered until promoted.
    ...(signalKind ? { signal_kind: signalKind } : {}),
    // The stack, else the error `extra` keeps (F9); buildSentryEvidence.
    console_logs: evidence.consoleLogs,
    custom_metadata: {
      source: 'sentry_webhook',
      kind: 'error_event',
      intake,
      sentryIssueId,
      sentryShortId: issue?.shortId ?? null,
      sentryFrames: framePaths,
      sentryLocation: location,
      culprit,
      platform: event?.platform ?? issue?.platform ?? null,
      ...sentryCountsMeta(issue),
    },
    environment: {
      userAgent: 'sentry-webhook',
      platform: event?.platform ?? '',
      language: '',
      viewport: { width: 0, height: 0 },
      url: cutText(pageUrl || (sentryUrl ?? ''), REPORT_LIMITS.address),
      referrer: '',
      timestamp: new Date().toISOString(),
      timezone: 'UTC',
    },
    created_at: new Date().toISOString(),
  };
  let { error: insertError } = await db.from('reports').insert(reportRow);
  if (signalKind && isMissingColumn(insertError)) {
    // signal_kind before its migration (ADR 0076): file it as before (a bug)
    // rather than answer 500 and have Sentry retry forever.
    log.warn('reports.signal_kind missing (migration pending) — filed without it', { sentryIssueId });
    delete reportRow.signal_kind;
    signalKind = null;
    ({ error: insertError } = await db.from('reports').insert(reportRow));
  }
  if (insertError) {
    log.error('Sentry ingest insert failed', { err: insertError.message, sentryIssueId });
    throw new Error(`Sentry ingest insert failed: ${insertError.message}`);
  }

  if (sentryIssueId) {
    // Link BEFORE classification so a racing second alert dedups against it.
    const linkSlug = (input.sentryProjectSlug ?? issue?.project?.slug ?? null)?.toLowerCase() ?? null;
    const linkRow: Record<string, unknown> = {
      report_id: reportId,
      project_id: projectId,
      system: 'sentry',
      external_id: sentryIssueId,
      external_url: sentryUrl,
      // Which Sentry project the issue is in: writes back to Sentry check it (ADR 0076).
      ...(linkSlug ? { sentry_project_slug: linkSlug } : {}),
    };
    let { error: linkError } = await db.from('report_external_issues').insert(linkRow);
    if (linkSlug && isMissingColumn(linkError)) {
      // sentry_project_slug before its migration: keep the dedup link (a
      // missing one would file a duplicate report per delivery).
      log.warn('report_external_issues.sentry_project_slug missing (migration pending) — linked without it', { sentryIssueId });
      delete linkRow.sentry_project_slug;
      ({ error: linkError } = await db.from('report_external_issues').insert(linkRow));
    }
    if (linkError?.code === '23505') {
      // A concurrent delivery for the same issue linked first: the partial
      // unique index report_external_issues_sentry_issue_key allows one
      // sentry link per (project, issue). Ours is the duplicate, so drop the
      // row we just inserted and answer with the winner. Classifying it
      // anyway (the old behaviour) left an orphan report per lost race.
      const { error: dropError } = await db.from('reports').delete().eq('id', reportId);
      if (dropError) {
        log.error('Sentry duplicate report could not be dropped', { reportId, sentryIssueId, err: dropError.message });
      }
      const winner = await findLinkedReport(db, projectId, sentryIssueId);
      log.info('Sentry delivery lost the link race — deduped', { sentryIssueId, winner: winner?.reportId ?? null });
      return { outcome: 'deduped', reportId: winner?.reportId };
    }
    if (linkError) {
      // Any other failure: the report is real, only its dedup link is
      // missing, so keep it and classify it — but say so loudly.
      log.error('Sentry link insert failed — report kept without its dedup link', {
        reportId,
        sentryIssueId,
        err: linkError.message,
      });
    } else {
      // A separate update, not a column on the insert: the dedup link must
      // land even while the last_seen_at migration is pending.
      await recordSentryLastSeen(db, projectId, sentryIssueId, sentryLastSeenAt(event, issue));
    }
  }

  // A signal still gets Stage 1 (it ranks the Signals tab); Stage 2 waits for a
  // promotion (deferDiagnosisForSignal).
  input.triggerClassification(reportId, projectId);
  if (signalKind) return { outcome: 'created', reportId, signalKind };
  // Ops hub: a new production error goes to the team's #alerts. A manual import is not news.
  if (intake !== 'import') {
    forwardSentryOps(projectId, {
      outcome: 'created',
      issueId: sentryIssueId,
      title,
      culprit,
      level,
      environment,
      release,
      url: sentryUrl,
      firstSeen: issue?.firstSeen ?? new Date(sentryEventTimeMs(event, issue)).toISOString(),
    });
  }
  return { outcome: 'created', reportId };
}

/**
 * Sentry-side resolve → Mushi resolve. Closes the loop in the inbound
 * direction; plugin-sentry already handles Mushi fix → Sentry resolve.
 */
export async function resolveReportFromSentry(
  db: SupabaseClient,
  projectId: string,
  sentryIssueId: string,
  actorId: 'sentry-webhook' | 'sentry-poll' = 'sentry-webhook',
): Promise<SentryIngestResult> {
  const linked = await findLinkedReport(db, projectId, sentryIssueId);
  if (!linked) return { outcome: 'ignored' };
  if (DONE_STATUSES.has(linked.status)) return { outcome: 'deduped', reportId: linked.reportId };
  const result = await applyReportStatusTransition(db, {
    reportId: linked.reportId,
    requestedStatus: 'resolved',
    actor: { kind: 'system', id: actorId },
  });
  if (!result.ok) {
    log.warn('Sentry-side resolve failed', { reportId: linked.reportId, err: result.message });
    return { outcome: 'ignored', reportId: linked.reportId };
  }
  if (!result.changed) return { outcome: 'deduped', reportId: linked.reportId };
  // Ops hub: close the #alerts thread, if one is open for this issue.
  forwardSentryOps(projectId, { outcome: 'resolved', issueId: sentryIssueId, title: null, regressionCount: linked.regressionCount });
  return { outcome: 'resolved', reportId: linked.reportId };
}
