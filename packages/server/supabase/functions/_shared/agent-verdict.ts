/**
 * FILE: agent-verdict.ts
 * PURPOSE: What a fix agent's no-PR verdict does outside the attempt row
 *          (ADR 0076), for every agent: cloud agents (agent-adapters.ts) and
 *          `mushi work` / MCP (PATCH /v1/admin/fixes/:id, agent `mcp`).
 *
 * Before this only `already_fixed` reached Sentry (resolve), and only from a
 * cloud agent, and only when no other attempt was open; nothing resolved it
 * later. On 2026-12-01 26 needs_human, 4 not_actionable and 2 wrong_repo
 * verdicts sat on Sentry issues nobody in Sentry could see.
 *
 *   already_fixed   with proof (ADR 0082, already-fixed-proof.ts: the
 *                   site-watch re-check passed, or a commit the agent named is
 *                   on the default branch, newer than the report, and changes
 *                   a file the report names) the report is resolved and its
 *                   own Sentry issues resolved, unless another attempt or PR
 *                   is still open; then it waits, and
 *                   `applyDeferredAlreadyFixed` does it when that PR closes
 *                   without a merge. Without proof the report stays open
 *                   ("says fixed, waiting to confirm"): a fix event, one
 *                   Sentry comment, and `confirmAlreadyFixedBySiteCheck`
 *                   resolves it when the site watch sees the page clean.
 *   not_actionable  archive the Sentry issue until it escalates (setting
 *                   `sentry_archive_not_actionable`, default on) and comment.
 *   needs_human     comment once; assign to `sentry_assignee` when set.
 *   wrong_repo      sent once to the app's other linked repository, else back in
 *                   line with why (rerouteWrongRepo, 2026-12-17); never closes the
 *                   report. In Sentry: comment, never archive. When the issue's Sentry project
 *                   belongs to another Mushi project (a misfiled issue), file
 *                   it there through the normal intake.
 *
 * Comments are on by default (`sentry_verdict_comments`), carry the Mushi
 * report link and the agent's one-line reason, and happen once per (project,
 * Sentry issue, verdict) through `sentry_verdict_notes` (a claim inserted
 * before the call, removed when the call fails). Every outcome is a
 * `fix_events` row on the attempt; failures log at error. Never throws.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { AI_PART, aiNotice } from './ai-text-mark.ts';
import { log as rootLog } from './logger.ts';
import {
  archiveSentryIssue,
  assignSentryIssue,
  commentOnSentryIssue,
  getLatestSentryEvent,
  getSentryIssue,
  restEventToWebhookEvent,
  SentryApiError,
  type FetchLike,
  type SentryRestEvent,
} from './sentry-api.ts';
import { loadSentryCredentials, resolveLinkedSentryIssues, type SentryCredentials } from './sentry-resolve-back.ts';
import { isMissingColumn, loadAllowedSentrySlugs, resolveSentryTenant, sentryLinkOwnership } from './sentry-tenant.ts';
import { scrubPii } from './pii-scrubber.ts';
import { consolePageUrl } from './console-page-url.ts';
import { filesNamedByReport, judgeNamedCommit, namedCommits, type AlreadyFixedProof } from './already-fixed-proof.ts';
import { readNamedCommit, type GithubRepoRef } from './github.ts';
import { connectedRepoRefs, repoTokenResolver } from './github-pr-checks.ts';
import { releaseFlagOn } from './rollout.ts';
import { withCloseNotice } from './close-notice.ts';
import { closeNoticeFor, readReporterUpdateSettings } from './close-notice-db.ts';
import { afterWrongRepo, dispatchRepoId, repoNames, type LinkedRepo, type RepoEvidence } from './repo-target.ts';

const log = rootLog.child('agent-verdict');

export type NoPrCategory = 'already_fixed' | 'wrong_repo' | 'not_actionable' | 'needs_human';

export interface VerdictTarget {
  attemptId: string;
  reportId: string;
  projectId: string;
  agent: string;
}

export interface VerdictDeps {
  credentials?: (db: SupabaseClient, projectId: string) => Promise<SentryCredentials | null>;
  fetchImpl?: FetchLike;
  /** Starts Stage 1 for a report filed in another project (wrong_repo routing). */
  kick?: (reportId: string, projectId: string) => void;
  reportUrl?: (reportId: string) => string;
  now?: () => Date;
  /**
   * Reads a commit an agent named (ADR 0082) from the project's repos.
   * Default: GitHub, with each repo's own token. Null: not found or unreadable.
   */
  readCommit?: (db: SupabaseClient, projectId: string, sha: string) => Promise<NamedCommit | null>;
}

export interface NamedCommit {
  sha: string;
  committedAt: string | null;
  files: string[];
  onDefaultBranch: boolean;
}

export interface VerdictSentryResult {
  done: Array<{ issueId: string; actions: string[] }>;
  failed: Array<{ issueId: string; error: string }>;
  routed: Array<{ issueId: string; projectId: string; reportId: string | null }>;
  skipped?: 'no_links' | 'no_credentials' | 'off';
}

/** Statuses a report can leave for `resolved` when an agent finds the bug already gone. */
const RESOLVABLE_REPORT_STATUSES = ['new', 'queued', 'pending', 'submitted', 'classified', 'triaged', 'grouped', 'fixing', 'in_progress', 'reopened'];

/** Another attempt or PR still open for the report (merged ones excluded). */
const OPEN_ATTEMPT_FILTER = 'status.in.(queued,running),pr_state.in.(open,draft),and(pr_url.not.is.null,pr_state.is.null)';

async function fixEvent(
  db: SupabaseClient,
  row: { attemptId: string; projectId: string; kind: string; status: 'ok' | 'fail'; label: string; detail?: string | null; dedupeKey: string; payload?: Record<string, unknown> },
): Promise<void> {
  const { error } = await db.from('fix_events').insert({
    fix_attempt_id: row.attemptId,
    project_id: row.projectId,
    kind: row.kind,
    status: row.status,
    label: row.label,
    detail: row.detail ?? null,
    at: new Date().toISOString(),
    dedupe_key: row.dedupeKey,
    payload: row.payload ?? null,
  });
  if (error && error.code !== '23505') log.error('fix_events insert failed for an agent verdict', { attemptId: row.attemptId, err: error.message });
}

