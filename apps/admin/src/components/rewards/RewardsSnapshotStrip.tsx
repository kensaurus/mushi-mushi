/**
 * FILE: RewardsSnapshotStrip.tsx
 * PURPOSE: The one line above every Rewards tab: does the program run, what waits for a person, and the button
 *          that settles it. It leads with what the server calls most pressing; a program that runs says who
 *          earned what in 30 days.
 */

import { Btn, PageStatus } from '../ui'
import type { RewardsStats, RewardsTabId } from './types'
import { rewardsLead, type RewardsLeadInput } from './rewardsLead'

interface Props extends Omit<RewardsLeadInput, 'stats'> {
  stats: RewardsStats
  statsFetchedAt: string | null
  statsValidating?: boolean
  /** The open tab: the button goes when it would lead there, and is filled on the Overview only. */
  active?: RewardsTabId
  onTab: (tab: RewardsTabId) => void
  onEnable?: () => void
  enabling?: boolean
}

export function RewardsSnapshotStrip({ stats, statsFetchedAt, statsValidating, active = 'overview', onTab, onEnable, enabling, ...input }: Props) {
  const lead = rewardsLead({ stats, ...input })
  const variant = active === 'overview' ? 'primary' : 'ghost'
  const next = lead.next
  return (
    <PageStatus
      ariaLabel="Thank-you points status"
      tone={lead.tone}
      sentence={lead.sentence}
      freshness={{ at: statsFetchedAt, isValidating: statsValidating }}
      action={
        !next ? undefined
          : next.kind === 'plans' ? <Btn kind="open" to="/billing" size="sm" variant={variant}>View plans</Btn>
            : next.kind === 'enable' ? <Btn kind="save" size="sm" variant={variant} loading={enabling} onClick={onEnable}>Turn on rewards</Btn>
              : next.tab === active ? undefined
                : <Btn kind="open" size="sm" variant={variant} onClick={() => onTab(next.tab)} data-testid="rewards-first-action">{next.label}</Btn>
      }
    />
  )
}
