/**
 * What the Agent skills page (`/skills`) reads from the server.
 */

import type { SkillSyncStats } from '../../lib/skillSharedSource'

export interface PipelineStep {
  step_index: number
  skill_slug: string
  status: string
  agent_ref?: string | null
  pr_url?: string | null
  notes?: string | null
}

export interface AgentSkill {
  id: string
  slug: string
  /** The repo it was read from. */
  source_id?: string
  category: string
  title: string
  description: string
  chain_slugs: string[]
  license?: string
  body_md?: string
  updated_at: string
}

export interface SkillSource {
  id: string
  repo_slug: string
  ref: string
  enabled: boolean
  shared?: false
  last_synced_at: string | null
  last_synced_count: number | null
  last_sync_error: string | null
  last_synced_sha?: string | null
  last_synced_version?: string | null
  last_sync_stats?: SkillSyncStats | null
  catalog_count?: number
}

export interface CloudReadiness {
  cursorKeyConfigured: boolean
  githubRepoConfigured: boolean
  cloudReady: boolean
}

export interface PipelineRun {
  id: string
  report_id: string | null
  root_skill_slug: string
  chain_slugs: string[]
  mode: 'handoff' | 'cloud'
  status: string
  context_packet: string | null
  created_at: string
  finished_at: string | null
  skill_pipeline_step_runs?: PipelineStep[]
  steps?: PipelineStep[]
  /** The bug's title, when the list could read it. */
  report_title?: string | null
}
