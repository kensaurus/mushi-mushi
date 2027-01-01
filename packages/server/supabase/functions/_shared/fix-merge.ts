/**
 * Console-initiated and webhook-confirmed PR merge finalization.
 * Keeps fix_attempts, reports, reporter notifications, and billing in sync
 * when a Mushi draft PR lands on the default branch.
 */

import type { getServiceClient } from './db.ts';
import {
  fetchPullRequest,
  markPullRequestReady,
  parseGithubRepoUrl,
  updatePullRequestBranch,
  type GithubRepoRef,
} from './github.ts';
import { log } from './logger.ts';
import { errorForLog } from './log-error.ts';
import { dispatchPluginEventDetached } from './plugins.ts';
import { notifyTeamFixEvent } from './team-notify.ts';
import { notifyReportStatusTransition } from './report-status-notify.ts';
import { resolveExternalIssue } from './integrations.ts';
import { emitProductEvent } from './product-events.ts';
import { decideFirstStep, emitFunnelStep, funnelStepMemo } from './funnel-steps.ts';
import {
  decideFixingReport,
  FIXING_GRACE_MS,
  preFixReportStatus,
  type FixingAttemptView,
  type FoldedInto,
  FOLD_HOLD_MS,
  foldedIntoOf,
} from './fix-loop-status.ts';
import { resolveLinkedSentryIssues } from './sentry-resolve-back.ts';
import { keepAlive } from './background.ts';
import { closeReportPipelines } from './report-pipelines-close.ts';
import { invokeSecurityCheck } from './security-check/invoke.ts';
import { invokeAiScan } from './ai-scan/invoke.ts';
import type { FixAttemptMergeRow } from './fix-closed-unmerged.ts';
import { forEachCombinedChild } from './fix-together-fanout.ts';
import { mergeDecision, recordFixDecision, type Decider } from './fix-decisions.ts';
import { UPKEEP_AGENT, UPKEEP_REPORT_SOURCE, UPKEEP_UNREAD } from './upkeep-link.ts';
import { askTwice, isUpkeepFix, upkeepAmongFixes } from './upkeep-link-db.ts';
import { BUG_GUARD_FLAGS, shipLeavesOpen, withMergedFix } from './bug-guards-ship.ts';
import { releaseFlagOn } from './rollout.ts';
import { OUTSIDE_FIX_AGENT } from './auto-decide.ts';
import { holdUnprovenOutsideMerge } from './outside-fix-proof.ts';
import { HOLD_DECISION_COLUMNS, HOLD_DECISION_TABLE, holdDecisionFromRow, holdState, shippedInBatchEvent, type HoldState } from './fold-holds.ts';

type Db = ReturnType<typeof getServiceClient>;

export { finalizeFixClosedUnmerged, type CloseUnmergedMeta, type FixAttemptMergeRow } from './fix-closed-unmerged.ts';

export type MergeMethod = 'merge' | 'squash' | 'rebase';

export async function mergeGithubPullRequest(
  token: string,
  ref: GithubRepoRef,
  pullNumber: number,
  opts?: {
    mergeMethod?: MergeMethod
    commitTitle?: string
    commitMessage?: string
    /**
     * The head commit the caller checked (ADR 0030: the reviewed commit).
     * GitHub refuses the merge with 409 when the PR's head is no longer it.
     */
    sha?: string | null
  },
): Promise<{ merged: boolean; alreadyMerged: boolean; sha?: string; message?: string; mergedAt?: string | null; headMoved?: boolean; behind?: boolean }> {
  const pr = await fetchPullRequest(token, ref, pullNumber);
  if (pr?.draft) {
    const ready = await markPullRequestReady(token, ref, pullNumber);
    if (!ready.ok) {
      return {
        merged: false,
        alreadyMerged: false,
        message: ready.message ?? 'Pull request is still a draft',
      };
    }
  }

  const res = await fetch(
    `https://api.github.com/repos/${ref.owner}/${ref.repo}/pulls/${pullNumber}/merge`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        merge_method: opts?.mergeMethod ?? 'squash',
        commit_title: opts?.commitTitle,
        commit_message: opts?.commitMessage,
        ...(opts?.sha ? { sha: opts.sha } : {}),
      }),
    },
  );

  if (res.status === 405 || res.status === 422) {
    const body = await res.json().catch(() => ({})) as { message?: string };
    const msg = body.message ?? `GitHub merge rejected (${res.status})`;
    // "not mergeable" is also GitHub's answer for conflicts and blocked or
    // failing required checks, so the message cannot say the PR merged. Ask
    // the PR itself: only `merged === true` lets the caller finalize the fix
    // (mark the report Fixed, meter fixes_succeeded).
    const after = await fetchPullRequest(token, ref, pullNumber).catch(() => undefined);
    const alreadyMerged = after === undefined
      ? /already been merged/i.test(msg)
      : after?.merged === true;
    if (alreadyMerged) {
      // When GitHub actually merged it earlier, keep that time (finalizeFixMerge).
      return { merged: true, alreadyMerged: true, message: msg, mergedAt: after?.mergedAt ?? pr?.mergedAt ?? null };
    }
    // A repo that requires branches to be up to date refuses a PR that is
    // behind its base with "N of N required status checks are expected",
    // which says nothing about the cause (the console showed it raw,
    // 2026-10-24). Update the branch, as the merge queue does, and say so.
    if (after?.mergeableState === 'behind') {
      const updated = await updatePullRequestBranch(token, ref, pullNumber, after.headSha ?? null);
      return {
        merged: false,
        alreadyMerged: false,
        behind: true,
        message: updated
          ? 'The branch was behind the base branch, and this repo requires branches to be up to date before merging. Mushi Mushi updated it with the base branch; CI runs again. Merge once the checks pass.'
          : 'The branch is behind the base branch, and this repo requires branches to be up to date before merging. Update the branch on GitHub (it may have conflicts), then merge once the checks pass.',
      };
    }
    return { merged: false, alreadyMerged: false, message: msg };
  }

  if (res.status === 409) {
    const body = await res.json().catch(() => ({})) as { message?: string };
    // GitHub answers 409 "Head branch was modified" when `sha` no longer
    // matches the PR head: new commits arrived after the check.
    if (opts?.sha && /head branch was modified|sha/i.test(body.message ?? '')) {
      return {
        merged: false,
        alreadyMerged: false,
        headMoved: true,
        message: 'The pull request got new commits after it was checked. Nothing was merged; review the new commits first.',
      };
    }
    return {
      merged: false,
      alreadyMerged: false,
      message: 'Merge conflict — resolve on GitHub first',
    };
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { message?: string };
    throw new Error(body.message ?? `GitHub merge failed: ${res.status}`);
  }

  const body = await res.json() as { merged?: boolean; sha?: string; message?: string };
  return {
    merged: body.merged !== false,
    alreadyMerged: false,
    sha: body.sha,
    message: body.message,
  };
}

