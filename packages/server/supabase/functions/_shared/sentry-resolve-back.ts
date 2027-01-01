/**
 * FILE: sentry-resolve-back.ts
 * PURPOSE: Close the Sentry side of the loop for reports that came FROM
 *          Sentry (`report_external_issues.system = 'sentry'`).
 *
 * Two mechanisms, because either alone can miss:
 *   1. `Fixes <SHORT-ID>` in the fix commit message. Sentry's GitHub
 *      integration resolves the issue when that commit lands. It has to be
 *      in a commit, not the PR body: repos that squash-merge with
 *      COMMIT_MESSAGES only carry commit messages into the merge commit.
 *   2. On merge, `finalizeFixMerge` resolves each linked issue through the
 *      Sentry API (resolvedInNextRelease, else resolved) and comments the PR
 *      link. This also covers fixes opened by cloud agents, whose commits
 *      Mushi does not write.
 *
 * Failures are never silent: each outcome is a `fix_events` row on the fix
 * attempt (the report timeline's fix lane), and a failed resolve logs at
 * error. `resolved_at` is stamped only after Sentry answered 2xx. Event rows
 * carry a dedupe key per (fix attempt, Sentry issue, outcome), so a webhook
 * redelivery that re-runs finalize cannot stack duplicate rows.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { log as rootLog } from './logger.ts';
import { errorForLog } from './log-error.ts';
import {
  archiveSentryIssue,
  commentOnSentryIssue,
  getSentryIssue,
  resolveSentryIssue,
  SentryApiError,
  unresolveSentryIssue,
  type FetchLike,
} from './sentry-api.ts';
import { isMissingColumn, loadAllowedSentrySlugs, sentryLinkIsOwn, sentryLinkSlug } from './sentry-tenant.ts';

const log = rootLog.child('sentry-resolve-back');

export interface SentryCredentials {
  token: string;
  orgSlug: string;
}

/** Sentry token + org for a project (project → org default → env), or null. */
export async function loadSentryCredentials(
  db: SupabaseClient,
  projectId: string,
): Promise<SentryCredentials | null> {
  const { resolveAndDereferencePlatformSettings } = await import('./integration-settings.ts');
  const { settings } = await resolveAndDereferencePlatformSettings(db, projectId, ['sentry_auth_token_ref']);
  const token = settings.sentry_auth_token_ref ?? null;
  const orgSlug = settings.sentry_org_slug ?? null;
  return token && orgSlug ? { token, orgSlug } : null;
}

const SHORT_ID_RE = /^[A-Z0-9][A-Z0-9_-]*-[A-Z0-9]+$/i;

/** `Fixes X` lines for a commit message, one per short id. */
export function sentryFixesTrailers(shortIds: readonly string[]): string[] {
  return [...new Set(shortIds.filter((s) => SHORT_ID_RE.test(s)))].map((s) => `Fixes ${s}`);
}

interface SentryLinkRow {
  id: string;
  external_id: string;
  archived_at?: string | null;
  /** The Sentry project the issue lives in (ADR 0076); null on older links. */
  sentry_project_slug?: string | null;
}

/**
 * The links Mushi may write to in Sentry for this project (ADR 0076): an
 * issue whose Sentry project is not one of the project's own is left alone,
 * so a misfiled link never resolves, archives, reopens or comments on another
 * app's issue with an org-wide token. Links filed before the slug was stored
 * are looked up once (`getSentryIssue`) when credentials are at hand. A failed
 * settings read refuses every link (logged at error): a retry is cheap, a
 * write on the wrong tenant is not.
 * @internal Exported for unit tests.
 */
