/**
 * FILE: apps/admin/src/pages/RewardsPage.tsx
 * PURPOSE: Tester rewards: one line that says whether the program runs and what waits, then the open tab.
 */

import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { Navigate, useSearchParams } from 'react-router-dom'
import { PublishingTab } from '../components/rewards/PublishingTab'
import { NumbersUnread } from '../components/ui/numbers-unread'
import { usePageData } from '../lib/usePageData'
import { useEntitlements } from '../lib/useEntitlements'
import { mayManageActiveOrg } from '../lib/orgPermissions'
import { useActiveOrgSignal } from '../lib/activeOrg'
import { usePublishPageContext } from '../lib/pageContext'
import { tabbedPageTitle } from '../lib/pageTitle'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { AdminOnlyLine } from '../components/settings/AdminOnlyLine'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { RewardsEconomyGuide } from '../components/rewards/RewardsEconomyGuide'
import { RewardsSnapshotStrip } from '../components/rewards/RewardsSnapshotStrip'
import { RewardsTabNav } from '../components/rewards/RewardsTabNav'
import { ProjectRewardsSwitch, useProjectRewardsToggle } from '../components/rewards/ProjectRewardsSwitch'
import { EMPTY_REWARDS_STATS, type RewardsStats, type RewardsTabId } from '../components/rewards/types'
import { REWARDS_TABS, rewardsTabMeta, resolveRewardsTabParam } from '../components/rewards/rewardsTabs'
import { rewardsPaused } from '../components/rewards/rewardsView'
import {
  OverviewTab,
  ActivityRulesTab,
  TierLadderTab,
  ContributorsTab,
  SettingsTab,
  QuestsTab,
  RetentionAnalyticsTab,
  SandboxSimulatorTab,
} from '../components/rewards/tabs'

/** What only an owner or admin changes there; the others read it. */
const ADMIN_TABS: ReadonlySet<RewardsTabId> = new Set(['rules', 'tiers', 'quests', 'settings'])

