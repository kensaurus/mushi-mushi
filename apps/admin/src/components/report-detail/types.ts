import type { CiInfraVerdict } from '../../lib/ciTypes'
import type { BugState } from '../../lib/bugState'
import type { LiveConfirmation } from '../../lib/assessment'
import type { ExperienceView } from '../../lib/experienceView'
interface ReportEnvironment {
  url?: string
  userAgent?: string
  platform?: string
  language?: string
  timezone?: string
  viewport?: { width: number; height: number }
  [key: string]: unknown
}

/** Structured failure reason written by `categorizeFailure()` in fix-worker.
 *  Matches the CHECK constraint in migration 20260510020000. */
/** @internal Exported for tests only. */
export type FixAttemptFailureCategory =
  | 'sandbox_timeout'
  | 'sandbox_error'
  | 'validation_rejected'
  | 'spec_violation'
  | 'scope_blocked'
  | 'llm_invalid_json'
  | 'llm_no_object'
  | 'llm_rate_limit'
  | 'llm_other_error'
  | 'github_403'
  | 'github_404'
  | 'github_422'
  | 'github_rate_limit'
  | 'github_other_error'
  | 'no_relevant_code'
  | 'context_assembly_failed'
  // A cloud agent's own no-PR verdict (server fix-report-truth.ts).
  | 'needs_human'
  | 'already_fixed'
  | 'not_actionable'
  | 'wrong_repo'
  | 'unknown'

export interface ReportFixAttempt {
  id: string
  /** Structured status. Prefix `skipped_` means no PR was attempted. */
  status:
    | 'skipped_no_context'
    | 'skipped_unsupported_agent'
    | 'skipped_no_sandbox'
    | 'failed'
    | 'completed'
    | string
  agent: string | null
  pr_url: string | null
  pr_number: number | null
  branch: string | null
  commit_sha: string | null
  files_changed: string[] | null
  lines_changed: number | null
  /** The fix's PR title, as the agent wrote it. */
  summary?: string | null
  /** The agent's own explanation of the change (the raw log behind "Show agent log"). */
  rationale?: string | null
  review_passed: boolean | null
  /** The agent's own reason when it flagged the fix. */
  review_reasoning?: string | null
  check_run_status: string | null
  check_run_conclusion: string | null
  check_run_updated_at?: string | null
  /** Latest infra verdict for the PR head (ADR 0033). */
  ci_infra?: CiInfraVerdict | null
  /** GitHub PR lifecycle state (merged / closed / draft / open). Updated by
   *  the `webhooks-github-indexer` on pull_request events. Null when we
   *  haven't received a webhook yet. */
  pr_state: 'open' | 'closed' | 'merged' | 'draft' | null
  /** GitHub's mergeable_state of the open PR as ci-sync last read it ('dirty' = conflicts with its base, F4).
   *  Absent before migration 20261215130100. */
  pr_mergeable_state?: string | null
  /** The PR's base branch, as ci-sync last read it. */
  pr_base_ref?: string | null
  llm_model: string | null
  /** Categorised failure reason from `categorizeFailure()` in fix-worker.
   *  Only populated when status = 'failed'. */
  failure_category: FixAttemptFailureCategory | null
  error: string | null
  /** Set once the PR landed (webhook, console merge, or ci-sync poll). */
  merged_at?: string | null
  /** It was merged past a gate: what, when and why. Only for who may read the audit log. */
  merge_override?: {
    said: string
    reason: string | null
    at: string
    /** What the AI review still asked for then; absent when that is not known for sure. */
    points?: Array<{ kind: 'decision' | 'blocker' | 'major' | 'minor' | 'removes'; text: string }>
  } | null
  /** Its change reached the default branch: own merge or a batch (2026-12-05). */
  shipped_at?: string | null
  /** The merged PR this fix shipped in when its own PR closed unmerged (a batch, F1). */
  merged_via_pr_number?: number | null
  merged_via_pr_url?: string | null
  started_at: string | null
  completed_at: string | null
  created_at: string
  langfuse_trace_id?: string | null
}

export interface ReportTimelineEntry {
  ts: number
  kind: 'route' | 'click' | 'request' | 'log' | 'screen'
  payload: Record<string, unknown>
}

export type UnifiedTimelineLane =
  | 'report'
  | 'reporter_comment'
  | 'admin_comment'
  | 'fix'
  | 'qa'
  | 'skill_pipeline'
  | 'ask_mushi'
  /** The triage queue job (processing_queue): queued, then done / failed / gave up. */
  | 'pipeline'