export async function ownSentryLinks<T extends SentryLinkRow>(
  db: SupabaseClient,
  projectId: string,
  links: T[],
  creds: SentryCredentials | null,
  fetchImpl?: FetchLike,
): Promise<T[]> {
  if (links.length === 0) return links;
  let allowed: string[];
  try {
    allowed = await loadAllowedSentrySlugs(db, projectId);
  } catch (err) {
    log.error('Sentry write-back refused: the project Sentry settings could not be read', { projectId, err: errorForLog(err) });
    return [];
  }
  const lookupSlug = creds
    ? async (issueId: string) => (await getSentryIssue(creds.token, creds.orgSlug, issueId, fetchImpl)).project?.slug ?? null
    : undefined;
  const out: T[] = [];
  for (const link of links) {
    if (await sentryLinkIsOwn(db, { projectId, link, allowed, lookupSlug })) out.push(link);
  }
  return out;
}

async function loadSentryLinks(
  db: SupabaseClient,
  projectId: string,
  reportId: string,
  onlyOpen: boolean,
): Promise<SentryLinkRow[]> {
  const read = async (columns: string) => {
    let q = db
      .from('report_external_issues')
      .select(columns)
      .eq('report_id', reportId)
      .eq('project_id', projectId)
      .eq('system', 'sentry');
    if (onlyOpen) q = q.is('resolved_at', null);
    return await q;
  };
  let { data, error } = await read('id, external_id, archived_at, sentry_project_slug');
  // sentry_project_slug before its migration (ADR 0076): read without it; each
  // link's Sentry project is then looked up before any write.
  if (isMissingColumn(error)) ({ data, error } = await read('id, external_id, archived_at'));
  if (error) throw new Error(`report_external_issues lookup failed: ${error.message}`);
  return (data ?? []) as unknown as SentryLinkRow[];
}

/**
 * Sentry short ids for a report's linked issues, for the commit trailer.
 * Uses the stored `custom_metadata.sentryShortId`; for links without one
 * (event-alert ingests carry no short id), asks Sentry within `timeoutMs`.
 * Never throws: on any failure the PR opens without the trailer.
 */
export async function sentryShortIdsForReport(
  db: SupabaseClient,
  projectId: string,
  reportId: string,
  deps: {
    credentials?: (db: SupabaseClient, projectId: string) => Promise<SentryCredentials | null>;
    fetchImpl?: FetchLike;
    timeoutMs?: number;
  } = {},
): Promise<string[]> {
  try {
    const allLinks = await loadSentryLinks(db, projectId, reportId, false);
    if (allLinks.length === 0) return [];
    // A `Fixes X` trailer resolves X through Sentry's GitHub integration, so
    // only the project's own issues get one (ADR 0076). Stricter than the API
    // writes: a link whose Sentry project cannot be confirmed (no stored slug
    // and no answer from Sentry in time) gets no trailer. Leaving one out is
    // harmless: the merge still resolves the project's own issues through
    // the API, behind the same check.
    let credsPromise: Promise<SentryCredentials | null> | null = null;
    const credentials = () => (credsPromise ??= (deps.credentials ?? loadSentryCredentials)(db, projectId));
    const allowed = await loadAllowedSentrySlugs(db, projectId);
    const links: SentryLinkRow[] = [];
    if (allowed.length === 0) {
      links.push(...allLinks);
    } else {
      const creds = allLinks.some((l) => !l.sentry_project_slug) ? await credentials() : null;
      const lookupSlug = creds
        ? async (issueId: string) => (await getSentryIssue(creds.token, creds.orgSlug, issueId, deps.fetchImpl)).project?.slug ?? null
        : undefined;
      const confirm = (async () => {
        for (const link of allLinks) {
          const slug = await sentryLinkSlug(db, link, lookupSlug);
          if (slug && allowed.includes(slug)) links.push(link);
        }
      })();
      let confirmTimer: ReturnType<typeof setTimeout> | undefined;
      const confirmTimeout = new Promise<void>((resolve) => {
        confirmTimer = setTimeout(resolve, deps.timeoutMs ?? 4_000);
      });
      try {
        // On timeout, only the links confirmed so far get a trailer.
        await Promise.race([confirm, confirmTimeout]);
      } finally {
        clearTimeout(confirmTimer);
      }
    }
    // A snapshot: a lookup still running after the timeout adds nothing now.
    const ownLinks = links.slice();
    if (ownLinks.length === 0) return [];
    const { data: report } = await db
      .from('reports')
      .select('custom_metadata')
      .eq('id', reportId)
      .eq('project_id', projectId)
      .maybeSingle();
    const meta = (report?.custom_metadata ?? {}) as { sentryIssueId?: unknown; sentryShortId?: unknown };
    const out: string[] = [];
    const unknownIds: string[] = [];
    for (const link of ownLinks) {
      if (typeof meta.sentryShortId === 'string' && String(meta.sentryIssueId ?? '') === link.external_id) {
        out.push(meta.sentryShortId);
      } else {
        unknownIds.push(link.external_id);
      }
    }
    if (unknownIds.length > 0) {
      const creds = await credentials();
      if (creds) {
        const lookups = Promise.all(
          unknownIds.slice(0, 5).map((id) =>
            getSentryIssue(creds.token, creds.orgSlug, id, deps.fetchImpl)
              .then((issue) => issue.shortId ?? null)
              .catch(() => null),
          ),
        );
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<null[]>((resolve) => {
          timer = setTimeout(() => resolve([]), deps.timeoutMs ?? 4_000);
        });
        try {
          for (const s of await Promise.race([lookups, timeout])) if (s) out.push(s);
        } finally {
          clearTimeout(timer);
        }
      }
    }
    return [...new Set(out.filter((s) => SHORT_ID_RE.test(s)))];
  } catch (err) {
    log.warn('Sentry short-id lookup failed; opening PR without Fixes trailer', {
      reportId,
      err: errorForLog(err),
    });
    return [];
  }
}