/**
 * When the PR merged: GitHub's `merged_at` when the caller has it and it is
 * a real past time, else `now` (the moment Mushi noticed). Without the GitHub
 * App, a merge is noticed by the ci-sync poll minutes later, and
 * report-deploy-live places deploy runs before or after `fix_attempts.merged_at`,
 * so the noticed-at time would misplace a run taken inside that lag.
 */
/** A merge or ship recorded later than this after it happened sends no notice and writes no fixes_succeeded (a billing meter). */
export const LATE_SHIP_UNMETERED_MS = 24 * 3600_000;

export function resolveMergedAt(githubMergedAt: string | null | undefined, now: Date): string {
  const t = githubMergedAt ? Date.parse(githubMergedAt) : NaN;
  if (Number.isNaN(t) || t > now.getTime()) return now.toISOString();
  return new Date(t).toISOString();
}

/** Idempotent post-merge bookkeeping shared by console merge + GitHub webhooks. */
/**
 * New-user path step `first_fix_merged` (_shared/funnel-steps.ts): only when
 * no other attempt of the project was ever merged, so an app with a merge
 * history is not stamped "first" by its next merge. Never throws.
 */
async function emitFirstFixMerged(db: Db, attempt: FixAttemptMergeRow, actorUserId: string | null): Promise<void> {
  if (!funnelStepMemo.claim('first_fix_merged', attempt.project_id)) return;
  try {
    const { count, error } = await db
      .from('fix_attempts')
      .select('id', { count: 'exact', head: true })
      .eq('project_id', attempt.project_id)
      .not('shipped_at', 'is', null)
      // Upkeep that merged earlier was no fix of a bug (ADR 0161).
      .or(`agent.is.null,agent.neq.${UPKEEP_AGENT}`)
      .neq('id', attempt.id);
    const decision = decideFirstStep(error ? null : count);
    if (decision === 'unknown') {
      funnelStepMemo.release('first_fix_merged', attempt.project_id);
      log.warn('first_fix_merged: earlier-merge lookup failed; step not recorded yet', {
        projectId: attempt.project_id,
        err: error ? errorForLog(error) : 'no count',
      });
      return;
    }
    if (decision === 'not_first') return;
    await emitFunnelStep(db, {
      step: 'first_fix_merged',
      projectId: attempt.project_id,
      actorUserId,
      properties: { report_id: attempt.report_id },
    });
  } catch (err) {
    funnelStepMemo.release('first_fix_merged', attempt.project_id);
    log.warn('first_fix_merged emit failed', { projectId: attempt.project_id, err: errorForLog(err) });
  }
}

