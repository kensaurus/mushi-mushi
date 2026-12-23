/**
 * FILE: packages/cli/src/cli-types.ts
 * PURPOSE: Shared response/domain type definitions for @mushi-mushi/cli sync and admin endpoints.
 */

export interface WhoamiData {
  project_id: string
  project_name: string
  /** The key's scopes; absent on servers older than 2026-10-09. */
  scopes?: string[]
  /** The project's linked repos, primary first; absent on servers older than 2026-11-12. */
  repo_urls?: string[]
  /** Left out for an SDK key: it ships inside the app, so anyone could read them. */
  stats?: { total_reports: number; open_reports: number }
}

export interface StatsData {
  project_id: string
  project_name: string
  by_status: Record<string, number>
  by_severity: Record<string, number>
  fixes_count: number
  fixes_merged: number
  lessons_count: number
}

/** GET /v1/admin/activation — only the fields `mushi status` prints. */
export interface ActivationData {
  phase?: 'ingest' | 'dispatch' | 'loop'
  stats?: {
    reportCount?: number
    /** ISO timestamp of the earliest report; added with the GTM activation work. */
    first_report_at?: string | null
    firstReportAt?: string | null
  }
}

export interface ReportListData {
  reports: ReportRow[]
  total: number
}

interface ReportRow {
  id: string
  severity?: string | null
  status?: string | null
  summary?: string | null
  description?: string | null
  category?: string | null
  created_at?: string | null
}

export interface ReportDetail extends ReportRow {
  /** Where the report speaks to an AI, or names a risky command. Null: nothing found. Missing on an older server. */
  ai_addressed_text?: { places: string[]; hidden?: boolean } | null;
  risky_command_text?: { places: string[] } | null;
  environment?: Record<string, unknown> | null
  component?: string | null
  sentry_event_id?: string | null
  fix_id?: string | null
  tags?: Record<string, unknown> | null
}

export interface IntegrationListData {
  integrations: Array<{
    kind: string
    status: 'ok' | 'error' | 'unknown'
    detail?: string | null
  }>
}

export interface IntegrationProbeResult {
  status: 'ok' | 'error' | 'unknown'
  detail?: string | null
}

export interface QaStoryRow {
  id?: string
  story_id?: string
  name: string
  enabled: boolean
  last_run_status?: string | null
  browser_provider?: string | null
  runs_24h?: number
  pass_rate_pct?: number | null
}

export interface QaRunRow {
  id: string
  status: string
  created_at?: string | null
  latency_ms?: number | null
  error_message?: string | null
  assertion_failures?: unknown[] | null
}

export interface LessonRow {
  id: string
  rule_text: string
  anti_pattern?: string | null
  summary_paragraph?: string | null
  severity: 'info' | 'warn' | 'critical'
  frequency: number
  last_reinforced_at?: string | null
  cluster_id?: string | null
}

export type LessonListData = LessonRow[]

/**
 * .mushi/lessons.json. Schema 2 (ADR 0089 §11): a notice says the lessons are
 * AI-generated data, and each lesson's text sits in a fenced
 * `<mushi-data trust="untrusted">` block that the text cannot close.
 */
export interface LessonsJson {
  schema_version: '2'
  notice: string
  project_id: string
  generated_at: string
  lessons: Array<{
    id: string
    severity: 'info' | 'warn' | 'critical'
    frequency: number; last_reinforced: string; cluster_id?: string
    /** The rule (and anti-pattern), fenced as untrusted data. */
    text: string
  }>
}

// ── Skill pipeline CLI commands ───────────────────────────────────────────────

export interface SkillRow { slug: string; category: string; title: string; description: string; chain_slugs: string[] }
export interface PipelineRunRow { id: string; root_skill_slug: string; mode: string; status: string; created_at: string; report_id: string | null; chain_slugs?: string[] }
export interface StepRunRow { step_index: number; skill_slug: string; status: string; pr_url: string | null; notes: string | null }
