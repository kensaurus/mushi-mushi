/**
 * FILE: apps/admin/src/components/fixes/types.ts
 * PURPOSE: Shared types + tiny look-up tables for the FixesPage and its
 *          subcomponents. Extracted so the page itself can stay focused on
 *          orchestration.
 */

import { CHIP_TONE } from '../../lib/chipTone'
import { readFixCi } from '../../lib/ciInfra'
import type { CiInfraVerdict } from '../../lib/ciTypes'

/**
 * Soft warning emitted by `validateAgainstSpec()` when the diff parses
 * cleanly but doesn't visibly touch the inventory contract's
 * `expected_outcome.database.table` or its action's page route. Persisted
 * into `fix_attempts.spec_validation_warnings JSONB` by the orchestrator.
 *
 * Shape mirrors `packages/agents/src/review.ts:179` so the FE renders
 * exactly what the gate produced — no shape transformation in the API.
 */
interface SpecValidationWarning {
  code: string;
  message: string;
  hint?: string;
}

export interface FixAttempt {
  id: string;
  report_id: string;
  project_id?: string;
  agent: string;
  status: string;
  branch?: string;
  pr_url?: string;
  pr_number?: number;
  commit_sha?: string | null;
  files_changed?: string[];
  lines_changed?: number;
  summary?: string;
  rationale?: string;
  review_passed?: boolean;
  /** The agent's own reason when it flagged the fix (GET /v1/admin/fixes). */
  review_reasoning?: string | null;
  error?: string;
  started_at: string;
  completed_at?: string;
  langfuse_trace_id?: string | null;
  llm_model?: string | null;
  llm_input_tokens?: number | null;
  llm_output_tokens?: number | null;
  check_run_status?: string | null;
  check_run_conclusion?: string | null;
  check_run_updated_at?: string | null;
  /** Latest infra verdict for the PR head (ADR 0033): the test machine, not the code. */
  ci_infra?: CiInfraVerdict | null;
  pr_state?: 'open' | 'closed' | 'merged' | 'draft' | null;
  merged_at?: string | null;
  /** The merged PR this fix shipped in when its own PR closed unmerged (a batch, F1). */
  merged_via_pr_number?: number | null;
  merged_via_pr_url?: string | null;
  spec_validation_warnings?: SpecValidationWarning[] | null;
  inventory_action_node_id?: string | null;
  /**
   * Categorised failure reason — one of `fix_attempts.failure_category`'s
   * enum values, or NULL when the attempt didn't fail (or pre-dates the
   * `categorizeFailure()` rollout). Surfaced as a chip on the FixCard
   * header and aggregated into the `failureBreakdown` summary tile so
   * operators can spot the dominant failure mode at a glance.
   */
  failure_category?: string | null;
  /** Cursor Cloud agent run ID — set when agent = 'cursor_cloud'. */
  cursor_agent_id?: string | null;
  /** Screenshot / video artifacts produced by the Cursor Cloud agent run. */
  cursor_artifacts?: Array<{ kind: 'screenshot' | 'video' | 'log' | 'file'; path: string; mime: string; url?: string }> | null;
  /** Claude Code / Anthropic workflow run URL — set when agent = 'claude_code_agent'. */
  claude_workflow_run_url?: string | null;
  /**
   * The report's CURRENT state, attached by GET /v1/admin/fixes from all of
   * its attempts (server: _shared/fix-report-truth.ts). Read through
   * lib/fixReportTruth.ts; absent on an older server, which means unknown.
   */
  report_title?: string | null;
  report_status?: string | null;
  /** The Sentry issue the report came from (GET /v1/admin/fixes); null when it did not. */
  report_sentry_url?: string | null;
  report_fix_state?: 'resolved' | 'in_flight' | 'pr_open' | 'failed' | 'none' | null;
  /** PR number of the merged attempt that fixed the report. */
  report_fixed_by_pr?: number | null;
  is_latest_attempt?: boolean | null;
  /** A retry can clear this report right now (latest attempt only). */
  retryable?: boolean;
  /** Set on the latest attempt when it failed on a rejected key. keyHealthy null = not checked yet. */
  credential_block?: { provider: string; keyHealthy: boolean | null } | null;
  /** Latest completed AI review verdict of this PR (GET /v1/admin/fixes, ADR 0030); null when not reviewed. */
  review_verdict?: 'merge' | 'fix_first' | 'hold' | null;
  /** The commit that verdict is about; a different head means the verdict is stale. */
  review_head_sha?: string | null;
  /** ADR 0112: the newest quality verdict's screens line ("Screens: 7 → 5 on /settings (held)") and its check status. */
  screens_line?: string | null;
  screens_status?: 'pass' | 'fail' | 'needs_person' | 'not_checked' | null;
  quality_verdict?: 'ship' | 'hold' | 'needs_you' | null;
}

