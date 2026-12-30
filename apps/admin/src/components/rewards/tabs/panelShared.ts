/**
 * FILE: apps/admin/src/components/rewards/tabs/panelShared.ts
 * PURPOSE: Row shapes and tier styling shared by the Rewards tab panels.
 */

import { CHIP_TONE } from '../../../lib/chipTone'

export interface RewardRule {
  id: string
  action: string
  base_points: number
  max_per_day: number | null
  max_per_user_lifetime: number | null
  multiplier_eligible: boolean
  enabled: boolean
  project_id: string | null
  organization_id: string
}

export interface RewardTier {
  id: string
  slug: string
  display_name: string
  display_order: number
  points_threshold: number
  perks: Record<string, unknown>
  host_credit_payload: Record<string, unknown> | null
  monetary_reward_usd: number | null
  enabled: boolean
}

export const TIER_BADGE: Record<string, string> = {
  free:        'bg-surface-overlay text-fg-secondary',
  explorer:    CHIP_TONE.info,
  contributor: 'bg-brand/12 text-brand border border-brand/28',
  // A tier is a name, not a warning: no amber (2026-11-19).
  champion:    'bg-surface-overlay text-fg border border-fg-secondary/40',
}

interface ActivityEvent24h {
  id: string
  action: string
  points_awarded: number | null
  rejected_reason: string | null
  metadata: Record<string, unknown> | null
  created_at: string
  end_users: { external_user_id: string; display_name: string | null } | null
}

export interface ActivityFeed {
  /** The app it was counted for; absent or null = every app of the team. */
  project_id?: string | null
  events: ActivityEvent24h[]
  stats_24h: {
    total: number
    accepted: number
    rejected: number
    points_awarded: number
    rejection_rate_pct: number
    top_actions: { action: string; count: number }[]
  }
}