export interface UnifiedTimelineEntry {
  id: string
  lane: UnifiedTimelineLane
  at: string
  title: string
  body?: string | null
  status?: string | null
  actor?: string | null
  links?: Record<string, string>
  /** A fix event's kind ('ci_started', 'ci_resolved', …): CI events are grouped (review r4 P2-10c). */
  kind?: string | null
}

/**
 * SDK-side breadcrumb shape, mirrors `MushiBreadcrumb` in `@mushi-mushi/core`.
 * Server stores up to 100 entries per report on `reports.breadcrumbs`.
 */
export interface ReportBreadcrumb {
  timestamp: number
  category:
    | 'navigation'
    | 'ui.click'
    | 'ui.tap'
    | 'console'
    | 'xhr'
    | 'fetch'
    | 'network'
    | 'lifecycle'
    | 'custom'
    | string
  level: 'debug' | 'info' | 'warning' | 'error' | string
  message: string
  data?: Record<string, unknown>
}

/**
 * Subset of Sentry breadcrumb shape we keep on the report. Used by the
 * dual-timeline UI to render Sentry-side events alongside Mushi-side
 * ones. We deliberately keep the type loose because Sentry's breadcrumb
 * structure varies between point releases and we only display what's
 * present.
 */
export interface ReportSentryBreadcrumb {
  timestamp?: number
  category?: string
  level?: string
  message?: string
  type?: string
  data?: Record<string, unknown>
}

export interface ReportSentryContext {
  sdk?: 'v7' | 'v8' | 'v9' | 'unknown'
  eventId?: string
  replayId?: string
  traceId?: string
  spanId?: string
  transactionName?: string
  release?: string
  environment?: string
  sessionId?: string
  user?: { id?: string; email?: string; username?: string; ip_address?: string }
  tags?: Record<string, string | number | boolean>
  breadcrumbs?: ReportSentryBreadcrumb[]
  /** Pre-built deeplink to Sentry's issue page when we can derive it. */
  issueUrl?: string
}

interface ReportJudgeEval {
  id: string
  judge_score: number | null
  classification_agreed: boolean | null
  judge_reasoning: string | null
  created_at: string
}

/**
 * One row of the view `report_repair` (migration 20261215100000; rules in the server's
 * `_shared/report-repair.ts`): who noticed it, who fixed it, how, when, and what the reporter was
 * told. Values are the codes of docs/experience/repair.md; the console shows words, never codes.
 * `path` null means not repaired yet.
 */
export interface ReportRepairView {
  initiator: string | null
  repairer: string | null
  path: string | null
  timing: string | null
  visibility: string | null
  /** Who merged or folded the shipped fix (fix_decisions, ADR 0124). */
  decided_by: string | null
  /** How that was known (fix_decisions.actor_evidence, R4-2); absent from older servers. */
  decided_evidence?: string | null
  shipped_at: string | null
  live_at: string | null
  repaired_at: string | null
  told_merged_at: string | null
  told_fixed_at: string | null
}

/**
 * A merged fix joined to the project's deploy truth: each deploy target's
 * newest commit placed before or after the merge (deploy_drift run heads and
 * earlier deploy_observations). `unknown` covers no check since the merge, a
 * commit that cannot be placed, and a failed read.
 */
export interface ReportDeployLive {
  state: 'live' | 'not_live' | 'unknown'
  merged_at: string
  /** The commit the deciding deploy target runs, when it reported one. */
  prod_commit: string | null
  target_id: string | null
  checked_at: string | null
  reason: string
}

