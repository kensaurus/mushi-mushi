/**
 * FILE: apps/admin/src/components/rewards/rewardsLead.ts
 * PURPOSE: What Tester rewards says first, and the one step that settles it. Off, the plan and the server's most
 *          pressing point come before the 30-day numbers; a step nobody here may take is not offered.
 */

import type { RewardsStats, RewardsTabId } from './types'
import { pluralizeWithCount } from '../../lib/format'

export interface RewardsLeadInput {
  stats: RewardsStats
  /** The team's plan has rewards. */
  entitled: boolean
  /** The plan is still being read: no lock is claimed (walk r8 #6). */
  planLoading?: boolean
  /** An owner or admin changes the rules and webhooks; the others open them to read. */
  mayManage?: boolean
  /** The simulator only runs for who may change the app. */
  maySimulate?: boolean
}

type RewardsNext = { kind: 'plans' } | { kind: 'enable' } | { kind: 'tab'; tab: RewardsTabId; label: string }

export interface RewardsLead {
  sentence: string
  tone: 'ok' | 'warn' | 'danger' | 'info' | 'neutral'
  next: RewardsNext | null
}

/** Who earned what in 30 days, in one sentence. */
function rewardsRunningSentence(stats: Pick<RewardsStats, 'activeContributors30d' | 'pointsAwarded30d' | 'pendingPayoutLiabilityUsd' | 'countedProjectId'>): string {
  if (stats.activeContributors30d === 0) return 'Rewards are on; nobody earned points in the last 30 days.'
  const earned = `${pluralizeWithCount(stats.activeContributors30d, 'tester')} earned ${stats.pointsAwarded30d.toLocaleString('en-US')} points in 30 days, in ${stats.countedProjectId ? 'this app' : 'all your apps'}`
  return stats.pendingPayoutLiabilityUsd > 0 ? `Rewards are on: ${earned}. $${stats.pendingPayoutLiabilityUsd.toFixed(2)} waits to be paid${stats.countedProjectId ? ', in all your apps' : ''}.` : `Rewards are on: ${earned}.`
}

export function rewardsLead({ stats, entitled, planLoading = false, mayManage = true, maySimulate = true }: RewardsLeadInput): RewardsLead {
  if (!stats.organizationId) return { sentence: 'Pick a team first: rewards belong to a team.', tone: 'warn', next: null }
  if (!entitled && !planLoading) return { sentence: 'Rewards program needs Builder or higher. The tabs below are a preview.', tone: 'warn', next: { kind: 'plans' } }
  // Off is about this app's new activity: points already earned still count, and the team's other apps keep earning.
  if (!stats.projectRewardsEnabled) {
    const off = `Rewards are off for ${stats.projectName ?? 'this app'}, so its new activity earns no points.`
    return mayManage && entitled && stats.projectId
      ? { sentence: off, tone: 'warn', next: { kind: 'enable' } }
      : { sentence: `${off} An owner or admin can change that.`, tone: 'warn', next: null }
  }
  const tab = (id: RewardsTabId, label: string): RewardsNext => ({ kind: 'tab', tab: id, label })
  switch (stats.topPriority) {
    case 'webhooks_failing':
      return { sentence: `${pluralizeWithCount(stats.webhooksFailing, 'reward webhook')} failing: your app does not hear when a tester reaches a new tier.`, tone: 'danger', next: tab('settings', mayManage ? 'Fix webhooks' : 'See webhooks') }
    case 'open_disputes':
      return { sentence: `${pluralizeWithCount(stats.openDisputesCount, 'open dispute')}: a tester waits for your answer.`, tone: 'warn', next: tab('settings', 'Review disputes') }
    case 'no_rules':
      return { sentence: 'No activity rules enabled, so only the built-in point values count.', tone: 'warn', next: tab('rules', mayManage ? 'Add rules' : 'See the rules') }
    case 'high_rejection':
      return { sentence: `High rejection rate: ${stats.rejectionRatePct24h}% of the activity in the last 24 hours earned nothing.`, tone: 'warn', next: tab('overview', 'See the activity') }
    case 'no_contributors':
      return { sentence: stats.countedProjectId ? 'Set up, but nobody earned points in this app in the last 30 days.' : 'Set up, but nobody has earned points yet.', tone: 'info', next: maySimulate ? tab('sandbox', 'Run simulator') : null }
    default:
      return { sentence: rewardsRunningSentence(stats), tone: stats.pendingPayoutLiabilityUsd > 0 ? 'warn' : 'ok', next: stats.pendingPayoutLiabilityUsd > 0 ? tab('settings', 'Review payouts') : null }
  }
}