export async function finalizeFixMerge(
  db: Db,
  attempt: FixAttemptMergeRow,
  meta: {
    prUrl: string;
    prNumber?: number | null;
    repository?: string | null;
    actorUserId?: string | null;
    /** GitHub's `merged_at` for the PR, when the caller read it. */
    mergedAt?: string | null;
    /**
     * Which path saw the merge, recorded on the usage event. Defaults to
     * console_merge when an admin acted (actorUserId), otherwise system.
     */
    source?: 'console_merge' | 'github_webhook' | 'ci_sync' | 'fixing_reconcile' | 'verified_auto_merge' | 'merge_queue' | 'release_train';
    /**
     * The fix PR itself was closed, and its change shipped inside this merged
     * PR (a release PR; _shared/fix-release-ship.ts). Recorded on the attempt
     * (merged_via_pr_*) and on the usage event, so "Shipped in #N" can be said.
     */
    shippedVia?: { number: number; url: string; evidence?: string } | null;
    /**
     * Set on the call for a child of a combined fix (ADR 0111): the trigger
     * already copied the lead's merge onto it, so "just merged" is the lead's.
     */
    combinedLead?: { justMerged: boolean };
    /** Who merged it, when the caller knows (the webhook's merged_by, the console user). ADR 0124. */
    decider?: Decider | null;
  },
): Promise<{ justMerged: boolean; reportStatus: string | null; unsaved?: { message: string; code?: string | null } }> {
  // The first read or write of the attempt or its report that failed. The rest still runs, and
  // running it again completes it; the webhook answers an error so the delivery can be sent again.
  let unsaved: { message: string; code?: string | null } | null = null;
  // A person's own pull request was linked by the text it opened with. Is the fix in what merged?
  if (attempt.agent === OUTSIDE_FIX_AGENT && !meta.shippedVia) {
    const held = await holdUnprovenOutsideMerge(db, attempt, meta);
    if (held) return held;
  }

  const nowDate = new Date();
  const now = nowDate.toISOString();

  // Its own PR merged: merged_at (and shipped_at, by trigger). Shipped inside another PR (a
  // batch; F1 2026-12-04, split 2026-12-05): only shipped_at and merged_via_*.
  // The attempt keeps its own closed state, so model records, per-model trust and the quality
  // gate's track record never count a merge that did not happen. What the customer got (the
  // report Fixed, Live, the fixes_succeeded meter) follows "shipped", as before.
  const shippedAt = resolveMergedAt(meta.mergedAt, nowDate);
  const { data: mergedRow, error: mergedErr } = meta.shippedVia
    ? await db
        .from('fix_attempts')
        .update({
          shipped_at: shippedAt,
          merged_via_pr_number: meta.shippedVia.number,
          merged_via_pr_url: meta.shippedVia.url,
          // Its diff landed unchanged: the batch carried its head commit.
          shipped_as_is: meta.shippedVia.evidence === 'commit',
        })
        .eq('id', attempt.id)
        .is('shipped_at', null)
        .select('id')
        .maybeSingle()
    : await db
        .from('fix_attempts')
        .update({ merged_at: shippedAt, shipped_at: shippedAt, pr_state: 'merged' })
        .eq('id', attempt.id)
        .is('merged_at', null)
        .select('id')
        .maybeSingle();
  const justMerged = !!mergedRow || meta.combinedLead?.justMerged === true;
  unsaved ??= mergedErr;

  if (!justMerged && attempt.merged_at && !meta.shippedVia) {
    await db.from('fix_attempts').update({ pr_state: 'merged' }).eq('id', attempt.id);
  }

  // Who decided (ADR 0124): a new merge or fold adds the row; a path that saw it
  // late may only improve a row nobody could attribute. Never throws.
  await recordFixDecision(db, attempt.id, mergeDecision(meta), {
    decidedAt: shippedAt,
    prNumber: meta.shippedVia?.number ?? meta.prNumber ?? attempt.pr_number ?? null,
    upgradeOnly: !justMerged,
  });

  if (justMerged && meta.shippedVia) {
    // N6 (fold-holds.ts): a fix the AI review held that shipped inside a batch with no person's
    // decision on record says so, instead of a plain "Shipped in #N" (#1418 carried held #1414).
    // D22 (2026-12-10): only a person's "fine" from the console, on this head, counts.
    const pastReview = await shippedPastReview(db, attempt.id, attempt.commit_sha);
    const shipEvent = shippedInBatchEvent(meta.shippedVia.number, pastReview.verdict, pastReview.person);
    const { error: eventErr } = await db.from('fix_events').insert({
      fix_attempt_id: attempt.id,
      project_id: attempt.project_id,
      kind: 'pr_state_changed',
      status: shipEvent.status,
      label: shipEvent.label,
      detail: meta.shippedVia.url,
      at: resolveMergedAt(meta.mergedAt, nowDate),
      dedupe_key: `release_ship:${attempt.id}`,
      payload: {
        state: 'merged',
        merged_via_pr_number: meta.shippedVia.number,
        evidence: meta.shippedVia.evidence ?? null,
        ...(shipEvent.pastHold ? { past_review: shipEvent.pastHold, person_decided: false, ...(pastReview.person === 'needs_fix' ? { person_said: 'needs_fix' } : {}) } : {}),
      },
    });
    if (eventErr && eventErr.code !== '23505') log.warn('fix_events insert failed for a shipped fix', { fixAttemptId: attempt.id, err: errorForLog(eventErr) });
  }

  // A cloud agent's PR attached while the agent was still working leaves its
  // attempt open (agent-adapters attachPendingPr) until the agent finishes.
  // Merged first, the attempt is done: close it, or agent-status-poll keeps
  // polling it and its 24 h expiry reports a merged fix as failed.
  const { error: openCloseErr } = await db
    .from('fix_attempts')
    .update({ status: 'completed', completed_at: now })
    .eq('id', attempt.id)
    .in('status', ['running', 'queued', 'dispatched', 'pending']);
  if (openCloseErr) {
    log.error('closing the still-open attempt of a merged PR failed', { fixAttemptId: attempt.id, err: errorForLog(openCloseErr) });
  } else {
    await db
      .from('fix_dispatch_jobs')
      .update({ status: 'completed', pr_url: meta.prUrl, finished_at: now })
      .eq('fix_attempt_id', attempt.id)
      .in('status', ['queued', 'running']);
  }

  const { data: report, error: reportErr } = await db
    .from('reports')
    .select('id, status, reporter_token_hash, source, pattern_key, custom_metadata')
    .eq('id', attempt.report_id)
    .eq('project_id', attempt.project_id)
    .maybeSingle();
  unsaved ??= reportErr;

  let reportStatus: string | null = report?.status ?? null;
  const previousStatus = report?.status ?? null;

  // ADR 0129 §4 (flag guard_recurrence_link): a finding only a re-scan closes is never marked fixed by a
  // merge or a release ship; its newest scan still finds it until the re-scan runs. The report stays open
  // as "merged, still open" with the fix recorded, and the re-scan closes it as proven (yen-yen 57c9cffe).
  const source = (report as { source?: string | null } | null)?.source ?? null;
  // Fixed, Verified, Resolved and Dismissed are past this merge: never moved. Verified joined in R11, when
  // the close check began shipping named folds and could reach a bug a person had already verified;
  // Resolved after the R11 backfill showed the late sweep would move 5 resolved bugs to Fixed (lead, 12-07).
  const settled = !!report && (report.status === 'fixed' || report.status === 'verified' || report.status === 'resolved' || report.status === 'dismissed');
  // A merge or ship seen more than 24 h after it happened (a sweep catching up, a person's late link) is
  // recorded (the attempt, the report's status, its timeline) but tells no one and is never metered:
  // fixes_succeeded is a Stripe meter (usage-aggregator), and a notice weeks late only confuses people
  // (lead, R11 2026-12-07). `onTime` gates the reporter notice, report.status_changed, fix.applied, the
  // team notice and the meter.
  const lateMs = nowDate.getTime() - Date.parse(shippedAt);
  // Upkeep (ADR 0161) fixed nothing anybody reported: recorded the same way, told to no one and never metered.
  const upkeep = await isUpkeepFix(db as never, attempt);
  const onTime = !upkeep && !(Number.isFinite(lateMs) && lateMs > LATE_SHIP_UNMETERED_MS);
  const leaveOpen =
    !!report &&
    shipLeavesOpen(source) &&
    !settled &&
    (await releaseFlagOn(db as never, attempt.project_id, BUG_GUARD_FLAGS.recurrence).catch(() => false));

  let resolveExternal = false;
  if (leaveOpen) {
    const { error } = await db
      .from('reports')
      .update({
        updated_at: now,
        fix_pr_url: meta.shippedVia?.url ?? meta.prUrl,
        ...(attempt.branch ? { fix_branch: attempt.branch } : {}),
        custom_metadata: withMergedFix((report as { custom_metadata?: unknown }).custom_metadata, {
          at: now,
          prUrl: meta.shippedVia?.url ?? meta.prUrl,
          attemptId: attempt.id,
          via: meta.shippedVia ? 'release' : 'merge',
        }),
      })
      .eq('id', attempt.report_id)
      .eq('project_id', attempt.project_id)
      .eq('status', report!.status);
    unsaved ??= error;
  } else if (report && !settled) {
    // Every close this path makes says how and by which PR, so a wrong close can be traced
    // (2026-12-06: three closes had fixed_at and nothing else). A console merge is a person's.
    const { error } = await db
      .from('reports')
      .update({
        status: 'fixed',
        fixed_at: now,
        updated_at: now,
        closed_via: meta.actorUserId ? 'person' : 'automatic',
        fix_pr_url: meta.shippedVia?.url ?? meta.prUrl,
        ...(attempt.branch ? { fix_branch: attempt.branch } : {}),
      })
      .eq('id', attempt.report_id)
      .eq('project_id', attempt.project_id);
    unsaved ??= error;
    if (!error) {
      reportStatus = 'fixed';
      resolveExternal = true;
    }
  }

  // A security finding's fix merged: re-test it now (ADR 0095). It closes as
  // "Closed, proven" only when the re-test no longer reproduces it.
  // A release ship re-tests too when the finding was left open (before ADR 0129 only an own merge did).
  if ((justMerged || (leaveOpen && meta.shippedVia)) && (report as { source?: string | null } | null)?.source === 'security_check') {
    invokeSecurityCheck(attempt.project_id, 'fix_merged');
  }
  // An AI and agents finding's fix merged: re-scan the repo now (ADR 0101).
  // An endpoint probe finding (ADR 0107) waits for the deploy: a probe now
  // would hit the old code, so the console asks for a re-run once it is live.
  const aiReport = report as { source?: string | null; pattern_key?: string | null } | null
  if ((justMerged || (leaveOpen && meta.shippedVia)) && aiReport?.source === 'ai_scan' && !aiReport.pattern_key?.startsWith('ai_probe:')) {
    invokeAiScan(attempt.project_id, 'fix_merged');
  }

  // External trackers, in the background so a GitHub merge webhook still
  // answers inside its 10s budget. Sentry links go first, through the Sentry
  // API: a link is only marked resolved once Sentry accepted it, and the
  // outcome lands as a fix_event (sentry-resolve-back.ts). resolveExternalIssue
  // runs after it so it never stamps a Sentry link the API pass still owns.
  if (report) {
    void keepAlive(
      (async () => {
        try {
          await resolveLinkedSentryIssues(db as never, {
            projectId: attempt.project_id,
            reportId: attempt.report_id,
            fixAttemptId: attempt.id,
            prUrl: meta.prUrl,
          });
        } catch (e) {
          log.error('Sentry resolve-back crashed', { reportId: attempt.report_id, err: errorForLog(e) });
        }
        if (resolveExternal) {
          await resolveExternalIssue(attempt.report_id, attempt.project_id, db).catch((e: unknown) =>
            log.warn('resolveExternalIssue failed', { reportId: attempt.report_id, err: errorForLog(e) }),
          );
        }
      })(),
    );
  }

  // Handoff pipelines on the report end with it (they stayed "pending" after a merge).
  if (reportStatus === 'fixed' && previousStatus !== 'fixed') {
    closeReportPipelines(db as never, {
      reportId: attempt.report_id,
      projectId: attempt.project_id,
      reportStatus: 'fixed',
    }).catch((e: unknown) => log.warn('Closing the report pipelines failed', { reportId: attempt.report_id, err: errorForLog(e) }));
  }

  // The reporter hears `merged`: the fix is not in their app yet. fix-verifier sends `fixed` once
  // the fix is seen live, or 7 days after ship without a deploy signal, and only to a reporter
  // this sent `merged` to (reporter-fix-notice.ts, ADR 0131 N4).
  if (onTime && reportStatus === 'fixed' && previousStatus !== 'fixed' && report?.reporter_token_hash) {
    notifyReportStatusTransition(db, {
      projectId: attempt.project_id,
      reportId: attempt.report_id,
      reporterTokenHash: report.reporter_token_hash,
      previousStatus,
      newStatus: 'fixed',
      via: 'fix_merge',
    }).catch((e) => log.warn('Notification failed', { type: 'merged', err: errorForLog(e) }));
  }

  if (onTime && reportStatus === 'fixed' && previousStatus !== 'fixed') {
    try {
      dispatchPluginEventDetached(db, attempt.project_id, 'report.status_changed', {
        report: { id: attempt.report_id, status: 'fixed' },
        previousStatus,
        actor: meta.actorUserId ? { kind: 'admin', userId: meta.actorUserId } : { kind: 'system' },
      }).catch((e) =>
        log.warn('Plugin dispatch failed', { event: 'report.status_changed', err: errorForLog(e) }),
      );
    } catch (e) {
      log.warn('Plugin dispatch failed (sync)', { event: 'report.status_changed', err: errorForLog(e) });
    }
  }

  if (justMerged && !upkeep) {
    // Company funnel (mushi-self): fire-and-forget, deduped per fix attempt.
    // Actor: the person who merged, else the project's owner (a webhook,
    // ci-sync or the merge queue saw the merge).
    void emitProductEvent(db, {
      userId: meta.actorUserId ?? null,
      actorFallback: 'project_owner',
      eventName: 'fix_merged',
      surface: 'server',
      properties: {
        project_id: attempt.project_id,
        report_id: attempt.report_id,
        pr_number: meta.prNumber ?? attempt.pr_number ?? null,
      },
      dedupKey: `fix_merged:${attempt.id}`,
    });
    void keepAlive(emitFirstFixMerged(db, attempt, meta.actorUserId ?? null));

    // Late (see `onTime` above): recorded, but no notice and no meter.
    const meter = onTime;
    if (!meter) log.info('late merge or ship recorded without notices or a usage event', { fixAttemptId: attempt.id, shippedAt, source: meta.source ?? null });

    if (meter) {
      dispatchPluginEventDetached(db, attempt.project_id, 'fix.applied', {
        report: { id: attempt.report_id },
        fix: {
          id: attempt.id,
          agent: attempt.agent,
          branch: attempt.branch,
          prUrl: meta.prUrl,
          prNumber: meta.prNumber ?? attempt.pr_number,
          commitSha: attempt.commit_sha,
          repository: meta.repository,
        },
      }).catch((e) => log.warn('Plugin dispatch failed', { event: 'fix.applied', err: errorForLog(e) }));

      void notifyTeamFixEvent(db, attempt.project_id, attempt.report_id, 'fix_merged', {
        prUrl: meta.prUrl,
        prNumber: meta.prNumber ?? attempt.pr_number,
        branch: attempt.branch,
      }).catch((e) => log.warn('Team fix notification failed', { event: 'fix_merged', err: errorForLog(e) }));
    }

    const { data: existing } = meter
      ? await db
          .from('usage_events')
          .select('id')
          .eq('project_id', attempt.project_id)
          .eq('event_name', 'fixes_succeeded')
          .contains('metadata', { fix_attempt_id: attempt.id })
          .limit(1)
          .maybeSingle()
      : { data: null };

    if (meter && !existing) {
      const { error: usageErr } = await db.from('usage_events').insert({
        project_id: attempt.project_id,
        event_name: 'fixes_succeeded',
        quantity: 1,
        metadata: {
          fix_attempt_id: attempt.id,
          pr_url: meta.prUrl,
          pr_number: meta.prNumber ?? attempt.pr_number,
          repository: meta.repository,
          source: meta.source ?? (meta.actorUserId ? 'console_merge' : 'system'),
          ...(meta.shippedVia ? { merged_via_pr_number: meta.shippedVia.number, merged_via_pr_url: meta.shippedVia.url } : {}),
        },
      });
      if (usageErr) {
        log.warn('usage_events fixes_succeeded insert failed (non-fatal)', {
          err: errorForLog(usageErr),
          fixAttemptId: attempt.id,
        });
      }
    }
  }


  // A combined fix (ADR 0111): every other report the pull request fixed
  // moves the same way, each on its own.
  if (!meta.combinedLead) {
    await forEachCombinedChild(db, attempt.id, 'merge', async (child) => {
      unsaved ??= (await finalizeFixMerge(db, child, { ...meta, combinedLead: { justMerged } })).unsaved ?? null;
    });
  }

  if (unsaved) log.error('a merged fix was not saved completely', { fixAttemptId: attempt.id, reportId: attempt.report_id, err: unsaved.message });
  return { justMerged, reportStatus, ...(unsaved ? { unsaved } : {}) };
}

