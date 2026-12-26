/**
 * FILE: RewardsTabNav.tsx
 * PURPOSE: Tab navigation for Rewards — SegmentedControl underline tabs.
 */

import { useMemo } from 'react'
import { SegmentedControl } from '../ui'
import type { RewardsTabId } from './types'
import { REWARDS_TABS } from './rewardsTabs'

interface Props {
  active: RewardsTabId
  onChange: (id: RewardsTabId) => void
  /** The simulator only runs for who may change the app. */
  maySimulate?: boolean
}

export function RewardsTabNav({ active, onChange, maySimulate = true }: Props) {
  const options = useMemo(
    () => REWARDS_TABS.filter((t) => maySimulate || t.id !== 'sandbox').map((t) => ({ id: t.id, label: t.label })),
    [maySimulate],
  )

  // One tab strip at every width: it scrolls with its own fade and arrows (ui/strip-scroll).
  // It used to sit in a second scroll box with a thin scrollbar on desktop, and `wrap` on a
  // phone, which underline tabs ignore (walk r9: every tab strip shares one overflow behaviour).
  return (
    <SegmentedControl<RewardsTabId> appearance="tabs"
      ariaLabel="Rewards sections"
      value={active}
      options={options}
      onChange={onChange}
      size="sm"
    />
  )
}