/** The agent's reason, safe to post: one line, no mentions, bounded. @internal Exported for unit tests. */
export function verdictReasonText(reason: string | null | undefined): string {
  // Model output that may quote the report: emails, tokens and the like are scrubbed before it leaves for Sentry.
  const flat = scrubPii(String(reason ?? ''))
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/@/g, '(at)')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > 300 ? `${flat.slice(0, 299).trimEnd()}…` : flat;
}

/** The comment Mushi leaves on the Sentry issue. @internal Exported for unit tests. */
export function verdictCommentText(category: NoPrCategory, reason: string, reportUrl: string, archived: boolean): string {
  const said = reason ? ` It said: "${reason}"` : '';
  const head =
    category === 'already_fixed'
      ? `Mushi Mushi's fix agent says this is already fixed, but nothing has confirmed it yet, so the issue stays open.${said}`
      : category === 'not_actionable'
      ? `Mushi Mushi's fix agent found nothing in the code it can tie this issue to.${said}`
      : category === 'needs_human'
        ? `Mushi Mushi's fix agent stopped: this needs a person to decide or check.${said}`
        : `Mushi Mushi's fix agent says the code for this issue is in another repository.${said}`;
  const tail = archived ? ' Archived until it escalates: Sentry brings it back if it gets worse.' : '';
  // The quoted reason is the agent's own words (EU AI Act Art. 50(2)).
  const ai = reason ? `\n${aiNotice(AI_PART.reason)}` : '';
  return `${head}${tail}\nMushi report: ${reportUrl}${ai}`;
}

interface VerdictSettings {
  comments: boolean;
  archiveNotActionable: boolean;
  assignee: string | null;
}

async function loadVerdictSettings(db: SupabaseClient, projectId: string): Promise<VerdictSettings> {
  const fallback: VerdictSettings = { comments: true, archiveNotActionable: true, assignee: null };
  try {
    const { data, error } = await db
      .from('project_settings')
      .select('sentry_verdict_comments, sentry_archive_not_actionable, sentry_assignee')
      .eq('project_id', projectId)
      .maybeSingle();
    if (error || !data) return fallback;
    const row = data as Record<string, unknown>;
    return {
      comments: row.sentry_verdict_comments !== false,
      archiveNotActionable: row.sentry_archive_not_actionable !== false,
      assignee: typeof row.sentry_assignee === 'string' && row.sentry_assignee.trim() ? row.sentry_assignee.trim() : null,
    };
  } catch {
    return fallback;
  }
}

interface LinkRow {
  id: string;
  external_id: string;
  archived_at: string | null;
  sentry_project_slug: string | null;
}

/** Claim the one comment for (project, issue, verdict). False when it was already made. */
/**
 * The `sentry_verdict_notes.verdict` of the needs_human assignment, claimed
 * apart from the comment so a refused assignment is retried on the next
 * verdict without a second comment.
 */
const ASSIGN_CLAIM = 'assign';

async function claimNote(db: SupabaseClient, target: VerdictTarget, issueId: string, verdict: string): Promise<'claimed' | 'taken' | 'error'> {
  const { error } = await db.from('sentry_verdict_notes').insert({
    project_id: target.projectId,
    external_id: issueId,
    verdict,
    report_id: target.reportId,
    fix_attempt_id: target.attemptId,
  });
  if (!error) return 'claimed';
  if (error.code === '23505') return 'taken';
  log.error('Sentry verdict claim failed', { projectId: target.projectId, issueId, verdict, err: error.message });
  return 'error';
}

async function releaseNote(db: SupabaseClient, target: VerdictTarget, issueId: string, verdict: string): Promise<void> {
  const { error } = await db
    .from('sentry_verdict_notes')
    .delete()
    .eq('project_id', target.projectId)
    .eq('external_id', issueId)
    .eq('verdict', verdict);
  if (error) log.error('Sentry verdict claim not released', { projectId: target.projectId, issueId, verdict, err: error.message });
}

function defaultKick(reportId: string, projectId: string): void {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return;
  const run = fetch(`${url}/functions/v1/fast-filter`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ reportId, projectId }),
    signal: AbortSignal.timeout(60_000),
  })
    .then((res) => {
      if (!res.ok) log.warn('Classification kick for a routed Sentry issue failed', { reportId, status: res.status });
    })
    .catch((err) => log.warn('Classification kick for a routed Sentry issue failed', { reportId, err: String(err) }));
  (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime?.waitUntil(run);
}

/**
 * File a Sentry issue that was misfiled under `target.projectId` in the Mushi
 * project that owns its Sentry project, through the normal intake (deduped:
 * an issue that project already has answers `linked`).
 */
async function routeMisfiledIssue(
  db: SupabaseClient,
  target: VerdictTarget,
  link: LinkRow,
  slug: string,
  creds: SentryCredentials,
  deps: VerdictDeps,
): Promise<{ projectId: string; reportId: string | null } | null> {
  const decision = await resolveSentryTenant(db, target.projectId, slug);
  if (decision.action !== 'route') return null;
  const issue = await getSentryIssue(creds.token, creds.orgSlug, link.external_id, deps.fetchImpl);
  let event: SentryRestEvent | null = null;
  try {
    event = await getLatestSentryEvent(creds.token, creds.orgSlug, link.external_id, deps.fetchImpl);
  } catch (err) {
    if (!(err instanceof SentryApiError && err.status === 404)) throw err;
  }
  const { ingestSentryError } = await import('./sentry-ingest.ts');
  const result = await ingestSentryError(db, {
    projectId: decision.projectId,
    event: restEventToWebhookEvent(issue, event),
    issue: {
      id: String(issue.id),
      shortId: issue.shortId,
      title: issue.title,
      culprit: issue.culprit,
      level: issue.level,
      permalink: issue.permalink,
      lastSeen: issue.lastSeen,
      platform: issue.platform,
      count: issue.count,
      userCount: issue.userCount,
      project: issue.project ?? null,
    },
    triggerClassification: deps.kick ?? defaultKick,
    intake: 'import',
    sentryProjectSlug: slug,
  });
  return { projectId: decision.projectId, reportId: result.reportId ?? null };
}