export interface ReportDetail {
  id: string
  project_id: string
  /** projects.name, joined server-side for the header chip. */
  project_name?: string | null
  description: string
  user_category: string
  user_intent: string | null
  screenshot_url: string | null
  /** Set while this person's erasure waits for a legal hold: no AI runs and no notifications (legal review L1, rule 4). */
  restricted_at?: string | null
  environment: ReportEnvironment
  console_logs: Array<{ level: string; message: string; timestamp: number; stack?: string; correlationId?: string }> | null
  network_logs: Array<{ method: string; url: string; status: number; duration: number; timestamp: number; traceId?: string; captureMethod?: 'fetch' | 'xhr'; correlationId?: string; error?: string }> | null
  performance_metrics: Record<string, number> | null
  repro_timeline: ReportTimelineEntry[] | null
  stage1_classification: Record<string, unknown> | null
  stage1_model: string | null
  stage1_latency_ms: number | null
  /** Model that wrote `stage2_analysis`; null when Stage 2 never ran. */
  stage2_model?: string | null
  /** Stage-2 object while it is still streaming; null once the final row lands. */
  stage2_partial?: Record<string, unknown> | null
  /** Column copy of the Stage-2 reproduction steps. */
  reproduction_steps?: unknown
  category: string
  /** When a console user set the category in triage; unblocks a feature request for dispatch. */
  category_confirmed_at?: string | null
  severity: string | null
  summary: string | null
  /** Friendly, non-engineer headline from Stage 2 (falls back to summary). */
  title?: string | null
  /** Coarse product-area label from Stage 2 (e.g. "Checkout"). */
  area_tag?: string | null
  /** How the experience broke (ADR 0131): codes for tools; the console shows ebLabel(). Null until diagnosed. */
  eb_primary?: string | null
  eb_secondary?: string | null
  /** Intent and the layer-by-layer trace behind the breakdown (reports.experience). */
  experience?: ExperienceView | null
  /** The reporter's own "What happened?" choice (REPORTER_FEELING_LABEL). */
  reporter_feeling?: string | null
  component: string | null
  confidence: number | null
  status: string
  /** Where the report came from (widget, site_audit, sentry, …). */
  source?: string | null
  /** SDK auto-trigger behind the report (`window-error`, `shake`, …); null when a person opened the widget. */
  proactive_trigger?: string | null
  reporter_token_hash: string
  /** Set when grouped under a canonical report; required to close as a duplicate. */
  report_group_id?: string | null
  /** Why a dismissed report was closed; the reporter sees matching copy (Plan 018 §2.1). */
  closed_reason?: string | null
  /** Parent report when this row is a regression reopen. */
  parent_report_id?: string | null
  verified_at?: string | null
  reopened_at?: string | null
  /** When the report was marked fixed (merge, or closed as fixed). */
  fixed_at?: string | null
  /** When a new event reopened a fixed report (a Sentry alert, …). */
  regressed_at?: string | null
  regression_count?: number | null
  /** Child regression reports linked to this parent. */
  child_report_ids?: string[] | null
  session_id: string | null
  end_user_id: string | null
  reporter_display_name?: string | null
  /** Who wrote it: end_user, operator, tester, agent or machine (server reporter-kind.ts); absent from an older server. */
  reporter_kind?: string | null
  reporter_jwt_verified?: boolean
  reporter_identity?: {
    id: string
    display_name: string | null
    email_hash: string | null
    jwt_verified_at: string | null
    external_user_id: string
    jwt_provider: string | null
  } | null
  created_at: string
  classified_at: string | null
  processing_error: string | null
  /**
   * Stage-2 deep-analysis payload. `code_context` records whether the
   * diagnosis was grounded in the indexed codebase — `status` is 'ok' or a
   * RagSkipReason ('disabled' | 'switched_off' | 'not_checked' | 'empty_query' | 'embedding_failed' |
   * 'rpc_failed' | 'no_matches') so the UI can say WHY grounding was absent.
   */
  stage2_analysis?: {
    code_context?: { status: string; fileCount: number; detail?: string }
    [key: string]: unknown
  } | null
  /**
   * What the fix prompt quotes: these columns without contact details and keys, the logs cut to
   * the lines the prompt can pick (server: _shared/prompt-source.ts). Absent from an older server.
   */
  prompt_source?: Partial<ReportDetail> | null
  /** Linked agentic fix attempts for this report. Most recent first. */
  fix_attempts?: ReportFixAttempt[]
  /** Whether the merged fix runs in production; null when no fix merged.
   *  Server: `_shared/report-deploy-live.ts`. */
  deploy_live?: ReportDeployLive | null
  /** The last production deploy before the first report, or null when none is known. Server: `_shared/last-deploy.ts`. */
  last_deploy?: { at: string; commit: string; files: string[]; line: string } | null
  /** E4 (ADR 0139): who proved the fix works in production, or null. Absent from an older API. */
  live_confirmation?: LiveConfirmation | null
  /** The bug's one status, line and main action (server `_shared/bug-state.ts`, ADR 0075 §4).
   *  Absent on responses from an API older than the console. */
  bug_state?: BugState | null
  /** How it was repaired (docs/experience/repair.md), from the view `report_repair`. null on a
   *  failed read or before the view is applied; absent from an older API. */
  repair?: ReportRepairView | null
  /** 'signal': a machine guess no person promoted (ADR 0075 §7). No fix is offered for it. */
  lane?: 'bug' | 'signal' | null
  /** Latest classification judge evaluation, if the judge has run. */
  judge_eval?: ReportJudgeEval | null
  // 2026-05-07 SDK observability boost — these populate from the
  // dedicated columns added in migration `20260507120000`.
  breadcrumbs?: ReportBreadcrumb[] | null
  tags?: Record<string, string | number | boolean> | null
  sentry_event_id?: string | null
  sentry_replay_id?: string | null
  sentry_trace_id?: string | null
  sentry_release?: string | null
  sentry_environment?: string | null
  sentry_issue_url?: string | null
  /**
   * The Sentry issues this report came from (report_external_issues).
   * null when the read failed; absent on an older API.
   */
  sentry_links?: ReportSentryLink[] | null
  /**
   * Snapshot of the rich Sentry context the SDK captured at report
   * time. Lives under `custom_metadata.sentry` on the row; surfaced
   * to the detail page so it can render Sentry breadcrumbs alongside
   * Mushi breadcrumbs.
   */
  custom_metadata?: {
    sentry?: ReportSentryContext
    [k: string]: unknown
  } | null
  // ── Device & Build fields (populated from SDK telemetry columns) ──
  /** SDK package name, e.g. `@mushi-mushi/react-native`. */
  sdk_package?: string | null
  /** SDK package version, e.g. `0.9.2`. */
  sdk_version?: string | null
  /** Host app version string from the SDK, e.g. `2.4.1` or `(234)`. */
  app_version?: string | null
  /** Skill recommendations from classify-report Stage 2. */
  recommended_skills?: Array<{ slug: string; title: string; rationale: string }> | null
  /** Paste-ready fix prompt composed server-side by composeFixPacket(). */
  fix_packet?: string | null
  /** Text written for an AI in what the reporter sent (server: _shared/ai-addressed-text.ts). Null: none found. */
  ai_addressed_text?: { places: string[]; hidden: boolean } | null
  /** A risky command in what the reporter sent (same file). Null: none found. */
  risky_command_text?: { places: string[] } | null
  /** A wish for a file that steers a coding agent or runs by itself (same file). Null: none found. */
  agent_file_text?: { places: string[] } | null
  /** Linked Mushi Bounties submission when report came from tester marketplace. */
  tester_submission_id?: string | null
  tester_submission?: {
    id: string
    /** tester_submissions CHECK: also 'triaged' and 'withdrawn'. */
    status: 'pending' | 'triaged' | 'accepted' | 'informative' | 'duplicate' | 'spam' | 'withdrawn'
    points_awarded: number
    tester_handle: string | null
    app_name: string | null
    reviewer_note: string | null
  } | null
  // ── Phase 1a: Backend spans joined by W3C trace_id (reports.ts §1a) ──────
  /** Server-side spans for this report's trace, joined by sentry_trace_id / traceparent. */
  backend_spans?: Array<{
    id: string
    trace_id: string
    session_id: string | null
    span_json: {
      spanId?: string
      parentSpanId?: string
      name?: string
      status?: string
      duration_ms?: number
      attributes?: Record<string, unknown>
    }
    ingested_at: string
  }> | null
  // ── Phase 2a: Anomaly provenance when auto-filed by CI metric regression ──
  /** Statistical provenance entries when this report was triggered by anomaly detection. */
  anomalies?: Array<{
    metric_name: string
    baseline_mean: number
    baseline_std: number
    score: number
    threshold: number
    /** The observed metric value that crossed the threshold. */
    value: number
    /** anomaly_detections.detected_at */
    ts: string
  }> | null
  /** Web results for this error (GitHub / Stack Overflow): found automatically
   *  after classification (`attached_by` null) or attached from Research. */
  known_issues?: Array<{
    id: string
    url: string
    title: string | null
    snippet: string | null
    attached_by: string | null
    attached_at: string | null
  }> | null
  /** Whether the project's automatic known-fix search is on; null = unknown. */
  known_issues_search_enabled?: boolean | null
  /** A fix a local worker is running on it now; closing stops it (ADR 0104). */
  active_run?: { id?: string; lane: string | null; started_at: string } | null
  /** The dispatch job of a fix that is queued or running on it now. */
  active_dispatch?: { id: string } | null
  // ── Project metadata needed by CodeFramePanel (available when page fetches project) ──
  project?: { repo_url?: string | null } | null
}

/** One Sentry issue linked to a report. `resolved_at` is set only after Sentry accepted the resolve. */
export interface ReportSentryLink {
  external_id: string
  external_url: string | null
  resolved_at: string | null
  /** When Mushi archived the issue in Sentry (until it escalates). Absent on older API responses. */
  archived_at?: string | null
}