export function RewardsPage() {
  const orgId = useActiveOrgSignal()
  const { has, loading: planLoading, canEditProject, projectRole } = useEntitlements()
  const rewardsEnabled = has('rewards_program')
  // The program is the team's: its plan has it, and an owner or admin changes it.
  const mayManage = mayManageActiveOrg(projectRole)
  const canEdit = rewardsEnabled && mayManage

  const {
    data: rewardsStatsData,
    error: rewardsStatsError,
    reload: reloadRewardsStats,
    isValidating: rewardsStatsValidating,
    lastFetchedAt: rewardsStatsFetchedAt,
  } = usePageData<RewardsStats>('/v1/admin/rewards/stats')
  const rewardsStats = rewardsStatsData ?? EMPTY_REWARDS_STATS
  const projectRewards = useProjectRewardsToggle(reloadRewardsStats)

  const [searchParams, setSearchParams] = useSearchParams()
  const param = searchParams.get('tab')
  const asked: RewardsTabId = resolveRewardsTabParam(param)
  // A viewer cannot run the simulator, so a link to it opens the overview.
  const active: RewardsTabId = asked === 'sandbox' && !canEditProject ? 'overview' : asked
  const activeMeta = rewardsTabMeta(active)

  const setActive = (id: RewardsTabId) => {
    const next = new URLSearchParams(searchParams)
    if (id === 'overview') next.delete('tab')
    else next.set('tab', id)
    setSearchParams(next, { replace: true, preventScrollReset: true })
  }

  usePublishPageContext({
    route: '/rewards',
    title: tabbedPageTitle('Thank-you points', activeMeta.label, activeMeta.id === REWARDS_TABS[0].id),
    filters: { tab: active },
  })

  const enableRewards =
    canEdit && rewardsStats.projectId
      ? () => void projectRewards.toggle(rewardsStats.projectId!, rewardsStats.projectName, true)
      : undefined
  // Off is said once, by the line at the top, with its one button: no second switch card on Settings
  // (2026-11-18: said 3-4 times per tab).
  const offInStatus = !rewardsStats.projectRewardsEnabled && enableRewards != null
  const paused = rewardsPaused({
    entitled: rewardsEnabled,
    projectId: rewardsStats.projectId,
    projectEnabled: rewardsStats.projectRewardsEnabled,
  })
  if (param && param !== asked) {
    const qs = new URLSearchParams(searchParams)
    if (asked === 'overview') qs.delete('tab')
    else qs.set('tab', asked)
    return <Navigate to={`/rewards?${qs.toString()}`} replace />
  }

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-rewards">
      <div className={TOP_LINE_CLASS.page}>
        <PageHeaderBar
          title="Thank-you points"
          strip={<RewardsTabNav active={active} onChange={setActive} maySimulate={canEditProject} />}
          description="Reward people for reporting bugs, exploring and giving feedback: points, tiers and perks."
          helpExtra={<RewardsEconomyGuide stats={rewardsStats} />}
          helpTitle="About tester rewards"
          helpWhatIsIt="The Rewards program tracks user activity via the Mushi Mushi SDK, awards points for SDK events (screen views, session time, bug reports), and promotes users through tiers as they accumulate points. Each tier can carry perks — Pro access, monetary payouts, or host-defined credits applied via webhook."
          helpUseCases={[
            'Incentivize beta testers to report bugs by giving Pro access at the Contributor tier',
            'Reward power users with monetary payments (via Stripe Connect) at the Champion tier',
            'Use quests to guide new users through key flows while earning bonus points',
          ]}
          helpHowToUse="Configure activity rules to set points per SDK event, then define the tier ladder. Share the SDK snippet with your app and call identify() to link users. Monitor contributors in the leaderboard; use the Simulator tab to preview changes before going live."
        />
      </div>

      <ReadOnlyLine />

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            children: !rewardsStatsData ? (
              <NumbersUnread what="the reward numbers" failed={rewardsStatsError != null} onRetry={reloadRewardsStats} />
            ) : (
              <RewardsSnapshotStrip
                stats={rewardsStats}
                statsFetchedAt={rewardsStatsFetchedAt}
                statsValidating={rewardsStatsValidating}
                entitled={rewardsEnabled}
                planLoading={planLoading}
                mayManage={mayManage}
                maySimulate={canEditProject}
                active={active}
                onTab={setActive}
                onEnable={enableRewards}
                enabling={projectRewards.busy}
              />
            ),
          },
        ]}
      />

      {orgId && (
        <div
          role="tabpanel"
          id={`rewards-panel-${active}`}
          aria-labelledby={`rewards-tab-${active}`}
          data-first-section=""
        >
          {rewardsEnabled && ADMIN_TABS.has(active) && <AdminOnlyLine />}
          {active === 'overview' && <OverviewTab projectId={rewardsStats.projectId} />}
          {active === 'publishing' && <PublishingTab paused={paused} canEdit={canEditProject} />}
          {active === 'rules' && <ActivityRulesTab canEdit={canEdit} needsPlan={!rewardsEnabled} />}
          {active === 'tiers' && <TierLadderTab canEdit={canEdit} needsPlan={!rewardsEnabled} />}
          {active === 'contributors' && <ContributorsTab canEdit={canEdit} />}
          {active === 'quests' && <QuestsTab canEdit={canEdit} paused={paused} projectId={rewardsStats.projectId} />}
          {active === 'analytics' && <RetentionAnalyticsTab />}
          {active === 'sandbox' && <SandboxSimulatorTab />}
          {active === 'settings' && (
            <>
              {rewardsStatsData && !offInStatus && (
              <ProjectRewardsSwitch
                projectId={rewardsStats.projectId}
                projectName={rewardsStats.projectName}
                enabled={rewardsStats.projectRewardsEnabled}
                canEdit={canEdit}
                needsPlan={!rewardsEnabled}
                onChanged={reloadRewardsStats}
              />
              )}
              <SettingsTab canEdit={canEdit} />
            </>
          )}
        </div>
      )}
    </div>
  )
}