/**
 * Tell Sentry what the agent decided (not_actionable, needs_human,
 * wrong_repo). See the file header. Never throws.
 */
export async function applyVerdictToSentry(
  db: SupabaseClient,
  target: VerdictTarget,
  verdict: { category: NoPrCategory; reason: string | null },
  deps: VerdictDeps = {},
): Promise<VerdictSentryResult> {
  const result: VerdictSentryResult = { done: [], failed: [], routed: [] };
  try {
    const readLinks = (columns: string) =>
      db
        .from('report_external_issues')
        .select(columns)
        .eq('report_id', target.reportId)
        .eq('project_id', target.projectId)
        .eq('system', 'sentry')
        .is('resolved_at', null);
    let { data, error } = await readLinks('id, external_id, archived_at, sentry_project_slug');
    // sentry_project_slug before its migration: each link is looked up instead.
    if (isMissingColumn(error)) ({ data, error } = await readLinks('id, external_id, archived_at'));
    if (error) throw new Error(`report_external_issues lookup failed: ${error.message}`);
    const links = ((data ?? []) as unknown as LinkRow[]).filter((l) => /^\d+$/.test(l.external_id));
    if (links.length === 0) return { ...result, skipped: 'no_links' };

    const settings = await loadVerdictSettings(db, target.projectId);
    const archive = verdict.category === 'not_actionable' && settings.archiveNotActionable;
    const assign = verdict.category === 'needs_human' ? settings.assignee : null;
    if (!settings.comments && !archive && !assign && verdict.category !== 'wrong_repo') return { ...result, skipped: 'off' };

    const creds = await (deps.credentials ?? loadSentryCredentials)(db, target.projectId);
    if (!creds) {
      log.warn('Agent verdict not sent to Sentry: no Sentry token for this project', { projectId: target.projectId, reportId: target.reportId });
      await fixEvent(db, {
        attemptId: target.attemptId,
        projectId: target.projectId,
        kind: 'pr_state_changed',
        status: 'fail',
        label: 'Verdict not sent to Sentry',
        detail: 'No Sentry auth token / org slug for this project. Add them in Integrations → Sentry.',
        dedupeKey: `sentry_verdict_fail:${verdict.category}:no_credentials`,
      });
      return { ...result, skipped: 'no_credentials' };
    }

    let allowed: string[];
    try {
      allowed = await loadAllowedSentrySlugs(db, target.projectId);
    } catch (err) {
      log.error('Agent verdict not sent to Sentry: the project Sentry settings could not be read', { projectId: target.projectId, err: String(err).slice(0, 200) });
      return { ...result, failed: links.map((l) => ({ issueId: l.external_id, error: 'settings_unreadable' })) };
    }
    const lookup = async (issueId: string) => (await getSentryIssue(creds.token, creds.orgSlug, issueId, deps.fetchImpl)).project?.slug ?? null;
    const reason = verdictReasonText(verdict.reason);
    const reportUrl = (deps.reportUrl ?? ((id: string) => consolePageUrl(`reports/${id}`)))(target.reportId);

    for (const link of links) {
      const ownership = await sentryLinkOwnership(db, { projectId: target.projectId, link, allowed, lookupSlug: lookup });
      const slug = link.sentry_project_slug ?? null;
      if (ownership === 'gone') continue; // Sentry no longer has it: nothing to say.
      if (ownership === 'unknown') {
        // Fail closed (ADR 0076): with no confirmed Sentry project, nothing is
        // written. The next verdict, or the backfill, asks Sentry again.
        await fixEvent(db, {
          attemptId: target.attemptId,
          projectId: target.projectId,
          kind: 'pr_state_changed',
          status: 'fail',
          label: `Sentry issue ${link.external_id}: verdict not sent`,
          detail: 'Mushi Mushi could not confirm that this Sentry issue belongs to one of this app’s Sentry projects, so it wrote nothing. It asks Sentry again next time.',
          dedupeKey: `sentry_verdict_unconfirmed:${verdict.category}:${link.external_id}`,
        });
        result.failed.push({ issueId: link.external_id, error: 'project_unconfirmed' });
        continue;
      }
      if (ownership === 'foreign') {
        // Another app's issue misfiled here (ADR 0076): never written to from
        // this project. A wrong_repo verdict files it where it belongs.
        if (verdict.category === 'wrong_repo' && slug) {
          try {
            const routed = await routeMisfiledIssue(db, target, link, slug, creds, deps);
            if (routed) {
              result.routed.push({ issueId: link.external_id, ...routed });
              await fixEvent(db, {
                attemptId: target.attemptId,
                projectId: target.projectId,
                kind: 'pr_state_changed',
                status: 'ok',
                label: `Sentry issue ${link.external_id} filed under its own project`,
                detail: `It belongs to Sentry project "${slug}", which another Mushi Mushi project in this organization owns.`,
                dedupeKey: `sentry_verdict_routed:${link.external_id}`,
                payload: { toProjectId: routed.projectId, reportId: routed.reportId },
              });
            }
          } catch (err) {
            const message = String(err instanceof Error ? err.message : err).slice(0, 300);
            log.error('Filing a misfiled Sentry issue under its own project failed', { projectId: target.projectId, issueId: link.external_id, err: message });
            result.failed.push({ issueId: link.external_id, error: message });
          }
        } else {
          log.warn('Agent verdict not sent: the Sentry issue belongs to another Sentry project', { projectId: target.projectId, issueId: link.external_id, slug });
        }
        continue;
      }

      const archiveThis = archive && !link.archived_at;
      const wantNote = settings.comments || archiveThis;
      if (!wantNote && !assign) continue;
      // Two claims: the comment/archive once per (issue, verdict), and the
      // assignment on its own, so a refused assignment is tried again on the
      // next verdict without repeating the comment.
      const noteClaim = wantNote ? await claimNote(db, target, link.external_id, verdict.category) : 'taken';
      const assignClaim = assign ? await claimNote(db, target, link.external_id, ASSIGN_CLAIM) : 'taken';
      if (noteClaim === 'error' || assignClaim === 'error') {
        if (noteClaim === 'claimed') await releaseNote(db, target, link.external_id, verdict.category);
        if (assignClaim === 'claimed') await releaseNote(db, target, link.external_id, ASSIGN_CLAIM);
        result.failed.push({ issueId: link.external_id, error: 'claim_failed' });
        continue;
      }
      const doNote = noteClaim === 'claimed';
      const doAssign = assignClaim === 'claimed';
      if (!doNote && !doAssign) continue;

      const actions: string[] = [];
      try {
        if (doNote && archiveThis) {
          await archiveSentryIssue(creds.token, creds.orgSlug, link.external_id, deps.fetchImpl);
          actions.push('archived');
          const { error: stampErr } = await db.from('report_external_issues').update({ archived_at: (deps.now?.() ?? new Date()).toISOString() }).eq('id', link.id);
          if (stampErr) log.error('Sentry issue archived but archived_at stamp failed', { linkId: link.id, err: stampErr.message });
        }
        if (doNote && settings.comments) {
          await commentOnSentryIssue(
            creds.token,
            creds.orgSlug,
            link.external_id,
            verdictCommentText(verdict.category, reason, reportUrl, archiveThis),
            deps.fetchImpl,
          );
          actions.push('commented');
        }
      } catch (err) {
        const message = String(err instanceof Error ? err.message : err).slice(0, 300);
        log.error('Agent verdict not sent to Sentry', { projectId: target.projectId, issueId: link.external_id, verdict: verdict.category, err: message });
        // Not said: the next verdict on this issue tries again (the assignment too).
        await releaseNote(db, target, link.external_id, verdict.category);
        if (doAssign) await releaseNote(db, target, link.external_id, ASSIGN_CLAIM);
        await fixEvent(db, {
          attemptId: target.attemptId,
          projectId: target.projectId,
          kind: 'pr_state_changed',
          status: 'fail',
          label: `Sentry issue ${link.external_id}: verdict not sent`,
          detail: `${message}. The token needs event:write.`,
          dedupeKey: `sentry_verdict_fail:${verdict.category}:${link.external_id}`,
        });
        result.failed.push({ issueId: link.external_id, error: message });
        continue;
      }
      if (doAssign && assign) {
        try {
          await assignSentryIssue(creds.token, creds.orgSlug, link.external_id, assign, deps.fetchImpl);
          actions.push('assigned');
        } catch (err) {
          const message = String(err instanceof Error ? err.message : err).slice(0, 300);
          log.error('Assigning the Sentry issue failed', { projectId: target.projectId, issueId: link.external_id, err: message });
          // Not assigned: the next verdict on this issue tries the assignment again.
          await releaseNote(db, target, link.external_id, ASSIGN_CLAIM);
          await fixEvent(db, {
            attemptId: target.attemptId,
            projectId: target.projectId,
            kind: 'pr_state_changed',
            status: 'fail',
            label: `Sentry issue ${link.external_id}: not assigned`,
            detail: `${message}. Check the Sentry assignee in Integrations → Sentry (user:<id>, team:<id>, a username or an email).`,
            dedupeKey: `sentry_verdict_assign_fail:${link.external_id}`,
          });
          result.failed.push({ issueId: link.external_id, error: `assign: ${message}` });
        }
      }
      // Only a retried assignment, refused again: nothing new is on the issue.
      if (actions.length === 0) continue;
      await fixEvent(db, {
        attemptId: target.attemptId,
        projectId: target.projectId,
        kind: 'pr_state_changed',
        status: 'ok',
        label: `Sentry issue ${link.external_id}: ${actions.join(', ')}`,
        detail: `The agent's verdict (${verdict.category.replace('_', ' ')}) is on the Sentry issue.`,
        dedupeKey: doNote ? `sentry_verdict:${verdict.category}:${link.external_id}` : `sentry_verdict_assigned:${link.external_id}`,
        payload: { verdict: verdict.category, actions },
      });
      result.done.push({ issueId: link.external_id, actions });
    }
  } catch (err) {
    log.error('Agent verdict not sent to Sentry', { projectId: target.projectId, reportId: target.reportId, err: String(err).slice(0, 300) });
    result.failed.push({ issueId: '*', error: String(err).slice(0, 300) });
  }
  return result;
}