export interface SentryResolveBackResult {
  resolved: string[];
  failed: Array<{ issueId: string; error: string }>;
  /** Issues Sentry answered 404 for (deleted or merged away): stamped, not retried. */
  gone?: string[];
  /** Issues Sentry resolves itself, or already has, and refuses to change by hand (metric alerts): stamped, not retried. */
  selfResolving?: string[];
  skipped?: 'no_links' | 'no_credentials';
}

/** Options shared by the resolve and archive calls. */
export interface SentryBackDeps {
  credentials?: (db: SupabaseClient, projectId: string) => Promise<SentryCredentials | null>;
  fetchImpl?: FetchLike;
  /** Log failures as warnings: the 15-minute catch-up retries them, and an
   *  error per retry would fill the Sentry quota with Mushi's own failures. */
  quiet?: boolean;
}

/** Sentry no longer has the issue (deleted, or merged into another one). */
function isGoneInSentry(err: unknown): boolean {
  return err instanceof SentryApiError && err.status === 404;
}

/**
 * Sentry refuses a manual resolve for issues it resolves itself, such as a
 * metric-alert issue ("Error spike: >10 errors in 15min"): PUT answers 400
 * "Cannot manually resolve one or more issues." Nothing is wrong with the
 * token, so it is not a failure. Marking GLOT-IT-F1's report fixed raised two
 * Sentry errors in mushi-mushi-server (2026-11-24) and a "not resolved" event
 * telling the owner to fix the token.
 * @internal Exported for unit tests only.
 */
export function isNotManuallyResolvable(err: unknown): boolean {
  return err instanceof SentryApiError && err.status === 400 && /cannot manually resolve/i.test(err.message);
}

/**
 * Sentry already has the issue as resolved and lets nobody change it by hand:
 * PUT answers 400 with code "issue_resolved_status_locked". The issue is off
 * Sentry's open list, which is all a close wants, so it is not a failure
 * (2026-12-22: one close raised two errors).
 */
export function isLockedAsResolved(err: unknown): boolean {
  return err instanceof SentryApiError && err.status === 400 && /issue_resolved_status_locked|cannot manually change the status of one or more resolved issues/i.test(err.message);
}