/** Most reports one batch PR body can bring back to Fixing. */
const LATE_FOLD_MAX = 100;

/**
 * A batch PR opened (or gained its report lines) after the fix PRs it folds
 * were closed: those closes found no batch, so their reports left Fixing.
 * Bring each listed report back to Fixing behind the batch, as a close that
 * finds the batch does (closeUnmergedBookkeeping). Only a report still in the
 * status that close gave it, whose newest fix PR is in this repository, was
 * closed unmerged within FOLD_HOLD_MS, and that has no live attempt. Returns
 * the reports it moved.
 */
export async function holdReportsFoldedLate(
  db: Db,
  o: { repo: string; batch: { number: number; url: string }; reportIds: string[]; projectIds: string[]; now: Date; replaces?: true },
): Promise<string[]> {
  const ids = [...new Set(o.reportIds)].slice(0, LATE_FOLD_MAX);
  if (ids.length === 0 || o.projectIds.length === 0) return [];
  const [reportsRes, attemptsRes] = await Promise.all([
    db
      .from('reports')
      .select('id, project_id, status, custom_metadata, fix_pr_url')
      .in('id', ids)
      .in('project_id', o.projectIds)
      .in('status', ['classified', 'triaged']),
    db
      .from('fix_attempts')
      .select('id, project_id, report_id, status, branch, pr_url, pr_number, pr_state, merged_at, updated_at, created_at')
      .in('report_id', ids)
      .in('project_id', o.projectIds)
      .order('created_at', { ascending: false }),
  ]);
  const readErr = reportsRes.error ?? attemptsRes.error;
  if (readErr) {
    log.error('late fold: read failed', { batch: o.batch.number, err: errorForLog(readErr) });
    return [];
  }
  type AttemptRow = {
    id: string; report_id: string; status: string | null; branch: string | null; pr_url: string | null;
    pr_number: number | null; pr_state: string | null; merged_at: string | null; updated_at: string | null;
  };
  const byReport = new Map<string, AttemptRow[]>();
  for (const a of (attemptsRes.data ?? []) as AttemptRow[]) byReport.set(a.report_id, [...(byReport.get(a.report_id) ?? []), a]);

  const moved: string[] = [];
  for (const report of (reportsRes.data ?? []) as Array<{
    id: string; project_id: string; status: string; custom_metadata: Record<string, unknown> | null; fix_pr_url: string | null;
  }>) {
    const attempts = byReport.get(report.id) ?? [];
    const live = attempts.some(
      (a) => a.merged_at || a.status === 'queued' || a.status === 'running' || (a.pr_url && (!a.pr_state || a.pr_state === 'open' || a.pr_state === 'draft')),
    );
    const fix = attempts.find((a) => a.pr_url);
    if (live || !fix || fix.pr_state !== 'closed') continue;
    if (!fix.pr_url!.toLowerCase().includes(`github.com/${o.repo.toLowerCase()}/pull/`) || fix.pr_number === o.batch.number) continue;
    const closedAt = Date.parse(fix.updated_at ?? '');
    if (!Number.isFinite(closedAt) || o.now.getTime() - closedAt > FOLD_HOLD_MS) continue;

    // A person already answered about this PR: a second delivery of its merge asks nothing.
    const before = foldedIntoOf(report.custom_metadata);
    if (o.replaces && before?.merged_at && before.pr_number === o.batch.number) continue;

    const at = o.now.toISOString();
    const foldedInto: FoldedInto = { pr_number: o.batch.number, pr_url: o.batch.url, from_pr_number: fix.pr_number, at, ...(o.replaces ? { replaces: true as const } : {}) };
    const meta: Record<string, unknown> = { ...(report.custom_metadata ?? {}), folded_into: foldedInto };
    // The close counted this PR as a rejected fix (ADR 0063); it was not one.
    const rejected = meta.fix_rejected as { count?: number; pr_url?: string | null } | undefined;
    if (rejected && rejected.pr_url === fix.pr_url) {
      const count = (Number(rejected.count) || 1) - 1;
      if (count > 0) meta.fix_rejected = { ...rejected, count };
      else delete meta.fix_rejected;
    }
    const { data: kept, error: keepErr } = await db
      .from('reports')
      .update({
        status: 'fixing',
        updated_at: at,
        custom_metadata: meta,
        ...(report.fix_pr_url ? {} : { fix_pr_url: fix.pr_url, fix_branch: fix.branch }),
      })
      .eq('id', report.id)
      .eq('project_id', report.project_id)
      .eq('status', report.status)
      .select('id')
      .maybeSingle();
    if (keepErr) log.error('late fold: report update failed', { reportId: report.id, err: errorForLog(keepErr) });
    if (!kept) continue;
    moved.push(report.id);

    const { error: eventErr } = await db.from('fix_events').insert({
      fix_attempt_id: fix.id,
      project_id: report.project_id,
      kind: 'pr_state_changed',
      status: 'pending',
      label: o.replaces ? `#${o.batch.number} says it replaces this` : `Folded into #${o.batch.number}`,
      detail: fix.pr_number ? `#${fix.pr_number} closed; the bug is back in Fixing until #${o.batch.number} ships` : `The bug is back in Fixing until #${o.batch.number} ships`,
      at,
      dedupe_key: `pr_folded:${fix.id}:${o.batch.number}`,
      payload: { state: 'closed', merged: false, folded_into: o.batch.number, folded_into_url: o.batch.url, source: 'webhook' },
    });
    if (eventErr && eventErr.code !== '23505') {
      log.error('fix_events insert failed for folded PR', { fixAttemptId: fix.id, err: errorForLog(eventErr) });
    }
    dispatchPluginEventDetached(db, report.project_id, 'report.status_changed', {
      report: { id: report.id, status: 'fixing' },
      previousStatus: report.status,
      actor: { kind: 'system' },
    }).catch((e) => log.warn('Plugin dispatch failed', { event: 'report.status_changed', err: errorForLog(e) }));
  }
  return moved;
}