const REPORT_PROOF_COLUMNS = 'id, source, created_at, summary, description, component, stage2_analysis';

interface ProofReport {
  id: string;
  source: string | null;
  created_at: string | null;
  summary: string | null;
  description: string | null;
  component: string | null;
  stage2_analysis: { rootCause?: string | null; suggestedFix?: string | null; files?: unknown } | null;
}

/** A named commit, read from the project's own repos (primary first, at most 3). */
async function readCommitFromProjectRepos(db: SupabaseClient, projectId: string, sha: string): Promise<NamedCommit | null> {
  const refs = (await connectedRepoRefs(db as never, projectId)).slice(0, 3) as GithubRepoRef[];
  if (refs.length === 0) return null;
  const tokenFor = await repoTokenResolver(db as never, projectId);
  for (const ref of refs) {
    const token = await tokenFor(ref);
    if (!token) continue;
    const commit = await readNamedCommit(token, ref, sha);
    if (commit) return commit;
  }
  return null;
}

/** A site-watch report whose every watched page loaded cleanly after it was filed. */
async function siteWatchProof(db: SupabaseClient, report: Pick<ProofReport, 'id' | 'source' | 'created_at'>): Promise<AlreadyFixedProof | null> {
  if (report.source !== 'site_watch') return null;
  const { data: pages } = await db.from('site_watch_pages').select('resolved_at').eq('report_id', report.id);
  const rows = (pages ?? []) as Array<{ resolved_at: string | null }>;
  const filed = Date.parse(report.created_at ?? '');
  const cleanSince = (at: string | null) => !!at && (!Number.isFinite(filed) || Date.parse(at) > filed);
  if (rows.length === 0 || !rows.every((r) => cleanSince(r.resolved_at))) return null;
  return { kind: 'site_watch_recheck', detail: 'the site watch loaded the page cleanly again after the report was filed' };
}

