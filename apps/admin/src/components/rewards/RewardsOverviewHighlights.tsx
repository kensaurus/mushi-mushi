/**
 * FILE: apps/admin/src/components/rewards/RewardsOverviewHighlights.tsx
 * PURPOSE: The top of Rewards Overview (console journeys 2026-10-27):
 *          "are testers earning, and do I owe payouts?" as three columns: the
 *          top testers of the last 30 days, the payouts waiting, and the
 *          quests testers can work on. It replaces four tiles that repeated
 *          the page status above them.
 */

import { Link } from 'react-router-dom'
import { BarCell } from '../signal/BarCell'
import { usePageData } from '../../lib/usePageData'
import { testerLabel } from './overviewHelpers'
import { questsForApp, topTesters } from './rewardsView'

interface LeaderRow {
  end_user_id: string
  points_30d: number
  end_users: { external_user_id: string; display_name: string | null; last_seen_at?: string | null } | null
}

interface QuestRow {
  id: string
  name: string
  completion_points: number
  enabled: boolean
  project_id?: string | null
}

/** Enough rows that dropping testers whose 30-day total was not recounted still leaves five. */
const LEADER_FETCH = 25

const LINK = 'text-sm text-accent-foreground underline underline-offset-2 hover:text-accent'

function CardTitle({ children }: { children: string }) {
  return <h3 className="section-title">{children}</h3>
}

export function RewardsOverviewHighlights({ pendingPayoutUsd, projectId = null }: { pendingPayoutUsd: number; projectId?: string | null }) {
  const leaders = usePageData<{ data: LeaderRow[] }>(`/v1/admin/rewards/leaderboard?range=30d&limit=${LEADER_FETCH}&offset=0`)
  const quests = usePageData<QuestRow[]>('/v1/admin/rewards/quests')
  // Same stale rule as Contributors, so the two tabs rank the same testers.
  const top = topTesters(leaders.data?.data ?? [])
  const live = questsForApp(quests.data ?? [], projectId).mine.filter((q) => q.enabled).sort((a, b) => b.completion_points - a.completion_points).slice(0, 3)

  return (
    // $0.00 waiting is already in the status line above: the Payouts card shows only when money is owed (2026-11-18).
    <div className={`grid grid-cols-1 gap-x-8 gap-y-4 ${pendingPayoutUsd > 0 ? 'md:grid-cols-3' : 'md:grid-cols-2'}`} data-testid="rewards-overview-highlights">
      <section className="min-w-0">
        {/* Testers and points are counted across every app in the team; the open app's switch doesn't scope them. */}
        <CardTitle>Top testers in 30 days, all apps</CardTitle>
        {leaders.loading && !leaders.data ? (
          <p className="mt-2 text-sm text-fg-secondary">Loading…</p>
        ) : top.length === 0 ? (
          <p className="mt-2 text-sm text-fg-secondary">Nobody earned points in the last 30 days.</p>
        ) : (
          <ol aria-label="Top testers" className="mt-2 space-y-1">
            {top.map((r, i) => (
              <li key={r.end_user_id} className="flex min-w-0 items-center gap-2 text-sm">
                <span className="w-4 shrink-0 text-right tabular-nums text-fg-secondary">{i + 1}</span>
                <span className="min-w-0 flex-1 truncate text-fg">{testerLabel(r.end_users)}</span>
                <BarCell value={r.points_30d} max={top[0]!.points_30d} text={<span className="text-sm">{r.points_30d.toLocaleString('en-US')} pts</span>} widthClass="w-24" />
              </li>
            ))}
          </ol>
        )}
        <Link to="/rewards?tab=contributors" className={`mt-2 inline-block ${LINK}`}>
          See every tester
        </Link>
      </section>

      {pendingPayoutUsd > 0 && (
      <section className="min-w-0" data-testid="rewards-payouts-card">
        <CardTitle>Payouts waiting</CardTitle>
        <p className={`mt-2 text-base font-semibold tabular-nums ${pendingPayoutUsd > 0 ? 'text-warn-foreground' : 'text-fg'}`}>${pendingPayoutUsd.toFixed(2)}</p>
        <p className="mt-1 text-sm text-fg-secondary">
          A monthly run pays these after Stripe’s identity check. It is switched off in the hosted service.
        </p>
        <Link to="/rewards?tab=settings" className={`mt-2 inline-block ${LINK}`}>
          Review payouts
        </Link>
      </section>
      )}

      <section className="min-w-0">
        <CardTitle>Quests</CardTitle>
        {quests.loading && !quests.data ? (
          <p className="mt-2 text-sm text-fg-secondary">Loading…</p>
        ) : live.length === 0 ? (
          <p className="mt-2 text-sm text-fg-secondary">No quests running. A quest walks new testers through a flow for bonus points.</p>
        ) : (
          <ul aria-label="Running quests" className="mt-2 space-y-1">
            {live.map((q) => (
              <li key={q.id} className="flex min-w-0 items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate text-fg">{q.name}</span>
                <span className="shrink-0 font-semibold tabular-nums text-fg">+{q.completion_points} pts</span>
              </li>
            ))}
          </ul>
        )}
        <Link to="/rewards?tab=quests" className={`mt-2 inline-block ${LINK}`}>
          {live.length === 0 ? 'Add a quest' : 'Manage quests'}
        </Link>
      </section>
    </div>
  )
}
