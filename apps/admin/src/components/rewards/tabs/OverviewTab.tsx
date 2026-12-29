/**
 * FILE: apps/admin/src/components/rewards/tabs/OverviewTab.tsx
 * PURPOSE: The Rewards Overview tab.
 */

import { useState } from 'react'
import { useRealtimeReload } from '../../../lib/realtime'
import { usePageData } from '../../../lib/usePageData'
import { Section, ErrorAlert, PanelGroup, RelativeTime } from '../../ui'
import { TableSkeleton } from '../../skeletons/TableSkeleton'
import { PointsGround } from '../../ground/places/PointsGround'
import { tierSteps } from '../tierLadder'
import { RewardsOverviewHighlights } from '../RewardsOverviewHighlights'
import { eventsInLast24h, groupActivityEvents, tierEmptyMessage } from '../overviewHelpers'
import { flagLabel, tierHoldersLabel } from '../rewardsView'
import { activityActionLabel, metadataPairs } from './activityMetadata'
import type { ActivityFeed, RewardTier } from './panelShared'

interface OverviewData {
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
  const { data: feedData, reload: reloadFeed } = usePageData<ActivityFeed>(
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
  const nobody = tierEmptyMessage(data?.active_contributors_30d ?? 0)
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
        <PointsGround steps={steps} title={totalHolders === 0 ? nobody.title : !ladderKnown ? 'These steps are no longer set' : climbed === 0 ? 'Everybody is still on the first step' : `${climbed.toLocaleString('en-US')} ${climbed === 1 ? 'person has' : 'people have'} climbed`} facts={totalHolders > 0 ? tierHoldersLabel(totalHolders) : nobody.description} />
      ) : (
        <p className="text-sm text-fg-secondary"><span className="font-semibold text-fg">{nobody.title}.</span> {nobody.description}</p>
      )}

      {/* Who earns most, what you owe, and what testers are working on. */}
      <RewardsOverviewHighlights pendingPayoutUsd={pendingLiability} projectId={projectId} />

      {/* ── Debug: 24h activity feed ── */}
      {/* Every app in the team: the open app's rewards switch does not scope this feed. */}
      <Section title="What earned points in the last 24 hours, all apps">
        {/* One inline strip (2026-11-18): four grey boxes sat inside this card. */}
        {feedData && feedData.stats_24h.total > 0 && (
          <p className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-secondary" data-testid="rewards-feed-strip">
            <span className="whitespace-nowrap"><span className="font-semibold tabular-nums text-fg">{feedData.stats_24h.total}</span> events</span>
            <span className="whitespace-nowrap"><span className="font-semibold tabular-nums text-fg">{feedData.stats_24h.accepted}</span> accepted</span>
            <span className={`whitespace-nowrap ${feedData.stats_24h.rejected > 0 ? 'text-danger-foreground' : ''}`}>
              <span className={`font-semibold tabular-nums ${feedData.stats_24h.rejected > 0 ? '' : 'text-fg'}`}>{feedData.stats_24h.rejected}</span> rejected
              {feedData.stats_24h.rejection_rate_pct > 0 ? ` (${feedData.stats_24h.rejection_rate_pct}%)` : ''}
            </span>
            <span className="whitespace-nowrap"><span className="font-semibold tabular-nums text-fg">+{feedData.stats_24h.points_awarded.toLocaleString()}</span> pts</span>
          </p>
        )}

        {recentEvents.length === 0 ? (
          <p className="text-sm text-fg-secondary">Nothing came in. What your app sends through the SDK shows here.</p>
        ) : (
          <>
          <div
            role="region"
            aria-label="Activity in the last 24 hours"
            className="divide-y divide-rule-subtle text-sm"
          >
            {/* Grouped by tester and action (2026-11-18: 32 "session minute +1" rows). */}
            {(feedAll ? recentGroups : recentGroups.slice(0, FEED_PREVIEW)).map((g) => {
              const ev = g.latest
              const rejected = !!g.rejectedReason
              return (
                <div key={g.key} className={`py-1.5 flex items-start gap-2 `} data-testid="rewards-feed-group">
                  {/* A name, not a status: neutral (2026-11-19: green chips). */}
                  <span
                    className="w-36 shrink-0 break-words text-fg-secondary sm:w-44"
                    title={g.action}
                  >
                    {activityActionLabel(g.action, ev.metadata)}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-x-1.5">
                      <span className="min-w-0 break-words text-fg-secondary">
                        <span className="text-fg">{g.tester}</span>
                        {g.count > 1 && <span className="tabular-nums"> · {g.count} events</span>}
                      </span>
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2">
                        {!rejected && (g.count > 1 || ev.points_awarded != null) && (
                          <span className="font-semibold text-fg tabular-nums">+{g.points}</span>
                        )}
                        {rejected && g.rejectedReason && (
                          <span className="text-fg-secondary text-xs truncate max-w-48">{flagLabel(g.rejectedReason)}</span>
                        )}
                        <span className="text-fg-secondary text-xs whitespace-nowrap">
                          <RelativeTime value={ev.created_at} />
                        </span>
                      </div>
                    </div>
                    {(() => {
                      const pairs = metadataPairs(ev.metadata)
                      if (pairs.length === 0) return null
                      return (
                        <div className="text-xs text-fg-secondary mt-0.5 truncate">
                          {g.count > 1 ? 'latest: ' : ''}
                          {pairs.map((pair, i) => (
                            <span key={pair.key}>
                              {i > 0 ? ' · ' : ''}
                              {pair.label}: <span>{pair.value}</span>
                            </span>
                          ))}
                        </div>
                      )
                    })()}
                  </div>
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
