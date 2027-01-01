/**
 * FILE: apps/admin/src/lib/extendedNavMeta.ts
 * PURPOSE: The numbers each check's page reads from `GET /v1/admin/workspace/nav-meta`, one slice per page
 *          (Check, components/check). The menu reads none of them (ADR 0176).
 */

import type { AnomaliesStats } from '../components/anomalies/AnomaliesStatsTypes'
import type { BillingStats } from '../components/billing/types'
import type { CodeHealthStats } from '../components/code-health/CodeHealthStatsTypes'
import type { ContentQualityStats } from '../components/content-quality/ContentQualityStatsTypes'
import type { DashboardStats } from '../components/dashboard/DashboardStatsTypes'
import type { DriftStats } from '../components/drift/DriftStatsTypes'
import type { ExploreStats } from '../components/explore/ExploreStatsTypes'
import type { FixesStats } from '../components/fixes/FixesStatsTypes'
import type { FullstackAuditStats } from '../components/fullstack-audit/FullstackAuditStatsTypes'
import type { HealthStats } from '../components/health/HealthStatsTypes'
import type { IntelligenceStats } from '../components/intelligence/IntelligenceStatsTypes'
import type { InventoryStats } from '../components/inventory/InventoryStatsTypes'
import type { JudgeStats } from '../components/judge/JudgeStatsTypes'
import type { IterateStats } from '../components/iterate/IterateStatsTypes'
import type { LessonsStats } from '../components/lessons/LessonsStatsTypes'
import type { OnboardingStats } from '../components/onboarding/types'
import type { PromptLabStats } from '../components/prompt-lab/PromptLabStatsTypes'
import type { QaCoverageStats } from '../components/qa-coverage/QaCoverageStatsTypes'
import type { RepoStats } from '../components/repo/RepoStatsTypes'
import type { ResearchStats } from '../components/research/ResearchStatsTypes'
import type { RewardsStats } from '../components/rewards/types'
import type { ReleasesStats } from '../components/releases/ReleasesStatsTypes'
import type {
  ComplianceNavSlice,
  CostsNavSlice,
  IntegrationsNavSlice,
  McpNavSlice,
  QueryNavSlice,
  SettingsNavSlice,
  SkillsNavSlice,
  SsoNavSlice,
  StorageNavSlice,
  WorkersNavSlice,
} from './remainingNavSliceTypes'

interface AuditNavSlice {
  warnCount24h: number
  failCount24h: number
  events24h: number
}

export interface NavStatSlices {
  contentQuality: Pick<
    ContentQualityStats,
    | 'openCount'
    | 'inReviewCount'
    | 'regeneratingCount'
    | 'userFlagOpenCount'
    | 'failedRegenCount'
    | 'needsAttentionCount'
    | 'topPriority'
  > | null
  codeHealth: Pick<
    CodeHealthStats,
    'errorCount' | 'warnCount' | 'godFileCount' | 'hasRun' | 'topPriority'
  > | null
  qaCoverage: (Pick<
    QaCoverageStats,
    'totalStories' | 'failingStories' | 'pendingRuns' | 'topPriority'
  > & { lastRunAt?: string | null }) | null
  lessons: Pick<
    LessonsStats,
    'activeLessons' | 'readyToPromote' | 'criticalLessons' | 'topPriority'
  > | null
  drift: Pick<DriftStats, 'openFindings' | 'criticalOpen' | 'topPriority'> | null
  anomalies: Pick<
    AnomaliesStats,
    'openAnomalies' | 'releaseRegressionOpen' | 'topPriority'
  > | null
  iterate: Pick<
    IterateStats,
    'total' | 'failed' | 'queued' | 'running' | 'topPriority'
  > | null
  onboarding: Pick<
    OnboardingStats,
    'setupDone' | 'requiredComplete' | 'requiredTotal' | 'sdkHostMismatch'
  > | null
  rewards: Pick<
    RewardsStats,
    'openDisputesCount' | 'webhooksFailing' | 'activeContributors30d' | 'topPriority'
  > | null
  billing: Pick<
    BillingStats,
    'pastDueProjects' | 'overQuota' | 'approachingQuota' | 'unpaidProjects'
  > | null
  audit: AuditNavSlice | null
  intelligence: Pick<
    IntelligenceStats,
    'pendingFindings' | 'failedJobCount' | 'activeJobCount' | 'reportCount' | 'topPriority'
  > | null
  releases: Pick<
    ReleasesStats,
    'draftCount' | 'creditsPending' | 'totalReleases' | 'topPriority'
  > | null
  fullstackAudit: (Pick<
    FullstackAuditStats,
    'errorCount' | 'warnCount' | 'failedGateCount' | 'topPriority'
  > & { lastRunAt?: string | null }) | null
  dashboard: Pick<
    DashboardStats,
    'openBacklog' | 'fixesFailed' | 'fixesInProgress' | 'integrationIssues' | 'topPriority'
  > | null
  explore: Pick<ExploreStats, 'indexedFiles' | 'lastIndexError' | 'topPriority'> | null
  promptLab: Pick<
    PromptLabStats,
    | 'untestedAbCount'
    | 'promoteReadyCount'
    | 'abTestingCount'
    | 'totalPrompts'
    | 'topPriority'
  > | null
  research: Pick<
    ResearchStats,
    | 'unattachedSnippets'
    | 'firecrawlReady'
    | 'firecrawlTestStatus'
    | 'sessions'
    | 'topPriority'
  > | null
  inventory: (Pick<
    InventoryStats,
    'regressed' | 'openFindings' | 'stub' | 'total' | 'topPriority'
  > & { hasInventory?: boolean; lastGateRunAt?: string | null }) | null
  health: (Pick<
    HealthStats,
    'cronErrorCount' | 'redCount' | 'amberCount' | 'topPriority'
  > & { lastLlmCallAt?: string | null }) | null
  judge: (Pick<
    JudgeStats,
    'lastEvalAt' | 'disagreementCount' | 'totalEvaluations' | 'topPriority'
  > & { staleHours?: number | null }) | null
  fixes: Pick<FixesStats, 'failed' | 'inProgress' | 'specWarnings' | 'topPriority'> | null
  repo: Pick<RepoStats, 'prOpen' | 'ciFailed' | 'topPriority'> | null
  mcp: McpNavSlice | null
  settings: SettingsNavSlice | null
  costs: CostsNavSlice | null
  sso: SsoNavSlice | null
  compliance: ComplianceNavSlice | null
  storage: StorageNavSlice | null
  query: QueryNavSlice | null
  integrations: IntegrationsNavSlice | null
  skills: SkillsNavSlice | null
  workers: WorkersNavSlice | null
}

/** @internal For tests. */
export const EMPTY_NAV_STAT_SLICES: NavStatSlices = {
  contentQuality: null,
  codeHealth: null,
  qaCoverage: null,
  lessons: null,
  drift: null,
  anomalies: null,
  iterate: null,
  onboarding: null,
  rewards: null,
  billing: null,
  audit: null,
  intelligence: null,
  releases: null,
  fullstackAudit: null,
  dashboard: null,
  explore: null,
  promptLab: null,
  research: null,
  inventory: null,
  health: null,
  judge: null,
  fixes: null,
  repo: null,
  mcp: null,
  settings: null,
  costs: null,
  sso: null,
  compliance: null,
  storage: null,
  query: null,
  integrations: null,
  skills: null,
  workers: null,
}