/**
 * Proof that an `already_fixed` verdict is true (ADR 0082), or what was
 * missing. The site-watch re-check first (free), then each commit the agent
 * named, read from GitHub. @internal Exported for unit tests.
 */
export async function findAlreadyFixedProof(
  db: SupabaseClient,
  target: VerdictTarget,
  reason: string | null,
  deps: Pick<VerdictDeps, 'readCommit'> = {},
): Promise<{ proof: AlreadyFixedProof | null; missing: string }> {
  const { data, error } = await db.from('reports').select(REPORT_PROOF_COLUMNS).eq('id', target.reportId).eq('project_id', target.projectId).maybeSingle();
  if (error || !data) return { proof: null, missing: 'the report could not be read' };
  const report = data as unknown as ProofReport;
  const site = await siteWatchProof(db, report);
  if (site) return { proof: site, missing: '' };
  // A security finding closes only on its own re-test (ADR 0095): a commit can
  // land without its migration being applied to the live database.
  if (report.source === 'security_check') {
    return { proof: null, missing: 'a security finding closes only when the security check re-tests it and it no longer reproduces' };
  }
  // The same for the AI and agents scan (ADR 0101): a full re-scan proves it, a commit does not.
  if (report.source === 'ai_scan') {
    return { proof: null, missing: 'an AI and agents finding closes only when a full re-scan no longer finds it' };
  }
  const commits = namedCommits(reason);
  if (commits.length === 0) {
    return {
      proof: null,
      missing: report.source === 'site_watch' ? 'the site watch still sees the page broken, and the agent named no commit' : 'the agent named no commit that fixed it',
    };
  }
  const named = filesNamedByReport(report);
  let missing = '';
  for (const sha of commits) {
    const commit = await (deps.readCommit ?? readCommitFromProjectRepos)(db, target.projectId, sha).catch(() => null);
    if (!commit) {
      missing ||= `commit ${sha.slice(0, 9)} was not found in this app's repositories`;
      continue;
    }
    const verdict = judgeNamedCommit(commit, { createdAt: report.created_at, named });
    if (verdict.ok) return { proof: { kind: 'commit', detail: verdict.detail }, missing: '' };
    missing ||= verdict.reason;
  }
  return { proof: null, missing };
}

/**
 * An `already_fixed` verdict with no proof (ADR 0082): the report stays as it
 * is, the attempt says what was missing, and each linked Sentry issue gets one
 * comment instead of being resolved. The bug page reads the verdict as "The
 * coding agent says this is already fixed. Check it, then close the bug."
 */
async function parkAlreadyFixed(db: SupabaseClient, target: VerdictTarget, reason: string | null, missing: string, deps: VerdictDeps): Promise<void> {
  await fixEvent(db, {
    attemptId: target.attemptId,
    projectId: target.projectId,
    kind: 'completed',
    status: 'ok',
    label: 'Says already fixed, waiting to confirm',
    detail: `The agent says this is already fixed, but nothing confirmed it: ${missing}. The report stays open; close it once you have checked.`.slice(0, 500),
    dedupeKey: `already-fixed-parked:${target.attemptId}`,
    payload: { agent: target.agent, verdict: 'already_fixed', missing },
  });
  await applyVerdictToSentry(db, target, { category: 'already_fixed', reason }, deps);
}

/**
 * The agent found the bug already gone (no PR). With proof (ADR 0082) the
 * report is marked `resolved` (not `fixed`: nothing merged), unless another
 * attempt or an open PR is still live for it. On 2026-10-24 nine critical
 * site-watch reports stayed open for days after this verdict; the site-watch
 * re-check is proof, so those still close. Without proof the report is
 * parked ("says fixed, waiting to confirm"). The reporter is not told: no fix
 * shipped. A recurrence files or reopens a report as usual. `opts.proof` is
 * proof the caller already holds (the site-watch poll).
 */
export async function resolveAlreadyFixed(
  db: SupabaseClient,
  target: VerdictTarget,
  now: string,
  deps: VerdictDeps = {},
  opts: { reason?: string | null; proof?: AlreadyFixedProof | null } = {},
): Promise<'resolved' | 'deferred' | 'parked' | 'not_open' | 'error'> {
  try {
    const { count } = await db
      .from('fix_attempts')
      .select('id', { count: 'exact', head: true })
      .eq('report_id', target.reportId)
      .neq('id', target.attemptId)
      .is('merged_at', null)
      .or(OPEN_ATTEMPT_FILTER);
    // Another attempt or PR is still open: applyDeferredAlreadyFixed finishes
    // this when it closes without a merge.
    if ((count ?? 0) > 0) return 'deferred';
    const found = opts.proof ? { proof: opts.proof, missing: '' } : await findAlreadyFixedProof(db, target, opts.reason ?? null, deps);
    if (!found.proof) {
      await parkAlreadyFixed(db, target, opts.reason ?? null, found.missing, deps);
      return 'parked';
    }
    const proof = found.proof;
    const { data: changed } = await db
      .from('reports')
      .update({ status: 'resolved', updated_at: now })
      .eq('id', target.reportId)
      .eq('project_id', target.projectId)
      .in('status', RESOLVABLE_REPORT_STATUSES)
      .select('id');
    if (!changed || (changed as unknown[]).length === 0) return 'not_open';
    await fixEvent(db, {
      attemptId: target.attemptId,
      projectId: target.projectId,
      kind: 'completed',
      status: 'ok',
      label: 'Resolved: already fixed, and confirmed',
      detail: `No pull request was needed: ${proof.detail}. The report reopens if the bug comes back.`.slice(0, 500),
      dedupeKey: `already-fixed-resolved:${target.attemptId}`,
      payload: { agent: target.agent, verdict: 'already_fixed', proof: proof.kind },
    });
    // This write skips report-transition, so close the Sentry side here too.
    // Without it a report imported from Sentry read resolved in Mushi while
    // Sentry kept listing the issue (GLOT-IT-BE, TSUMAGOI-35, 2026-10-30).
    // A recurrence regresses the Sentry issue and reopens the report.
    const resolveInput = {
      projectId: target.projectId,
      reportId: target.reportId,
      fixAttemptId: target.attemptId,
      prUrl: null,
      note: `it is already fixed (${proof.detail}), so no pull request was needed.`,
    };
    const sentry = deps.credentials || deps.fetchImpl
      ? await resolveLinkedSentryIssues(db, resolveInput, { credentials: deps.credentials, fetchImpl: deps.fetchImpl })
      : await resolveLinkedSentryIssues(db, resolveInput);
    // The report is resolved either way; a Sentry failure is logged, never undone.
    if (sentry?.failed?.length) log.error('Sentry resolve on already-fixed failed', { reportId: target.reportId, failed: sentry.failed });
    return 'resolved';
  } catch (err) {
    log.error('already-fixed report not resolved', { reportId: target.reportId, err: err instanceof Error ? err.message : String(err) });
    return 'error';
  }
}

