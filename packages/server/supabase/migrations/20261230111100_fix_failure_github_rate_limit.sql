-- ============================================================================
-- "Why fixes failed" names GitHub's request limit on its own (BL-404; owner, 2026-12-30).
--
-- Two values more in the check on fix_attempts.failure_category: github_rate_limit, and
-- branch_naming, which the fix-worker already wrote and the database refused. The list is the
-- live one of 2026-12-30 plus those two. Apply before the fix-worker that writes it.
-- Stored rows are not changed.
-- ============================================================================

set local lock_timeout = '5s';

alter table public.fix_attempts drop constraint if exists fix_attempts_failure_category_check;

alter table public.fix_attempts add constraint fix_attempts_failure_category_check
  check (
    failure_category is null
    or failure_category = any (array[
      'sandbox_timeout',
      'sandbox_error',
      'validation_rejected',
      'spec_violation',
      'scope_blocked',
      'llm_invalid_json',
      'llm_no_object',
      'llm_rate_limit',
      'llm_schema_violation',
      'llm_other_error',
      'github_403',
      'github_404',
      'github_422',
      'github_rate_limit',
      'github_other_error',
      'cursor_api_error',
      'cursor_invalid_model',
      'cursor_validation_error',
      'embedding_provider_html_response',
      'upstream_internal_server',
      'no_relevant_code',
      'context_assembly_failed',
      'unknown',
      'claude_api_error',
      'claude_workflow_missing',
      'claude_repo_dispatch_failed',
      'already_fixed',
      'wrong_repo',
      'not_actionable',
      'needs_human',
      'branch_naming'
    ]::text[])
  );
