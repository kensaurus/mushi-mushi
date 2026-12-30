/**
 * FILE: apps/admin/src/components/rewards/tabs/OverviewTab.tsx
 * PURPOSE: The Rewards Overview tab.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useRealtimeReload } from '../../../lib/realtime'
import { usePageData } from '../../../lib/usePageData'
import { Section, ErrorAlert, PanelGroup, RelativeTime } from '../../ui'
import { TableSkeleton } from '../../skeletons/TableSkeleton'
import { PointsGround } from '../../ground/places/PointsGround'
import { tierSteps } from '../tierLadder'
import { RewardsOverviewHighlights } from '../RewardsOverviewHighlights'
import { eventsInLast24h, groupActivityEvents, tierEmptyMessage } from '../overviewHelpers'
import { countedFor, flagLabel, tierHoldersLabel } from '../rewardsView'
import { activityActionLabel, metadataPairs, readablePairs, reportOfActivity } from './activityMetadata'
import type { ActivityFeed, RewardTier } from './panelShared'

interface OverviewData {
  /** The app that testers and points were counted for; null = the whole team. */
  project_id?: string | null
  active_contributors_30d: number
  points_awarded_30d: number
  tier_distribution: Record<string, number>
  pending_payout_liability_usd: number
}

/** Feed groups shown before "Show all": no inner scroll box with a half-cut last row (2026-11-19). */
const FEED_PREVIEW = 5