/**
 * Close a link whose issue Sentry has already settled (gone, or not ours to change).
 * False when the save failed: the link is still open here, so the issue is in
 * `failed` and the next run tries again.
 */
async function closeSettledLink(
  db: SupabaseClient,
  link: SentryLinkRow,
  stamp: { resolved_at?: string; archived_at?: string | null },
  failed: Array<{ issueId: string; error: string }>,
  quiet: boolean | undefined,
): Promise<boolean> {
  const { error } = await db.from('report_external_issues').update(stamp).eq('id', link.id);
  if (!error) return true;
  (quiet ? log.warn : log.error)('Sentry has settled the issue but the link could not be saved', { linkId: link.id, issueId: link.external_id, err: errorForLog(error) });
  failed.push({ issueId: link.external_id, error: `link not saved: ${error.message}`.slice(0, 300) });
  return false;
}

async function recordFixEvent(
  db: SupabaseClient,
  row: {
    fixAttemptId: string | null;
    projectId: string;
    status: 'ok' | 'fail';
    label: string;
    detail: string;
    dedupeKey: string;
  },
): Promise<void> {
  // A hand-marked fix has no attempt to hang the event on; the log line stands.
  if (!row.fixAttemptId) return;
  const { error } = await db.from('fix_events').insert({
    fix_attempt_id: row.fixAttemptId,
    project_id: row.projectId,
    kind: 'pr_state_changed',
    status: row.status,
    label: row.label,
    detail: row.detail,
    at: new Date().toISOString(),
    dedupe_key: row.dedupeKey,
  });
  // 23505 = this outcome was already recorded for this attempt and issue
  // (redelivered webhook / repeated finalize). Every attempt still logs.
  if (error && error.code !== '23505') {
    log.error('fix_events insert failed for Sentry resolve-back', {
      fixAttemptId: row.fixAttemptId,
      err: errorForLog(error),
    });
  }
}

/**
 * Resolve every still-open Sentry issue linked to the report. Idempotent:
 * already-resolved links are skipped, and a link is only marked resolved
 * after Sentry accepted the update.
 */