async function latestNoPrVerdict(db: SupabaseClient, reportId: string, projectId: string) {
  const { data, error } = await db
    .from('fix_attempts')
    .select('id, agent, failure_category, completed_at, error')
    .eq('report_id', reportId)
    .eq('project_id', projectId)
    .eq('status', 'failed')
    // The latest no-PR verdict, whatever other failures came after it.
    .in('failure_category', ['already_fixed', 'wrong_repo', 'not_actionable', 'needs_human'])
    .order('completed_at', { ascending: false, nullsFirst: false })
    .limit(1);
  if (error) throw new Error(error.message);
  return ((data ?? []) as Array<{ id: string; agent: string | null; failure_category: string | null; completed_at: string | null; error: string | null }>)[0] ?? null;
}

async function verdictResolved(db: SupabaseClient, attemptId: string): Promise<boolean> {
  const { data } = await db.from('fix_events').select('id').eq('fix_attempt_id', attemptId).eq('dedupe_key', `already-fixed-resolved:${attemptId}`).limit(1);
  return Array.isArray(data) && data.length > 0;
}

/** The agent's reason from the attempt's `error` ("Agent found nothing to change: <reason>"). @internal Exported for unit tests. */
export function reasonFromVerdictError(error: string | null | undefined): string | null {
  const text = String(error ?? '');
  const i = text.indexOf(':');
  return i >= 0 ? text.slice(i + 1).trim() || null : text.trim() || null;
}

/**
 * The site watch loaded a filed page cleanly again (site-watch.ts). When the
 * report's latest agent verdict is an `already_fixed` that was parked, that
 * verdict is now confirmed and the report is resolved (ADR 0082). A report
 * with no such verdict stays open for a person. Never throws.
 */
export async function confirmAlreadyFixedBySiteCheck(
  db: SupabaseClient,
  input: { reportId: string; projectId: string },
  deps: VerdictDeps = {},
): Promise<'resolved' | 'deferred' | 'parked' | 'not_open' | 'error' | 'no_verdict'> {
  try {
    const latest = await latestNoPrVerdict(db, input.reportId, input.projectId);
    if (!latest || latest.failure_category !== 'already_fixed') return 'no_verdict';
    if (await verdictResolved(db, latest.id)) return 'no_verdict';
    const { data: report } = await db.from('reports').select('id, source, created_at').eq('id', input.reportId).eq('project_id', input.projectId).maybeSingle();
    // Another of its pages is still broken: it stays parked, nothing written.
    const proof = report ? await siteWatchProof(db, report as Pick<ProofReport, 'id' | 'source' | 'created_at'>) : null;
    if (!proof) return 'parked';
    return await resolveAlreadyFixed(
      db,
      { attemptId: latest.id, reportId: input.reportId, projectId: input.projectId, agent: latest.agent ?? 'unknown' },
      (deps.now?.() ?? new Date()).toISOString(),
      deps,
      { proof },
    );
  } catch (err) {
    log.error('Site-check confirmation of an already-fixed verdict failed', { reportId: input.reportId, err: String(err).slice(0, 300) });
    return 'error';
  }
}

/**
 * One no-PR verdict, whichever agent reached it. Never throws.
 */
export async function applyNoPrVerdict(
  db: SupabaseClient,
  target: VerdictTarget,
  verdict: { category: NoPrCategory; reason: string | null },
  deps: VerdictDeps = {},
): Promise<void> {
  if (verdict.category === 'already_fixed') {
    await resolveAlreadyFixed(db, target, (deps.now?.() ?? new Date()).toISOString(), deps, { reason: verdict.reason });
    return;
  }
  await applyVerdictToSentry(db, target, { category: verdict.category, reason: verdict.reason }, deps);
  if (verdict.category === 'not_actionable') await closeOnVerdict(db, target, { category: 'not_actionable', reason: verdict.reason }, deps);
  if (verdict.category === 'wrong_repo') await rerouteWrongRepo(db, target, verdict.reason, deps);
}

/** The agent found nothing in the code to change: the r8 ledger counts it as a false finding. */
const NOT_ACTIONABLE_CLOSED_REASON = 'not_reproducible';

/**
 * "The code is in another repository" (2026-12-17). On 2026-12-16 that answer closed five verified
 * backend bugs whose fixes had gone to the app's frontend repository. It says nothing about the bug,
 * so it never closes the report:
 *   - another linked repository is untried: the same job, once, goes there (same instructions, same
 *     payer, the same gates in fix-worker);
 *   - otherwise the report goes back in line with the reason.
 * Another attempt or open pull request on the report leaves it alone. Never throws.
 */
