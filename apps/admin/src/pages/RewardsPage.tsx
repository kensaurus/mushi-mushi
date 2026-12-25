/**
 * FILE: apps/admin/src/pages/RewardsPage.tsx
 * PURPOSE: Rewards program management — URL-driven tab layout with posture
 *          chrome budget, snapshot strip, and mode-aware navigation.
 */

import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { PublishingTab } from '../components/rewards/PublishingTab'
import { usePageData } from '../lib/usePageData'
import { useEntitlements } from '../lib/useEntitlements'
import { useActiveOrgSignal } from '../lib/activeOrg'
import { usePublishPageContext } from '../lib/pageContext'
import { tabbedPageTitle } from '../lib/pageTitle'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { RewardsStatusBanner } from '../components/rewards/RewardsStatusBanner'
import { RewardsEconomyGuide } from '../components/rewards/RewardsEconomyGuide'
import { RewardsSnapshotStrip } from '../components/rewards/RewardsSnapshotStrip'
import { RewardsTabNav } from '../components/rewards/RewardsTabNav'
import { ProjectRewardsSwitch, useProjectRewardsToggle } from '../components/rewards/ProjectRewardsSwitch'
import { EMPTY_REWARDS_STATS, type RewardsStats, type RewardsTabId } from '../components/rewards/types'
import { REWARDS_TABS, rewardsTabMeta, resolveRewardsTabParam } from '../components/rewards/rewardsTabs'
import { shouldHideEconomyGuide } from '../components/rewards/rewardsView'
import { Badge, Btn, Card } from '../components/ui'
import { runStatusTone } from '../lib/chipTone'
import { rewardsHeaderChip } from '../components/rewards/overviewHelpers'
import { rewardsPaused } from '../components/rewards/rewardsView'
import { IconRewards } from '../components/icons'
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