export async function resolveLinkedSentryIssues(
  db: SupabaseClient,
  input: {
    projectId: string;
    reportId: string;
    /** The merged fix attempt; null when a person marked the report fixed by hand. */
    fixAttemptId: string | null;
    /** The merged PR; null for a hand-marked fix. */
    prUrl: string | null;
    /** Sentry comment for a hand-marked fix (who marked it and why). */
    note?: string;
  },
  deps: SentryBackDeps = {},
): Promise<SentryResolveBackResult> {
  const { projectId, reportId, fixAttemptId, prUrl } = input;
  const how = prUrl ? `after ${prUrl} merged` : 'after the report was marked fixed in Mushi Mushi';
  // Only numeric Sentry issue ids (what ingest links). Any other `sentry`
  // link shape is left to resolveExternalIssue.
  const openLinks = (await loadSentryLinks(db, projectId, reportId, true)).filter((l) =>
    /^\d+$/.test(l.external_id),
  );
  if (openLinks.length === 0) return { resolved: [], failed: [], skipped: 'no_links' };

  const creds = await (deps.credentials ?? loadSentryCredentials)(db, projectId);
  // Never resolve another app's issue (ADR 0076).
  const links = await ownSentryLinks(db, projectId, openLinks, creds, deps.fetchImpl);
  if (links.length === 0) return { resolved: [], failed: [], skipped: 'no_links' };
  if (!creds) {
    const detail = 'No Sentry auth token / org slug for this project. Add them in Integrations → Sentry, then resolve the issue in Sentry by hand.';
    log.warn('Sentry resolve-back skipped: no credentials', { projectId, reportId, issues: links.length });
    for (const link of links) {
      await recordFixEvent(db, {
        fixAttemptId,
        projectId,
        status: 'fail',
        label: `Sentry issue ${link.external_id} not resolved`,
        detail,
        dedupeKey: `sentry_resolve_fail:${link.external_id}`,
      });
    }
    return {
      resolved: [],
      failed: links.map((l) => ({ issueId: l.external_id, error: 'no_credentials' })),
      skipped: 'no_credentials',
    };
  }

  const result: SentryResolveBackResult = { resolved: [], failed: [] };
  for (const link of links) {
    try {
      const { status } = await resolveSentryIssue(creds.token, creds.orgSlug, link.external_id, deps.fetchImpl);
      const { error: stampErr } = await db
        .from('report_external_issues')
        .update({ resolved_at: new Date().toISOString(), archived_at: null })
        .eq('id', link.id);
      if (stampErr) {
        log.error('Sentry issue resolved but resolved_at stamp failed', { linkId: link.id, err: errorForLog(stampErr) });
      }
      try {
        await commentOnSentryIssue(
          creds.token,
          creds.orgSlug,
          link.external_id,
          prUrl ? `Resolved by Mushi Mushi: the fix PR was merged — ${prUrl}` : `Resolved by Mushi Mushi: ${input.note ?? 'the report was marked fixed.'}`,
          deps.fetchImpl,
        );
      } catch (err) {
        log.warn('Sentry comment failed (issue is resolved)', { issueId: link.external_id, err: errorForLog(err) });
      }
      await recordFixEvent(db, {
        fixAttemptId,
        projectId,
        status: 'ok',
        label: `Sentry issue ${link.external_id} ${status === 'resolved' ? 'resolved' : 'resolved in next release'}`,
        detail: `Resolved through the Sentry API ${how}.`,
        dedupeKey: `sentry_resolve:${link.external_id}`,
      });
      result.resolved.push(link.external_id);
    } catch (err) {
      if (isGoneInSentry(err)) {
        // Nothing left to resolve; stamp it so no caller retries it forever.
        if (!(await closeSettledLink(db, link, { resolved_at: new Date().toISOString(), archived_at: null }, result.failed, deps.quiet))) continue;
        log.warn('Sentry issue no longer exists; link closed', { projectId, reportId, issueId: link.external_id });
        (result.gone ??= []).push(link.external_id);
        continue;
      }
      if (isNotManuallyResolvable(err) || isLockedAsResolved(err)) {
        // Sentry closes these itself (metric alerts), or has already; stamp the link so nothing retries it.
        if (!(await closeSettledLink(db, link, { resolved_at: new Date().toISOString(), archived_at: null }, result.failed, deps.quiet))) continue;
        log.info('Sentry resolves this issue itself; link closed', { projectId, reportId, issueId: link.external_id });
        (result.selfResolving ??= []).push(link.external_id);
        continue;
      }
      const message = String(err instanceof Error ? err.message : err).slice(0, 300);
      (deps.quiet ? log.warn : log.error)('Sentry resolve-back failed', { projectId, reportId, issueId: link.external_id, err: message });
      await recordFixEvent(db, {
        fixAttemptId,
        projectId,
        status: 'fail',
        label: `Sentry issue ${link.external_id} not resolved`,
        detail: `${message}. The token needs event:write; resolve it in Sentry by hand.`,
        dedupeKey: `sentry_resolve_fail:${link.external_id}`,
      });
      result.failed.push({ issueId: link.external_id, error: message });
    }
  }
  return result;
}

/**
 * A reopened report's Sentry links count as open again. resolveLinkedSentryIssues
 * only touches links with no resolved_at, and nothing cleared it on reopen:
 * MUSHI-MUSHI-SERVER-2D regressed in Sentry, its report was reopened, and
 * marking it fixed again skipped the link, so Sentry stayed unresolved
 * (2026-10-09). Call this on every move from a done status back to open.
 *
 * The issue is reopened in Sentry too (`inSentry`, default on): the bug is
 * back, and an issue left resolved in Sentry would let pullSentryResolves
 * close the report again on its next run. Pass `inSentry: false` when Sentry
 * itself reported the regression, so the issue is already open there.
 */