export function OverviewTab({ projectId = null }: { projectId?: string | null } = {}) {
  const [feedAll, setFeedAll] = useState(false)
  const { data, loading, error, reload } = usePageData<OverviewData>(
    `/v1/admin/rewards/overview`,
  )
  // One "Updated" stamp per tab: the page status line carries it (2026-11-18: 2-3 per tab).
  const { data: feedData, loading: feedLoading, error: feedError, reload: reloadFeed } = usePageData<ActivityFeed>(
    `/v1/admin/rewards/activity`,
  )
  const { data: tierList, loading: tiersLoading, error: tiersError, reload: reloadTiers } = usePageData<RewardTier[]>('/v1/admin/rewards/tiers')

  useRealtimeReload(
    ['end_user_activity', 'end_user_points'],
    () => { reload(); reloadFeed() },
    { debounceMs: 2_000, projectId },
  )

  // Which step is the first one is known only once the ladder has been read.
  if (loading || (tiersLoading && !tierList)) return <TableSkeleton rows={3} />
  if (error) return <ErrorAlert message={error} />

  const steps = tierSteps(tierList ?? [], data?.tier_distribution ?? {})
  const totalHolders = steps.reduce((sum, t) => sum + t.people, 0)
  // A tier the ladder does not know (any more) has no place on it, so nobody climbed to it.
  const climbed = steps.slice(1).reduce((sum, t) => sum + (t.points == null ? 0 : t.people), 0)
  const ladderKnown = steps[0]?.points != null
  const nobody = tierEmptyMessage(data?.active_contributors_30d ?? 0, data?.project_id)
  const pendingLiability = data?.pending_payout_liability_usd ?? 0
  // The server's feed can reach past a day; the section promises the last 24 h.
  const recentEvents = eventsInLast24h(feedData?.events ?? [])
  const recentGroups = groupActivityEvents(recentEvents)

  return (
    <PanelGroup>
      {/* The number counts all time, so it never reads as the 30-day testers in the line above. */}
      {tiersError && !tierList ? (
        <ErrorAlert title="The steps could not be read" message={tiersError} onRetry={reloadTiers} />
      ) : steps.length > 0 ? (
        <PointsGround steps={steps} title={totalHolders === 0 ? nobody.title : !ladderKnown ? 'These steps are no longer set' : climbed === 0 ? 'Everybody is still on the first step' : `${climbed.toLocaleString('en-US')} ${climbed === 1 ? 'person has' : 'people have'} climbed`} facts={totalHolders > 0 ? `${tierHoldersLabel(totalHolders)} · all apps` : nobody.description} />
      ) : (
        <p className="text-sm text-fg-secondary"><span className="font-semibold text-fg">{nobody.title}.</span> {nobody.description}</p>
      )}

      {/* Who earns most, what you owe, and what testers are working on. */}
      <RewardsOverviewHighlights pendingPayoutUsd={pendingLiability} projectId={projectId} />

      {/* ── Debug: 24h activity feed ── */}
      <Section title={`What earned points in the last 24 hours${countedFor(feedData)}`}>
        {/* One inline strip (2026-11-18): four grey boxes sat inside this card. */}
        {feedData && feedData.stats_24h.total > 0 && (
          <p className="figure-row mb-2" data-testid="rewards-feed-strip">
            <span className="whitespace-nowrap"><span className="ground-figure text-fg">+{feedData.stats_24h.points_awarded.toLocaleString('en-US')}</span> pts</span>
            <span className="whitespace-nowrap"><span className="ground-figure text-fg">{feedData.stats_24h.total}</span> events</span>
            <span className="whitespace-nowrap"><span className="ground-figure text-fg">{feedData.stats_24h.accepted}</span> accepted</span>
            <span className={`whitespace-nowrap ${feedData.stats_24h.rejected > 0 ? 'text-danger-foreground' : ''}`}>
              <span className={`ground-figure ${feedData.stats_24h.rejected > 0 ? '' : 'text-fg'}`}>{feedData.stats_24h.rejected}</span> rejected
              {feedData.stats_24h.rejection_rate_pct > 0 ? ` (${feedData.stats_24h.rejection_rate_pct}%)` : ''}
            </span>
          </p>
        )}

        {/* "Nothing came in" is an answer: only a feed that was read may give it (BL-443). */}
        {feedError && recentEvents.length === 0 ? (
          <ErrorAlert title="What earned points could not be read" message={feedError} onRetry={reloadFeed} />
        ) : !feedData && feedLoading ? (
          <TableSkeleton rows={3} />
        ) : recentEvents.length === 0 ? (
          <p className="text-sm text-fg-secondary">Nothing came in. What your app sends through the SDK shows here.</p>
        ) : (
          <>
          <div
            role="region"
            aria-label="Activity in the last 24 hours"
            className="@container divide-y divide-rule-subtle border-t border-rule-subtle text-sm"
          >
            {/* Grouped by tester and action (2026-11-18: 32 "session minute +1" rows). */}
            {(feedAll ? recentGroups : recentGroups.slice(0, FEED_PREVIEW)).map((g) => {
              const ev = g.latest
              const rejected = !!g.rejectedReason
              const pairs = readablePairs(ev.metadata)
              const report = reportOfActivity(ev.metadata)
              const everything = metadataPairs(ev.metadata).map((pair) => `${pair.label}: ${pair.value}`).join(' · ')
              return (
                // Points, what earned them, who and when, each in its own column; on a phone who goes under what.
                // mushi-mushi-allowlist: fixed columns, so every row's words start at the same x
                <div key={g.key} className="grid grid-cols-[3.25rem_minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5 py-2 @2xl:grid-cols-[3.25rem_12rem_minmax(0,1fr)_auto]" data-testid="rewards-feed-group">
                  <span className="col-start-2 row-start-1 min-w-0 font-semibold text-fg wrap-break-word" title={g.action}>
                    {activityActionLabel(g.action, ev.metadata)}
                  </span>
                  <span className="col-start-1 row-start-1 text-right text-base font-bold tabular-nums text-fg">
                    {rejected ? <><span aria-hidden="true">–</span><span className="sr-only">No points</span></> : g.count > 1 || ev.points_awarded != null ? `+${g.points.toLocaleString('en-US')}` : null}
                  </span>
                  <span className="col-start-2 row-start-2 flex min-w-0 flex-wrap items-baseline gap-x-3 text-fg-secondary wrap-break-word @2xl:col-start-3 @2xl:row-start-1" title={everything || undefined}>
                    <span><span className="text-fg">{g.tester}</span>{g.count > 1 ? <span className="tabular-nums"> · {g.count} events</span> : null}</span>
                    {rejected && g.rejectedReason ? <span>{flagLabel(g.rejectedReason)}</span> : null}
                    {pairs.length > 0 ? <span className="min-w-0 truncate">{g.count > 1 ? 'latest: ' : ''}{pairs.map((pair) => `${pair.label}: ${pair.value}`).join(' · ')}</span> : null}
                    {report ? <Link to={`/reports/${report}`} className="text-accent-foreground underline underline-offset-2 hover:text-accent">{g.count > 1 ? 'See the latest report' : 'See the report'}</Link> : null}
                  </span>
                  <span className="col-start-3 row-start-1 text-right whitespace-nowrap text-fg-secondary @2xl:col-start-4">
                    <RelativeTime value={ev.created_at} />
                  </span>
                </div>
              )
            })}
          </div>
          {recentGroups.length > FEED_PREVIEW && (
            <button
              type="button"
              className="mt-2 text-sm text-accent-foreground underline underline-offset-2 hover:text-accent"
              aria-expanded={feedAll}
              onClick={() => setFeedAll((v) => !v)}
              data-testid="rewards-feed-toggle"
            >
              {feedAll ? 'Show fewer' : `Show all ${recentGroups.length}`}
            </button>
          )}
          </>
        )}
      </Section>
    </PanelGroup>
  )
}