async function rerouteWrongRepo(
  db: SupabaseClient,
  target: VerdictTarget,
  reason: string | null,
  deps: VerdictDeps = {},
): Promise<'rerouted' | 'back_in_line' | 'open_work' | 'error'> {
  const must = <T>(r: { data: T; error: { message: string } | null }): T => {
    if (r.error) throw new Error(r.error.message);
    return r.data;
  };
  try {
    const { count, error: openErr } = await db
      .from('fix_attempts')
      .select('id', { count: 'exact', head: true })
      .eq('report_id', target.reportId)
      .neq('id', target.attemptId)
      .is('merged_at', null)
      .or(OPEN_ATTEMPT_FILTER);
    if (openErr) throw new Error(openErr.message);
    if ((count ?? 0) > 0) return 'open_work';
    const [repoRes, reportRes, attemptRes, jobRes] = await Promise.all([
      db.from('project_repos').select('id, repo_url, is_primary, path_globs').eq('project_id', target.projectId),
      db.from('reports').select('status, reopened_at, component, title, summary, description, root_cause:stage2_analysis->>rootCause, suggested_fix:stage2_analysis->>suggestedFix').eq('id', target.reportId).eq('project_id', target.projectId).maybeSingle(),
      db.from('fix_attempts').select('id, created_at').eq('report_id', target.reportId).eq('failure_category', 'wrong_repo').limit(50),
      db.from('fix_dispatch_jobs').select('id, fix_attempt_id, requested_by, inventory_action_node_id, dispatch_metadata').eq('project_id', target.projectId).eq('report_id', target.reportId).order('created_at', { ascending: false }).limit(50),
    ]);
    const repos = (must(repoRes) ?? []) as LinkedRepo[];
    const report = must(reportRes) as (RepoEvidence & { status?: string | null; reopened_at?: string | null }) | null;
    if (!report) return 'error';
    type Job = { id: string; fix_attempt_id: string | null; requested_by: string | null; inventory_action_node_id: string | null; dispatch_metadata: Record<string, unknown> | null };
    const jobs = (must(jobRes) ?? []) as Job[];
    // A reopen is a new start: an answer from before it no longer rules a repository out.
    const since = Date.parse(report.reopened_at ?? '');
    const said = new Set([
      target.attemptId,
      ...((must(attemptRes) ?? []) as Array<{ id: string; created_at: string | null }>).filter((a) => !(Date.parse(a.created_at ?? '') <= since)).map((a) => a.id),
    ]);
    const primary = repos.find((r) => r.is_primary)?.id ?? repos[0]?.id ?? null;
    const ran = jobs.filter((j) => j.fix_attempt_id && said.has(j.fix_attempt_id));
    const mine = ran.find((j) => j.fix_attempt_id === target.attemptId) ?? null;
    // A local worker's answer has no job: its clone is not known here, so the primary one counts as tried.
    const tried = new Set([...ran.map((j) => dispatchRepoId(j.dispatch_metadata) ?? primary), ...(mine ? [] : [primary])].filter((x): x is string => !!x));
    const meta = mine?.dispatch_metadata ?? {};
    const next = afterWrongRepo({ repos, tried, canReroute: !!mine && !meta.rerouted_from && !meta.ask_id, reason, report });
    const note = verdictReasonText(reason);
    if (next.do === 'reroute') {
      const { target_repo_id: _t, target_repo_url: _u, routed_why: _w, ...kept } = meta;
      const { error } = await db.from('fix_dispatch_jobs').insert({
        project_id: target.projectId,
        report_id: target.reportId,
        ...(mine!.requested_by ? { requested_by: mine!.requested_by } : {}),
        ...(mine!.inventory_action_node_id ? { inventory_action_node_id: mine!.inventory_action_node_id } : {}),
        skill: 'dispatch_fix',
        // The dispatch sweeper (every minute) starts it.
        status: 'queued',
        dispatch_metadata: { ...kept, routed_repo_id: next.repo.id, rerouted_from: target.attemptId },
      });
      if (error) throw new Error(error.message);
      const to = repoNames(next.repo.repo_url)?.slug ?? next.repo.repo_url;
      await fixEvent(db, {
        attemptId: target.attemptId,
        projectId: target.projectId,
        kind: 'completed',
        status: 'ok',
        label: "Sent to the app's other repository",
        detail: `The coding agent says the code is in another repository, so the same fix goes to ${to}. Its evidence: ${note || 'it left no notes'}.`.slice(0, 500),
        dedupeKey: `wrong-repo-reroute:${target.attemptId}`,
        payload: { agent: target.agent, verdict: 'wrong_repo', repo: to },
      });
      return 'rerouted';
    }
    const at = (deps.now?.() ?? new Date()).toISOString();
    const why = `autofix_blocked: ${next.why}`.slice(0, 500);
    must(await db.from('reports').update({ processing_error: why, updated_at: at }).eq('id', target.reportId).eq('project_id', target.projectId).select('id'));
    must(await db.from('reports').update({ status: 'classified', updated_at: at }).eq('id', target.reportId).eq('project_id', target.projectId).in('status', ['fixing', 'in_progress']).select('id'));
    await fixEvent(db, {
      attemptId: target.attemptId,
      projectId: target.projectId,
      kind: 'completed',
      status: 'ok',
      label: 'Back in line: no linked repository has the code',
      detail: `${next.why}${note ? ` Its evidence: ${note}.` : ''}`.slice(0, 500),
      dedupeKey: `wrong-repo-back:${target.attemptId}`,
      payload: { agent: target.agent, verdict: 'wrong_repo' },
    });
    return 'back_in_line';
  } catch (err) {
    log.error('wrong-repo verdict not handled; the report stays open', { reportId: target.reportId, err: err instanceof Error ? err.message : String(err) });
    return 'error';
  }
}

/**
 * Signal audit #9 (2026-12-06), release flag `verdict_auto_close` (ring 0
 * first): a `not_actionable` verdict closes the report, with
 * the agent's notes kept as a fix event, instead of waiting in Needs you. On
 * 2026-12-05 eight such rows sat there with nothing for a person to decide.
 * `needs_human` never closes, and `already_fixed` keeps ADR 0082 (proof
 * first, resolveAlreadyFixed). Another attempt or open PR on the report
 * leaves it open. The write skips report-transition; an end user's reporter
 * is told the default line for the reason, recorded with the close
 * (close-notice.ts, 2026-12-09: no end user's report closes in silence).
 * A person reopens it from the bug page. Never throws.
 */
