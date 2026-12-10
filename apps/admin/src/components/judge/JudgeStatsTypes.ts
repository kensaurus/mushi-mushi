/**
 * FILE: apps/admin/src/components/judge/JudgeStatsTypes.ts
 * PURPOSE: Judge shell stats — banner + JUDGE SNAPSHOT strip.
 */

export type JudgeTabId = 'overview' | 'trend' | 'evaluations' | 'prompts'

export type JudgeTopPriority =
  | 'no_project'
  | 'no_evals'
  | 'low_score'
  | 'drifting'
  | 'disagreements'
  | 'stale'
  | 'healthy'

export interface JudgeStats {
  hasAnyProject: boolean
  projectId: string | null
  projectName: string | null
  projectCount: number
  totalEvaluations: number
  latestWeekScore: number | null
  /** 'this week', or 'week of Sep 28' when the latest scored week is an earlier one. */
  latestWeekLabel?: string | null
  latestWeekEvalCount: number
  weekOverWeekDriftPct: number | null
  /** All time, like totalEvaluations. */
  disagreementCount: number
  disagreementRatePct: number | null
  /** Days "recent" covers below (14). Absent on an older server. */
  recentWindowDays?: number
  /** Grades and disagreements in the last recentWindowDays; null when that read failed. */
  recentEvaluations?: number | null
  recentDisagreements?: number | null
  /** Recent disagreements a person has not reviewed yet (Accept / Keep); absent on an older server. */
  recentToReview?: number | null
  /**
   * Recent disagreements that needed a person, and how many of those were reviewed after their
   * grade (review r4): tells "none needed review" from "all were reviewed". Absent on an older server.
   */
  recentNeedingReview?: number | null
  recentReviewed?: number | null
  /** Recent grades that graded how the experience broke (ADR 0131) and how many agreed; absent on an older server. */
  recentBreakdownGraded?: number | null
  recentBreakdownAgreed?: number | null
  /**
   * Of the reports a person corrected in the last windowDays, how many kept stage 2's code and
   * how many its family (ADR 0133). Null when the read failed; absent on an older server.
   */
  personBreakdown?: { corrected: number; sameCode: number; sameFamily: number; windowDays: number; capped?: boolean } | null
  /** Grades per week and how many agreed with the diagnosis, oldest first (12 weeks). */
  agreementWeeks?: Array<{ weekStart: string; graded: number; agreed: number }>
  agreementCapped?: boolean
  classifiedReports: number
  /** Reports judge-batch would grade now (eligible status, never judged). */
  ungradedReports: number
  promptVersionCount: number
  activePromptCount: number
  lastEvalAt: string | null
  staleHours: number | null
  topPriority: JudgeTopPriority
  topPriorityLabel: string | null
  topPriorityTo: string | null
}

export const EMPTY_JUDGE_STATS: JudgeStats = {
  hasAnyProject: false,
  projectId: null,
  projectName: null,
  projectCount: 0,
  totalEvaluations: 0,
  latestWeekScore: null,
  latestWeekEvalCount: 0,
  weekOverWeekDriftPct: null,
  disagreementCount: 0,
  disagreementRatePct: null,
  classifiedReports: 0,
  ungradedReports: 0,
  promptVersionCount: 0,
  activePromptCount: 0,
  lastEvalAt: null,
  staleHours: null,
  topPriority: 'no_project',
  topPriorityLabel: null,
  topPriorityTo: null,
}