export interface FixingReconcileSummary {
  scanned: number;
  finalized: number;
  reverted: number;
  flagged: number;
}

const RECONCILE_PAGE = 50;
const RECONCILE_MAX_PAGES = 20;

/**
 * Second phase of the ci-sync sweep: no report stays in 'fixing' once
 * nothing behind it is alive (see decideFixingReport). Covers what the PR
 * lifecycle sync cannot see: a merge whose bookkeeping crashed, an attempt
 * that failed after an earlier PR was closed, a PR Mushi can never read.
 *
 * Pages through every past-grace 'fixing' report (up to 1,000 per tick). A
 * report it keeps (PR open, attempt live) does not change, so a single
 * oldest-first batch would re-read the same kept rows every tick and never
 * reach a stuck one behind them. Rows it acts on leave the result set, so the
 * next page starts after the rows kept so far.
 */
export async function reconcileStuckFixingReports(
  db: Db,
  now: Date = new Date(),
): Promise<FixingReconcileSummary> {
  const summary: FixingReconcileSummary = { scanned: 0, finalized: 0, reverted: 0, flagged: 0 };
  const cutoff = new Date(now.getTime() - FIXING_GRACE_MS).toISOString();
  let offset = 0;
  for (let page = 0; page < RECONCILE_MAX_PAGES; page++) {
    const { data: reports, error } = await db
      .from('reports')
      .select('id, project_id, status, updated_at, processing_error, category, severity, stage1_classification, fix_pr_url, custom_metadata')
      .eq('status', 'fixing')
      .lt('updated_at', cutoff)
      .order('updated_at', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + RECONCILE_PAGE - 1);
    if (error) {
      log.warn('fixing-report scan failed', { err: errorForLog(error) });
      break;
    }
    if (!reports?.length) break;
    const acted = await reconcileFixingPage(db, reports, now, summary);
    offset += reports.length - acted;
    if (reports.length < RECONCILE_PAGE) break;
  }
  return summary;
}