async function closeOnVerdict(
  db: SupabaseClient,
  target: VerdictTarget,
  verdict: { category: 'not_actionable'; reason: string | null },
  deps: VerdictDeps = {},
): Promise<'closed' | 'flag_off' | 'open_work' | 'not_open' | 'error'> {
  try {
    if (!(await releaseFlagOn(db, target.projectId, 'verdict_auto_close'))) return 'flag_off';
    const { count, error: openErr } = await db
      .from('fix_attempts')
      .select('id', { count: 'exact', head: true })
      .eq('report_id', target.reportId)
      .neq('id', target.attemptId)
      .is('merged_at', null)
      .or(OPEN_ATTEMPT_FILTER);
    if (openErr) throw new Error(openErr.message);
    if ((count ?? 0) > 0) return 'open_work';
    const nowDate = deps.now?.() ?? new Date();
    const now = nowDate.toISOString();
    const closedReason = NOT_ACTIONABLE_CLOSED_REASON;
    const patch: Record<string, unknown> = { status: 'dismissed', closed_reason: closedReason, updated_at: now };
    const { data: before } = await db
      .from('reports')
      .select('status, reporter_token_hash, reporter_kind, source, custom_metadata')
      .eq('id', target.reportId)
      .eq('project_id', target.projectId)
      .maybeSingle();
    const closeNotice = before
      ? closeNoticeFor({ row: before as never, closedReason, settings: await readReporterUpdateSettings(db, target.projectId), by: 'agent', now: nowDate })
      : null;
    const meta = withCloseNotice((before as { custom_metadata?: unknown } | null)?.custom_metadata, closeNotice);
    if (meta) patch.custom_metadata = meta;
    const write = (row: Record<string, unknown>) =>
      db.from('reports').update(row).eq('id', target.reportId).eq('project_id', target.projectId).in('status', RESOLVABLE_REPORT_STATUSES).select('id');
    let { data: changed, error } = await write({ ...patch, closed_via: 'agent' });
    // Before migration 20261202110000 there is no closed_via column.
    if (isMissingColumn(error)) ({ data: changed, error } = await write(patch));
    if (error) throw new Error(error.message);
    if (!changed || (changed as unknown[]).length === 0) return 'not_open';
    const token = (before as { reporter_token_hash?: string | null } | null)?.reporter_token_hash ?? null;
    if (closeNotice?.sent && token) {
      const { notifyReportStatusTransition } = await import('./report-status-notify.ts');
      await notifyReportStatusTransition(db, {
        projectId: target.projectId,
        reportId: target.reportId,
        reporterTokenHash: token,
        previousStatus: (before as { status?: string | null }).status ?? null,
        newStatus: 'dismissed',
        closedReason,
        closeNotice,
        // An agent's verdict, not the reporter's doing: no points lost.
        awardDismissPoints: false,
      }).catch((e: unknown) => log.warn('verdict close: reporter notice failed', { reportId: target.reportId, err: String(e) }));
    }
    const why = verdictReasonText(verdict.reason);
    await fixEvent(db, {
      attemptId: target.attemptId,
      projectId: target.projectId,
      kind: 'completed',
      status: 'ok',
      label: 'Closed: nothing in the code to change',
      detail: `The coding agent's evidence: ${why || 'it left no notes'}. Reopen the bug to send it again.`.slice(0, 500),
      dedupeKey: `verdict-auto-close:${target.attemptId}`,
      payload: { agent: target.agent, verdict: verdict.category, flag: 'verdict_auto_close' },
    });
    return 'closed';
  } catch (err) {
    log.error('verdict close failed; the report stays open', { reportId: target.reportId, err: err instanceof Error ? err.message : String(err) });
    return 'error';
  }
}

/**
 * A fix PR closed without a merge: if the report's latest agent verdict was
 * `already_fixed` and it had waited for this PR (resolveAlreadyFixed said
 * `deferred`), resolve it now if there is proof (ADR 0082), else park it. Idempotent: a resolved report is left alone,
 * and the Sentry side only touches open links. Never throws.
 */
export async function applyDeferredAlreadyFixed(
  db: SupabaseClient,
  input: { reportId: string; projectId: string; closedAttemptId: string },
  deps: VerdictDeps = {},
): Promise<'resolved' | 'deferred' | 'parked' | 'not_open' | 'error' | 'no_verdict'> {
  try {
    const latest = await latestNoPrVerdict(db, input.reportId, input.projectId);
    if (!latest || latest.failure_category !== 'already_fixed') return 'no_verdict';
    // Only a verdict that waited for THIS PR: it came while the closed
    // attempt existed, and it was never applied. A verdict applied earlier,
    // or older than the closed attempt (someone dispatched again after it),
    // is history, not a pending decision.
    const { data: closed } = await db.from('fix_attempts').select('created_at').eq('id', input.closedAttemptId).maybeSingle();
    const closedCreated = Date.parse(String((closed as { created_at?: string } | null)?.created_at ?? ''));
    const verdictAt = Date.parse(String(latest.completed_at ?? ''));
    if (!Number.isFinite(closedCreated) || !Number.isFinite(verdictAt) || verdictAt < closedCreated) return 'no_verdict';
    if (await verdictResolved(db, latest.id)) return 'no_verdict';
    return await resolveAlreadyFixed(
      db,
      { attemptId: latest.id, reportId: input.reportId, projectId: input.projectId, agent: latest.agent ?? 'unknown' },
      (deps.now?.() ?? new Date()).toISOString(),
      deps,
      { reason: reasonFromVerdictError(latest.error) },
    );
  } catch (err) {
    log.error('Deferred already-fixed resolve failed', { reportId: input.reportId, err: String(err).slice(0, 300) });
    return 'error';
  }
}