export interface DispatchJob {
  id: string;
  project_id: string;
  report_id: string;
  /**
   * Full 8-value set from fix_dispatch_jobs_status_check (20260601000001).
   * The console previously typed only 5 — skipped / skipped_no_sandbox /
   * completed_no_pr rows rendered as nothing at all, making a skipped
   * dispatch indistinguishable from no dispatch (2026-08-16 audit P1-4).
   */
  status:
    | 'queued'
    | 'running'
    | 'completed'
    | 'completed_no_pr'
    | 'failed'
    | 'cancelled'
    | 'skipped'
    | 'skipped_no_sandbox';
  pr_url?: string;
  error?: string;
  created_at: string;
  started_at?: string;
  finished_at?: string;
}

export interface FixSummary {
  total: number;
  completed: number;
  failed: number;
  inProgress: number;
  prsOpen: number;
  /**
   * Count of fix attempts whose GitHub check-run reported `success`. Despite
   * the historic name `prsMerged`, this is **CI-passing**, not "merged" —
   * GitHub's `check_run.conclusion` enum has no `merged` value. New code
   * should read `prsCiPassing`; `prsMerged` is kept as a temporary alias so
   * the FE survives a deploy that lands before the renamed API.
   */
  prsCiPassing: number;
  /** @deprecated Read `prsCiPassing` instead. Kept for one release cycle. */
  prsMerged?: number;
  /**
   * Number of fix_attempts in the trailing 30d whose
   * `validateAgainstSpec()` gate raised at least one soft warning. The
   * dispatch still proceeded but reviewers should eyeball the diff before
   * merging. Trend signal — a weekly spike usually means an inventory
   * contract or page route just drifted.
   */
  specWarnings?: number;
  /**
   * Loop-closure: 30d failure-mode histogram, sorted desc by count.
   * Powers the "Why fixes failed" tile so operators see "12 sandbox_timeout
   * / 4 scope_blocked / 2 spec_violation" instead of one opaque "16 failed"
   * number. Categories come from `categorizeFailure()` in fix-worker.
   */
  failureBreakdown?: { category: string; count: number }[];
  days: { day: string; total: number; completed: number; failed: number }[];
}

export const DISPATCH_STATUS_LABEL: Record<DispatchJob['status'], string> = {
  queued: 'Queued',
  running: 'Running',
  completed: 'Completed',
  completed_no_pr: 'Finished without a PR',
  failed: 'Failed',
  cancelled: 'Cancelled',
  skipped: 'Skipped',
  skipped_no_sandbox: 'Skipped — sandbox required',
};

const CHECK_RUN_TONE: Record<string, string> = {
  success: CHIP_TONE.ok,
  failure: CHIP_TONE.danger,
  cancelled: 'bg-surface-overlay text-fg-muted',
  timed_out: CHIP_TONE.warn,
  action_required: CHIP_TONE.warn,
  neutral: 'bg-surface-overlay text-fg-muted',
  in_progress: CHIP_TONE.info,
  queued: CHIP_TONE.info,
  pending: CHIP_TONE.info,
};

/**
 * Surfaces what we actually know about a fix's CI run. Returns null when the
 * GitHub webhook hasn't fired yet — better empty than a faked "passed".
 */
export function ciBadge(fix: FixAttempt): { label: string; className: string } | null {
  if (fix.ci_infra?.infra) {
    // ADR 0033: the machine stopped or never came; the code was not tested.
    return { label: readFixCi(fix).label, className: CHIP_TONE.warn };
  }
  const conclusion = fix.check_run_conclusion?.toLowerCase();
  const status = fix.check_run_status?.toLowerCase();
  if (conclusion) {
    return {
      label: `CI: ${conclusion}`,
      className: CHECK_RUN_TONE[conclusion] ?? 'bg-surface-overlay text-fg-muted',
    };
  }
  if (status) {
    return {
      label: `CI: ${status.replace(/_/g, ' ')}`,
      className: CHECK_RUN_TONE[status] ?? 'bg-surface-overlay text-fg-muted',
    };
  }
  return null;
}
