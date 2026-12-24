/**
 * FILE: apps/admin/src/components/qa-coverage/types.ts
 * PURPOSE: The rows the Scheduled tests page reads: a test with its last day, the test itself, a run
 *          with its evidence, and a test Mushi Mushi wrote that waits for a person.
 */

import type { QaCoverageRow } from '../../lib/qaSkipReason'
import type { RunStripDay } from './RunStrip'

export interface QaTestDay extends QaCoverageRow {
  project_id: string
  /** Newest of the view's last_run_at and the test's own updated_at. */
  last_run_at: string | null
  last_failure_url: string | null
  /** Pass/fail per UTC day for the last 7 days, oldest first; null when the server could not read it, absent on an older server. */
  last_7d?: RunStripDay[] | null
}

export interface QaTest {
  id: string
  project_id: string
  name: string
  prompt: string | null
  script: string | null
  script_lang: string
  browser_provider: string
  schedule_cron: string | null
  enabled: boolean
  byok_provider: string | null
  /** Page the runner opens. Null = falls back to a URL in the prompt or the project's crawler URL. */
  target_url: string | null
  approval_status?: string | null
  created_at: string
  updated_at: string
}

export interface QaRun {
  id: string
  story_id: string
  status: string
  latency_ms: number | null
  started_at: string
  finished_at: string | null
  provider: string | null
  provider_session_url: string | null
  summary: string | null
  assertion_failures: Array<{ step: string; expected: string | null; actual: string | null }>
  error_message: string | null
  triggered_by: string | null
  created_at: string
}

export interface QaEvidence {
  id: string
  kind: 'screenshot' | 'console' | 'network' | 'video' | 'trace' | 'dom' | 'har'
  storage_path: string
  mime: string | null
  step_label: string | null
  captured_at: string
  signed_url: string | null
}

export interface PendingReviewStory {
  id: string
  name: string
  source: string
  origin_story_node_id: string | null
  automation_mode: string
  approval_status: string
  generated_pr_url: string | null
  created_at: string
}