export async function reopenSentryLinks(
  db: SupabaseClient,
  projectId: string,
  reportId: string,
  opts: SentryBackDeps & { inSentry?: boolean } = {},
): Promise<void> {
  const readClosed = (columns: string) =>
    db
      .from('report_external_issues')
      .select(columns)
      .eq('report_id', reportId)
      .eq('project_id', projectId)
      .eq('system', 'sentry')
      .or('resolved_at.not.is.null,archived_at.not.is.null');
  let { data: closed, error: closedError } = await readClosed('id, external_id, sentry_project_slug');
  if (isMissingColumn(closedError)) ({ data: closed } = await readClosed('id, external_id'));
  const { error } = await db
    .from('report_external_issues')
    .update({ resolved_at: null, archived_at: null })
    .eq('report_id', reportId)
    .eq('project_id', projectId)
    .eq('system', 'sentry')
    .or('resolved_at.not.is.null,archived_at.not.is.null');
  if (error) throw new Error(`report_external_issues reopen failed: ${error.message}`);
  if (opts.inSentry === false) return;

  const numeric = ((closed ?? []) as unknown as SentryLinkRow[]).filter((l) => /^\d+$/.test(l.external_id));
  if (numeric.length === 0) return;
  const creds = await (opts.credentials ?? loadSentryCredentials)(db, projectId);
  if (!creds) return;
  // Never reopen another app's issue (ADR 0076).
  const ids = (await ownSentryLinks(db, projectId, numeric, creds, opts.fetchImpl)).map((l) => l.external_id);
  for (const id of ids) {
    try {
      await unresolveSentryIssue(creds.token, creds.orgSlug, id, opts.fetchImpl);
    } catch (err) {
      if (isGoneInSentry(err)) continue;
      log.warn('Reopening the Sentry issue failed', { reportId, issueId: id, err: errorForLog(err) });
    }
  }
}

/** Close reasons that mean "not a bug to fix", so Sentry should stop listing
 *  the issue. A false alarm counts since 2026-12-30: 22 alarms from one planned
 *  database restart were closed here and stayed unresolved in Sentry. Others leave
 *  it open: "couldn't reproduce" may still be firing, a duplicate is handled
 *  through its group, spam has no Sentry issue. */
const ARCHIVE_ON_CLOSE: Readonly<Record<string, string>> = {
  working_as_intended: 'works as intended',
  wont_fix: "won't fix",
  false_alarm: 'a test or false alarm',
};

/** What closing a report with `closedReason` does to its linked Sentry issues. */
export function sentryCloseAction(closedReason: string | null | undefined): 'archive' | null {
  return closedReason && Object.hasOwn(ARCHIVE_ON_CLOSE, closedReason) ? 'archive' : null;
}

export interface SentryArchiveResult {
  archived: string[];
  failed: Array<{ issueId: string; error: string }>;
  /** Issues Sentry answered 404 for: stamped archived, not retried. */
  gone?: string[];
  /** Issues Sentry had already resolved: stamped resolved, not retried. */
  alreadyResolved?: string[];
  skipped?: 'not_archivable' | 'no_links' | 'no_credentials';
}

/**
 * Archive (until escalating) each open Sentry issue linked to a report closed
 * as not-a-bug. Before this, a report closed as "works as intended" in Mushi
 * stayed unresolved in Sentry (MUSHI-MUSHI-SERVER-2M, 2026-10-09).
 * resolved_at stays unset: the issue is archived, not fixed, and Sentry
 * brings it back if it escalates.
 */