interface FixingReportRow {
  id: string;
  project_id: string;
  status: string | null;
  updated_at: string | null;
  processing_error: string | null;
  category: string | null;
  severity: string | null;
  stage1_classification: unknown;
  fix_pr_url: string | null;
  custom_metadata?: unknown;
}

/** Applies each report's verdict; returns how many rows left the 'fixing' scan. */
async function reconcileFixingPage(
  db: Db,
  reports: FixingReportRow[],
  now: Date,
  summary: FixingReconcileSummary,
): Promise<number> {
  let acted = 0;
  const { data: attemptRows, error: attemptsError } = await askTwice('fixes of reports in fixing', () =>
    db
      .from('fix_attempts')
      .select('id, project_id, report_id, agent, branch, commit_sha, pr_url, pr_number, pr_state, merged_at, status, created_at, completed_at')
      .in('report_id', reports.map((r) => r.id)));
  // Without its fixes no report can be judged: they stay as they are until the next sweep.
  if (attemptsError) return 0;
  const byReport = new Map<string, Array<FixingAttemptView & FixAttemptMergeRow>>();
  for (const a of (attemptRows ?? []) as Array<FixingAttemptView & FixAttemptMergeRow>) {
    const list = byReport.get(a.report_id) ?? [];
    list.push(a);
    byReport.set(a.report_id, list);
  }

  // Upkeep (ADR 0161): a report and its fix have the id of their run. Asked only where one of the two says upkeep.
  const { upkeep, unread } = await upkeepAmongFixes(db as never, reports.map((r) => ({
    id: r.id,
    agent: (r.custom_metadata as { source?: unknown } | null | undefined)?.source === UPKEEP_REPORT_SOURCE
      ? UPKEEP_AGENT
      : (byReport.get(r.id) ?? []).find((a) => a.id === r.id)?.agent ?? null,
  })));

  for (const report of reports) {
    summary.scanned++;
    const attempts = (byReport.get(report.id) ?? []).filter((a) => a.project_id === report.project_id);
    const verdict = decideFixingReport({ report, attempts, now });

    if (verdict.action === 'finalize_merged') {
      const attempt = attempts.find((a) => a.id === verdict.attemptId);
      if (!attempt?.pr_url) continue;
      await finalizeFixMerge(db, attempt, { prUrl: attempt.pr_url, prNumber: attempt.pr_number, source: 'fixing_reconcile' });
      summary.finalized++;
      acted++;
    } else if (verdict.action === 'flag_unreadable') {
      // The updated_at trigger moves the row past the scan cutoff.
      await db
        .from('reports')
        .update({ processing_error: verdict.processingError })
        .eq('id', report.id)
        .eq('status', 'fixing');
      summary.flagged++;
      acted++;
    } else if (verdict.action === 'revert') {
      if (unread.has(report.id)) {
        // As above, the update moves the row past the cutoff, and it is looked at again after that.
        await db.from('reports').update({ processing_error: UPKEEP_UNREAD }).eq('id', report.id).eq('status', 'fixing');
        summary.flagged++;
        acted++;
        continue;
      }
      // Upkeep never goes back to the open bugs. Without a fix row skill-runs is still writing it down.
      if (upkeep.has(report.id) && attempts.length === 0) continue;
      const isUpkeep = upkeep.has(report.id);
      const nextStatus = isUpkeep ? 'dismissed' : preFixReportStatus(report);
      const { data: reverted } = await db
        .from('reports')
        .update({
          status: nextStatus,
          processing_error: verdict.processingError,
          ...(report.fix_pr_url ? { fix_pr_url: null, fix_branch: null } : {}),
        })
        .eq('id', report.id)
        .eq('project_id', report.project_id)
        .eq('status', 'fixing')
        .select('id')
        .maybeSingle();
      if (!reverted) continue;
      summary.reverted++;
      acted++;
      if (isUpkeep) continue;
      dispatchPluginEventDetached(db, report.project_id, 'report.status_changed', {
        report: { id: report.id, status: nextStatus },
        previousStatus: 'fixing',
        actor: { kind: 'system' },
      }).catch((e) => log.warn('Plugin dispatch failed', { event: 'report.status_changed', err: errorForLog(e) }));
    }
  }
  return acted;
}

