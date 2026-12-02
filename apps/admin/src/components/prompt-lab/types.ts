import type { PromptLabStats } from './PromptLabStatsTypes'

interface AutoGenerationMetadata {
  parentVersion?: string
  failureCount?: number
  topBuckets?: Array<{ reason: string; count: number }>
  addressedBuckets?: string[]
  changeSummary?: string
  generatedAt?: string
  model?: string
}

export interface PromptVersion {
  id: string
  project_id: string | null
  stage: 'stage1' | 'stage2'
  version: string
  prompt_template: string
  is_active: boolean
  is_candidate: boolean
  traffic_percentage: number
  avg_judge_score: number | null
  total_evaluations: number
  /**
   * §2: real LLM cost in USD attributed to invocations stamped with
   * this prompt's `version`. Always present (0 when no calls). Computed
   * server-side from llm_invocations.cost_usd so it matches Health + Billing.
   */
  cost_usd_total: number
  /** Average $ per invocation, or null when no evaluations have run yet. */
  avg_cost_usd: number | null
  created_at: string
  updated_at: string
  auto_generated?: boolean
  auto_generation_metadata?: AutoGenerationMetadata | null
  parent_version_id?: string | null
  /** sha256 of the text; evals and grades are tied to it (ADR 0089). Versions never change in place. */
  content_hash?: string | null
  /** Set when an owner or admin approved this version for reports. Unapproved candidates get none. */
  rollout_approved_at?: string | null
  rollout_approved_by?: string | null
}

export interface DatasetSample {
  id: string
  description: string
  category: string | null
  severity: string | null
  component: string | null
  created_at: string
}

export interface FineTuningJob {
  id: string
  project_id: string
  status: string
  base_model: string | null
  training_samples: number | null
  fine_tuned_model_id?: string | null
  promote_to_stage?: 'stage1' | 'stage2' | null
  rejected_reason?: string | null
  validation_report?: {
    accuracy?: number
    passed?: boolean
    sampleCount?: number
  } | null
  export_size_bytes?: number | null
  created_at: string
}

export interface SyntheticReportRow {
  id: string
  project_id: string
  generated_report: { description?: string } | null
  expected_classification: { category?: string; severity?: string } | null
  actual_classification: { category?: string; severity?: string } | null
  match_score: number | null
  generated_at: string
}

export interface PromptLabData {
  prompts: PromptVersion[]
  dataset: {
    total: number
    labelled: number
    recentSamples: DatasetSample[]
  }
  fineTuningJobs?: FineTuningJob[]
  /** OPENAI_WEBHOOK_SECRET is set on the server (never its value). Absent from older servers. */
  fineTuningWebhookConfigured?: boolean
}

export const STAGE_LABELS: Record<string, string> = {
  stage1: 'Fast filter',
  stage2: 'Diagnosis',
  judge: 'Grading',
  fix: 'Fix writer',
  intelligence: 'Weekly summary',
  nl_plan: 'Question to SQL',
  nl_summary: 'Answer summary',
  synthetic: 'Test reports',
  modernizer: 'Dependency upgrades',
  prompt_tune: 'Prompt tuner',
  'inventory-propose': 'User story drafts',
  sentinel: 'Story map audit',
}

/** "stage1/v3", or the stage's name when the version is unknown. */
export function bestScoreSource(stats: Pick<PromptLabStats, 'bestStage' | 'bestVersion'>): string | null {
  if (!stats.bestStage) return null
  if (stats.bestVersion) return `${stats.bestStage}/${stats.bestVersion}`
  return STAGE_LABELS[stats.bestStage] ?? stats.bestStage
}

/**
 * Stages a project may clone and customise: exactly the ones a worker reads
 * through getPromptForStage. Mirrors CUSTOMIZABLE_PROMPT_STAGES in
 * packages/server/supabase/functions/_shared/prompt-stages.ts.
 */
const CUSTOMIZABLE_PROMPT_STAGES: readonly string[] = [
  'stage1',
  'stage2',
  'judge',
  'fix',
  'intelligence',
  'nl_plan',
  'nl_summary',
  'synthetic',
  'inventory-propose',
  'sentinel',
]

export function isCustomizablePromptStage(stage: string): boolean {
  return CUSTOMIZABLE_PROMPT_STAGES.includes(stage)
}