export async function archiveLinkedSentryIssues(
  db: SupabaseClient,
  input: {
    projectId: string;
    reportId: string;
    closedReason: string;
    /** A person pressed "Archive in Sentry": any close reason may archive. */
    byPerson?: boolean;
  },
  deps: SentryBackDeps = {},
): Promise<SentryArchiveResult> {
  if (!input.byPerson && !sentryCloseAction(input.closedReason)) return { archived: [], failed: [], skipped: 'not_archivable' };
  const label = ARCHIVE_ON_CLOSE[input.closedReason] ?? input.closedReason.replace(/_/g, ' ');
  const openLinks = (await loadSentryLinks(db, input.projectId, input.reportId, true)).filter(
    (l) => /^\d+$/.test(l.external_id) && !l.archived_at,
  );
  if (openLinks.length === 0) return { archived: [], failed: [], skipped: 'no_links' };
  const creds = await (deps.credentials ?? loadSentryCredentials)(db, input.projectId);
  // Never archive another app's issue (ADR 0076).
  const links = await ownSentryLinks(db, input.projectId, openLinks, creds, deps.fetchImpl);
  if (links.length === 0) return { archived: [], failed: [], skipped: 'no_links' };
  if (!creds) {
    log.warn('Sentry archive skipped: no credentials', { projectId: input.projectId, reportId: input.reportId });
    return {
      archived: [],
      failed: links.map((l) => ({ issueId: l.external_id, error: 'no_credentials' })),
      skipped: 'no_credentials',
    };
  }
  const result: SentryArchiveResult = { archived: [], failed: [] };
  for (const link of links) {
    try {
      await archiveSentryIssue(creds.token, creds.orgSlug, link.external_id, deps.fetchImpl);
      result.archived.push(link.external_id);
      const { error: stampErr } = await db
        .from('report_external_issues')
        .update({ archived_at: new Date().toISOString() })
        .eq('id', link.id);
      if (stampErr) log.error('Sentry issue archived but archived_at stamp failed', { linkId: link.id, err: errorForLog(stampErr) });
    } catch (err) {
      if (isGoneInSentry(err)) {
        if (!(await closeSettledLink(db, link, { archived_at: new Date().toISOString() }, result.failed, deps.quiet))) continue;
        log.warn('Sentry issue no longer exists; link closed', { projectId: input.projectId, reportId: input.reportId, issueId: link.external_id });
        (result.gone ??= []).push(link.external_id);
        continue;
      }
      if (isLockedAsResolved(err)) {
        // Resolved, not archived: the report page says what Sentry says.
        if (!(await closeSettledLink(db, link, { resolved_at: new Date().toISOString() }, result.failed, deps.quiet))) continue;
        log.info('Sentry had already resolved this issue; link closed', { projectId: input.projectId, reportId: input.reportId, issueId: link.external_id });
        (result.alreadyResolved ??= []).push(link.external_id);
        continue;
      }
      if (isNotManuallyResolvable(err)) {
        if (!(await closeSettledLink(db, link, { archived_at: new Date().toISOString() }, result.failed, deps.quiet))) continue;
        log.info('Sentry issue resolves itself (metric alert); link closed', { projectId: input.projectId, reportId: input.reportId, issueId: link.external_id });
        (result.gone ??= []).push(link.external_id);
        continue;
      }
      const message = String(err instanceof Error ? err.message : err).slice(0, 300);
      (deps.quiet ? log.warn : log.error)('Sentry archive failed', { projectId: input.projectId, reportId: input.reportId, issueId: link.external_id, err: message });
      result.failed.push({ issueId: link.external_id, error: message });
      continue;
    }
    try {
      await commentOnSentryIssue(
        creds.token,
        creds.orgSlug,
        link.external_id,
        input.byPerson
          ? `Archived from Mushi Mushi by a console user (report closed as "${label}"). Sentry brings it back if it escalates.`
          : `Archived by Mushi Mushi: the report was closed as "${label}". Sentry brings it back if it escalates.`,
        deps.fetchImpl,
      );
    } catch (err) {
      log.warn('Sentry comment failed (issue is archived)', { issueId: link.external_id, err: errorForLog(err) });
    }
  }
  return result;
}