export function parsePrRepoRef(prUrl: string | null | undefined): GithubRepoRef | null {
  if (!prUrl) return null;
  const base = prUrl.split('/pull/')[0];
  return parseGithubRepoUrl(base);
}

/**
 * The fix's latest finished AI review verdict, and where its hold stands with a person on this head
 * (fold-holds.ts holdState: a "fine" from a signed-in console session; a fold agent, a GitHub login,
 * an API key or an older commit never counts). Null verdict and null person on a read error: the
 * ship event then reads as before, or as "no person decided".
 */
async function shippedPastReview(db: Db, fixAttemptId: string, head: string | null): Promise<{ verdict: string | null; person: HoldState }> {
  try {
    const [{ data: review }, { data: decision }] = await Promise.all([
      db
        .from('fix_reviews')
        .select('verdict')
        .eq('fix_attempt_id', fixAttemptId)
        .eq('status', 'completed')
        .not('verdict', 'is', null)
        .order('completed_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      db.from(HOLD_DECISION_TABLE).select(HOLD_DECISION_COLUMNS).eq('fix_attempt_id', fixAttemptId).limit(1).maybeSingle(),
    ]);
    const verdict = (review as { verdict?: unknown } | null)?.verdict;
    return { verdict: typeof verdict === 'string' ? verdict : null, person: holdState(holdDecisionFromRow(decision as Record<string, unknown> | null), head) };
  } catch {
    return { verdict: null, person: null };
  }
}