export function RewardsPage() {
  const orgId = useActiveOrgSignal()
  const { has, planName, loading: planLoading } = useEntitlements()
  const rewardsEnabled = has('rewards_program')
  const canEdit = rewardsEnabled

  const {
    data: rewardsStatsData,
    reload: reloadRewardsStats,
    isValidating: rewardsStatsValidating,
    lastFetchedAt: rewardsStatsFetchedAt,
  } = usePageData<RewardsStats>('/v1/admin/rewards/stats')
  const rewardsStats = rewardsStatsData ?? EMPTY_REWARDS_STATS
  const projectRewards = useProjectRewardsToggle(reloadRewardsStats)

  const [searchParams, setSearchParams] = useSearchParams()
  const param = searchParams.get('tab')
  const active: RewardsTabId = resolveRewardsTabParam(param)
  const activeMeta = rewardsTabMeta(active)

  const setActive = (id: RewardsTabId) => {
    const next = new URLSearchParams(searchParams)
    if (id === 'overview') next.delete('tab')
    else next.set('tab', id)
    setSearchParams(next, { replace: true, preventScrollReset: true })
  }

  usePublishPageContext({
    route: '/rewards',
    title: tabbedPageTitle('Tester rewards', activeMeta.label, activeMeta.id === REWARDS_TABS[0].id),
    filters: { tab: active },
  })

  const headerChip = rewardsHeaderChip({
    entitled: rewardsEnabled,
    projectEnabled: rewardsStats.projectRewardsEnabled,
    hasProject: rewardsStats.projectId != null,
    planName,
    planLoading,
  })
  const enableRewards =
    canEdit && rewardsStats.projectId
      ? () => void projectRewards.toggle(rewardsStats.projectId!, rewardsStats.projectName, true)
      : undefined
  // "Off" is the page status's own sentence; its button rides there instead of a second banner.
  const offInStatus = rewardsEnabled && rewardsStats.topPriority === 'project_disabled' && enableRewards != null
  // A healthy program is said by the status line; the banner is for what needs you.
  // While the plan read is out the page claims no lock (walk r8 #6: "read-only on Free" on a Studio team).
  const showBanner = !planLoading && !offInStatus && !(rewardsEnabled && rewardsStats.topPriority === 'healthy')

  // Off is said once, by the status line, with its one button: no "Off for this app" chip
  // beside it and no second switch card on Settings (2026-11-18: said 3-4 times per tab).
  const paused = rewardsPaused({
    entitled: rewardsEnabled,
    projectId: rewardsStats.projectId,
    projectEnabled: rewardsStats.projectRewardsEnabled,
  })
  const showHeaderChip = !offInStatus

  const showHobbyInline =
    !planLoading && !rewardsEnabled && rewardsStats.organizationId != null && rewardsStats.topPriority !== 'no_org'

  if (param && param !== active) {
    const qs = new URLSearchParams(searchParams)
    if (active === 'overview') qs.delete('tab')
    else qs.set('tab', active)
    return <Navigate to={`/rewards?${qs.toString()}`} replace />
  }

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-rewards">
      <div className={TOP_LINE_CLASS.page}>
        <PageHeaderBar
          title="Tester rewards"
          strip={<RewardsTabNav active={active} onChange={setActive} />}
          icon={<IconRewards />}
          description="Reward people for reporting bugs, exploring and giving feedback: points, tiers and perks."
          helpTitle="About tester rewards"
          helpWhatIsIt="The Rewards program tracks user activity via the Mushi Mushi SDK, awards points for SDK events (screen views, session time, bug reports), and promotes users through tiers as they accumulate points. Each tier can carry perks — Pro access, monetary payouts, or host-defined credits applied via webhook."
          helpUseCases={[
            'Incentivize beta testers to report bugs by giving Pro access at the Contributor tier',
            'Reward power users with monetary payments (via Stripe Connect) at the Champion tier',
            'Use quests to guide new users through key flows while earning bonus points',
          ]}
          helpHowToUse="Configure activity rules to set points per SDK event, then define the tier ladder. Share the SDK snippet with your app and call identify() to link users. Monitor contributors in the leaderboard; use the Simulator tab to preview changes before going live."
        >
          {/* The open app's switch, not the plan: a green "Active" sat over
              "Rewards are off" when the plan allowed rewards but the app had them off (5f2ab6c5). */}
          {showHeaderChip && (
            <Badge tone={headerChip.tone === 'active' ? runStatusTone('active') : 'neutral'}>{headerChip.label}</Badge>
          )}
        </PageHeaderBar>
      </div>

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            show: showBanner,
            children: (
              <RewardsStatusBanner
                stats={rewardsStats}
                rewardsEntitlement={rewardsEnabled}
                planName={planName}
                onTab={setActive}
                onRefresh={reloadRewardsStats}
                refreshing={rewardsStatsValidating}
                onEnableRewards={enableRewards}
                enabling={projectRewards.busy}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            // No team picked: the line above says so, and its numbers would all be nothing.
            show: rewardsStats.organizationId != null || !rewardsStatsData,
            children: (
              <RewardsSnapshotStrip
                stats={rewardsStats}
                statsFetchedAt={rewardsStatsFetchedAt}
                statsValidating={rewardsStatsValidating}
                action={
                  offInStatus ? (
                    <Btn kind="save" size="sm" variant="primary" loading={projectRewards.busy} onClick={enableRewards}>
                      Turn on rewards
                    </Btn>
                  ) : null
                }
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.guide,
            show: !shouldHideEconomyGuide(rewardsStats?.topPriority),
            children: <RewardsEconomyGuide topPriority={rewardsStats.topPriority} stats={rewardsStats} />,
          },
        ]}
      />

      {showHobbyInline && (
        <Card  className="p-3 text-xs text-warn">
          <strong>Rewards program needs Builder or higher.</strong>{' '}
          <Link to="/billing" className="underline">Upgrade your plan</Link> to configure rules, tiers, and webhooks.
          You can preview the program below.
        </Card>
      )}

      {orgId && (
        <div
          role="tabpanel"
          id={`rewards-panel-${active}`}
          aria-labelledby={`rewards-tab-${active}`}
        >
          {active === 'overview' && <OverviewTab projectId={rewardsStats.projectId} />}
          {active === 'publishing' && <PublishingTab paused={paused} />}
          {active === 'rules' && <ActivityRulesTab canEdit={canEdit} />}
          {active === 'tiers' && <TierLadderTab canEdit={canEdit} />}
          {active === 'contributors' && <ContributorsTab canEdit={canEdit} />}
          {active === 'quests' && <QuestsTab canEdit={canEdit} paused={paused} projectId={rewardsStats.projectId} />}
          {active === 'analytics' && <RetentionAnalyticsTab />}
          {active === 'sandbox' && <SandboxSimulatorTab />}
          {active === 'settings' && (
            <>
              {!offInStatus && (
              <ProjectRewardsSwitch
                projectId={rewardsStats.projectId}
                projectName={rewardsStats.projectName}
                enabled={rewardsStats.projectRewardsEnabled}
                canEdit={canEdit}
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
