/**
 * FILE: panels.tsx
 * PURPOSE: Rewards tab panel implementations extracted from RewardsPage.
 */

import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { apiFetch } from '../../../lib/supabase'
import { useRealtimeReload } from '../../../lib/realtime'
import { usePageData } from '../../../lib/usePageData'
import { useToast } from '../../../lib/toast'
import { useEntitlements } from '../../../lib/useEntitlements'
import {
  Card,
  Section,
  Badge,
  Btn,
  Input,
  SecretInput,
  EmptyState,
  ErrorAlert,
  SelectField,
  StatCard,
  RelativeTime,
  SegmentedControl,
  DetailRows,
  Tooltip,
  type DetailRowItem,
} from '../../ui'
import {
  IconRewards,
  IconUser,
  IconShield,
  IconGauge,
  IconIntegrations,
  IconQuery,
  IconDashboard,
  IconChevronRight,
  IconChevronDown,
  IconChevronUp,
  IconCheck,
  IconClose,
  IconTrash,
} from '../../icons'
import { Drawer } from '../../Drawer'
import { TableSkeleton } from '../../skeletons/TableSkeleton'
import { RewardsOverviewHighlights } from '../RewardsOverviewHighlights'
import { eventsInLast24h, groupActivityEvents, sortTiersByLadder, testerLabel, tierEmptyMessage } from '../overviewHelpers'
import {
  DEFAULT_SIM_LINES,
  flagLabel,
  knownActionNames,
  points30dCell,
  questRowState,
  questsForApp,
  retentionLift,
  tierHoldersLabel,
  type RetentionData,
} from '../rewardsView'
import { useMediaQuery } from '../../../lib/useMediaQuery'
import { CHIP_TONE, chipToneKeyOf } from '../../../lib/chipTone'
import { httpsUrl, numberInRange, token } from '../../../lib/validators'
import { plainApiError } from '../../../lib/humanizeApiError'
import { WebhookSecretReveal, revealedSecretFromMeta, type RevealedWebhookSecret } from '../WebhookSecretReveal'
import { useConfirmAction } from '../useConfirmAction'
import { describeWebhookTest, type WebhookTestSummary } from '../webhookTestOutcome'
import { paginationWindow } from '../paginationWindow'
import { activityActionLabel, metadataPairs } from './activityMetadata'
import { StatusGlyph } from '../../signal/StatusGlyph'
import { consoleDate } from '../../../lib/format'

// ─── Types ────────────────────────────────────────────────────

interface OverviewData {
  active_contributors_30d: number
  points_awarded_30d: number
  tier_distribution: Record<string, number>
  pending_payout_liability_usd: number
}

interface RewardRule {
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

interface RewardTier {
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

interface Contributor {
  end_user_id: string
  total_points: number
  points_30d: number
  end_users: {
    external_user_id: string
    display_name: string | null
    anti_fraud_flags: string[]
    last_seen_at: string
  }
  reward_tiers: { slug: string; display_name: string } | null
}

interface WebhookRow {
  id: string
  url: string
  events: string[]
  enabled: boolean
  last_delivered_at: string | null
  last_status: number | null
}

interface IdentityProvider {
  id: string
  project_id: string
  provider: 'apple' | 'google' | 'supabase' | 'custom'
  jwks_url: string
  audience: string | null
  issuer: string | null
  enabled: boolean
  created_at: string
}

interface ProjectOption {
  id: string
  name: string
}

// ─── Design tokens ───────────────────────────────────────────

const TIER_BADGE: Record<string, string> = {
  free:        'bg-surface-overlay text-fg-secondary',
  explorer:    CHIP_TONE.info,
  contributor: 'bg-brand/12 text-brand border border-brand/28',
  // A tier is a name, not a warning: no amber (2026-11-19).
  champion:    'bg-surface-overlay text-fg border border-fg-secondary/40',
}

// ─── Overview tab ────────────────────────────────────────────

interface ActivityEvent24h {
  id: string
  action: string
  points_awarded: number | null
  rejected_reason: string | null
  metadata: Record<string, unknown> | null
  created_at: string
  end_users: { external_user_id: string; display_name: string | null } | null
}

interface ActivityFeed {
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
  const { data: tierList } = usePageData<RewardTier[]>('/v1/admin/rewards/tiers')

  useRealtimeReload(
    ['end_user_activity', 'end_user_points'],
    () => { reload(); reloadFeed() },
    { debounceMs: 2_000, projectId },
  )

  if (loading) return <TableSkeleton rows={3} />
  if (error) return <ErrorAlert message={error} />

  // Ladder order, not head count (2026-11-18: Explorer, Champion, Contributor).
  const tierEntries = sortTiersByLadder(Object.entries(data?.tier_distribution ?? {}), tierList)

  const totalHolders = tierEntries.reduce((sum, [, n]) => sum + n, 0)
  const pendingLiability = data?.pending_payout_liability_usd ?? 0
  // The server's feed can reach past a day; the section promises the last 24 h.
  const recentEvents = eventsInLast24h(feedData?.events ?? [])
  const recentGroups = groupActivityEvents(recentEvents)

  return (
    <div className="space-y-4">
      {/* First: who earns most, what you owe, and what testers are working on. */}
      <RewardsOverviewHighlights pendingPayoutUsd={pendingLiability} projectId={projectId} />

      <Section title="Tier distribution" icon={<IconRewards />}>
        {tierEntries.length > 0 && (
          // Scope said, so it never reads as the 30-day tester count above it.
          <p className="mb-2 text-2xs text-fg-muted" data-testid="rewards-tier-scope">{tierHoldersLabel(totalHolders)}</p>
        )}
        {tierEntries.length === 0 ? (
          <EmptyState {...tierEmptyMessage(data?.active_contributors_30d ?? 0)} />
        ) : (
          <div className="space-y-2">
            {tierEntries.map(([slug, count]) => {
              const pct = totalHolders > 0 ? Math.round((count / totalHolders) * 100) : 0
              const badgeCls = TIER_BADGE[slug.toLowerCase()] ?? 'bg-surface-overlay text-fg-secondary'
              return (
                <div key={slug} className="flex items-center gap-3">
                  <Badge className={`inline-flex items-center rounded-full px-2 py-0.5 text-2xs font-semibold capitalize shrink-0 w-28 ${badgeCls}`}>
                    {slug}
                  </Badge>
                  <div className="flex-1 min-w-0">
                    <div className="h-1.5 rounded-full bg-surface-overlay overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-[transform,opacity] ${TIER_BAR[slug.toLowerCase()] ?? 'bg-fg-faint'}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                  <span className="text-xs text-fg-muted tabular-nums shrink-0 whitespace-nowrap text-right">
                    {count} ({pct}%)
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </Section>


      {/* ── Debug: 24h activity feed ── */}
      {/* Every app in the team: the open app's rewards switch does not scope this feed. */}
      <Section title="Activity feed · all apps · last 24 h" icon={<IconGauge />}>
        {/* One inline strip (2026-11-18): four grey boxes sat inside this card. */}
        {feedData && (
          <p className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted" data-testid="rewards-feed-strip">
            <span className="whitespace-nowrap"><span className="font-semibold tabular-nums text-fg">{feedData.stats_24h.total}</span> events</span>
            <span className="whitespace-nowrap"><span className="font-semibold tabular-nums text-fg">{feedData.stats_24h.accepted}</span> accepted</span>
            <span className={`whitespace-nowrap ${feedData.stats_24h.rejected > 0 ? 'text-danger-foreground' : ''}`}>
              <span className={`font-semibold tabular-nums ${feedData.stats_24h.rejected > 0 ? '' : 'text-fg'}`}>{feedData.stats_24h.rejected}</span> rejected
              {feedData.stats_24h.rejection_rate_pct > 0 ? ` (${feedData.stats_24h.rejection_rate_pct}%)` : ''}
            </span>
            <span className="whitespace-nowrap"><span className="font-semibold tabular-nums text-fg">+{feedData.stats_24h.points_awarded.toLocaleString()}</span> pts</span>
          </p>
        )}

        {feedData && feedData.stats_24h.top_actions.length > 0 && (
          <div className="mb-3 flex flex-wrap gap-1.5">
            {feedData.stats_24h.top_actions.map(({ action, count }) => (
              <Badge tone="neutral" key={action} title={action}>
                <span className="text-fg">{activityActionLabel(action)}</span>
                <span className="text-fg-faint">×{count}</span>
              </Badge>
            ))}
          </div>
        )}

        {recentEvents.length === 0 ? (
          <EmptyState title="No events in last 24 hours" description="Activity events will appear here as SDK clients send data." />
        ) : (
          <>
          <div
            role="region"
            aria-label="Activity in the last 24 hours"
            className="divide-y divide-edge-subtle text-xs"
          >
            {/* Grouped by tester and action (2026-11-18: 32 "session minute +1" rows). */}
            {(feedAll ? recentGroups : recentGroups.slice(0, FEED_PREVIEW)).map((g) => {
              const ev = g.latest
              const rejected = !!g.rejectedReason
              return (
                <div key={g.key} className={`py-1.5 flex items-start gap-2 ${rejected ? 'opacity-50' : ''}`} data-testid="rewards-feed-group">
                  {/* A name, not a status: neutral (2026-11-19: green chips). */}
                  <span
                    className={`shrink-0 inline-flex items-center rounded-sm px-1.5 py-0.5 text-2xs mt-0.5 max-w-64 break-words bg-surface-overlay ${rejected ? 'text-fg-faint' : 'text-fg-secondary'}`}
                    title={g.action}
                  >
                    {activityActionLabel(g.action, ev.metadata)}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 justify-between">
                      <span className="min-w-0 break-words text-fg-muted">
                        <span className="text-fg">{g.tester}</span>
                        {g.count > 1 && <span className="tabular-nums"> · {g.count} events</span>}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        {!rejected && (g.count > 1 || ev.points_awarded != null) && (
                          <span className="font-semibold text-ok-foreground tabular-nums">+{g.points}</span>
                        )}
                        {rejected && g.rejectedReason && (
                          // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
                          <span className="text-fg-faint text-2xs truncate max-w-[100px]">{g.rejectedReason}</span>
                        )}
                        <span className="text-fg-faint text-2xs whitespace-nowrap">
                          <RelativeTime value={ev.created_at} />
                        </span>
                      </div>
                    </div>
                    {(() => {
                      const pairs = metadataPairs(ev.metadata)
                      if (pairs.length === 0) return null
                      return (
                        <div className="text-2xs text-fg-faint mt-0.5 truncate">
                          {g.count > 1 ? 'latest: ' : ''}
                          {pairs.map((pair, i) => (
                            <span key={pair.key}>
                              {i > 0 ? ' · ' : ''}
                              {pair.label}: <span className="font-mono">{pair.value}</span>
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
              className="mt-2 text-2xs text-accent-foreground underline underline-offset-2 hover:text-accent"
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
    </div>
  )
}

const TIER_BAR: Record<string, string> = {
  free:        'bg-fg-faint',
  explorer:    'bg-info',
  contributor: 'bg-brand',
  champion:    'bg-fg-secondary',
}

// ─── Activity rules tab ──────────────────────────────────────

/** What the server awards with no rule rows (LEGACY_POINT_TABLE): event name · points. */
const BUILTIN_POINTS: ReadonlyArray<{ action: string; points: number }> = [
  { action: 'report.submitted', points: 10 },
  { action: 'report.triaged', points: 50 },
  { action: 'session_minute', points: 1 },
]

export function ActivityRulesTab({ canEdit }: { canEdit: boolean }) {
  const toast = useToast()
  const { data: rules, loading, error, reload } = usePageData<RewardRule[]>(
    `/v1/admin/rewards/rules`,
  )

  const [saving, setSaving] = useState(false)
  const [edited, setEdited] = useState<Record<string, Partial<RewardRule>>>({})

  const patch = (id: string, key: keyof RewardRule, value: unknown) => {
    setEdited((prev) => ({ ...prev, [id]: { ...prev[id], [key]: value } }))
  }

  const saveAll = useCallback(async () => {
    if (!canEdit) return
    setSaving(true)
    const payload = (rules ?? []).map((r) => ({ ...r, ...(edited[r.id] ?? {}) }))
    const res = await apiFetch('/v1/admin/rewards/rules', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    setSaving(false)
    if (res.ok) { toast.success('Rules saved'); setEdited({}); reload() }
    else toast.error('Save failed')
  }, [rules, edited, canEdit, reload, toast])

  // One-click "enable rewards with recommended defaults" (Workstream D4).
  const applyPresets = useCallback(async () => {
    if (!canEdit) return
    setSaving(true)
    const res = await apiFetch('/v1/admin/rewards/presets/apply', { method: 'POST' })
    setSaving(false)
    if (res.ok) { toast.success('Recommended rewards enabled'); reload() }
    else toast.error('Could not apply presets')
  }, [canEdit, reload, toast])

  if (loading) return <TableSkeleton rows={8} />
  if (error) return <ErrorAlert message={error} />

  const allRules = rules ?? []

  return (
    <div className="space-y-4">
      {!canEdit && (
        <div className="rounded-xl p-3 text-xs bg-warn-muted/50 text-warn-foreground border border-warn/25">
          Upgrade to Builder or higher to configure activity rules.
        </div>
      )}

      <Section
        title="Point rules"
        icon={<IconGauge />}
        action={
          canEdit && allRules.length > 0 ? (
            <Btn kind="save"
              variant="primary"
              size="sm"
              loading={saving}
              onClick={saveAll}
              disabled={Object.keys(edited).length === 0}
              title={Object.keys(edited).length === 0 ? 'Change a value to save' : undefined}
            >
              Save rules
            </Btn>
          ) : undefined
        }
      >
        {allRules.length === 0 ? (
          // Points are still awarded with no rule rows: the built-in values apply
          // (2026-11-18: "No custom rules yet" sat beside a feed of awarded points).
          // The three values as a table, not a sentence that wrapped "1." to the start of a
          // line where it read as a list number (2026-11-19).
          <div className="space-y-2" data-testid="rewards-builtin-values">
            <p className="text-xs font-medium text-fg">Built-in point values in use</p>
            <table className="text-xs">
              <thead className="sr-only">
                <tr><th>Event</th><th>Points</th></tr>
              </thead>
              <tbody className="divide-y divide-edge-subtle">
                {BUILTIN_POINTS.map((r) => (
                  <tr key={r.action}>
                    <td className="py-1 pr-6 font-mono text-fg-secondary">{r.action}</td>
                    <td className="py-1 text-right tabular-nums text-fg">{r.points}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-2xs text-fg-muted">Copy them into rules you can edit; any recommended tier you don&apos;t have yet is added too.</p>
            {canEdit && (
              <Btn kind="save" variant="primary" size="sm" loading={saving} onClick={applyPresets}>
                Use recommended defaults
              </Btn>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-edge-subtle text-left text-fg-muted uppercase tracking-wider">
                  <th className="py-2 pr-4">Action</th>
                  <th className="py-2 pr-4">Base pts</th>
                  <th className="py-2 pr-4">Daily cap</th>
                  <th className="py-2 pr-4">Lifetime cap</th>
                  <th className="py-2">Enabled</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-edge-subtle">
                {allRules.map((rule) => {
                  const e = edited[rule.id] ?? {}
                  const cur = { ...rule, ...e }
                  return (
                    <tr key={rule.id}>
                      <td className="py-2 pr-4 font-mono text-fg-secondary">{rule.action}</td>
                      <td className="py-2 pr-4">
                        <Input
                          type="number"
                          value={String(cur.base_points)}
                          onChange={(ev) => patch(rule.id, 'base_points', parseInt(ev.target.value, 10))}
                          disabled={!canEdit}
                          className="w-20"
                        />
                      </td>
                      <td className="py-2 pr-4">
                        <Input
                          type="number"
                          placeholder="∞"
                          value={cur.max_per_day != null ? String(cur.max_per_day) : ''}
                          onChange={(ev) => patch(rule.id, 'max_per_day', ev.target.value ? parseInt(ev.target.value, 10) : null)}
                          disabled={!canEdit}
                          className="w-20"
                        />
                      </td>
                      <td className="py-2 pr-4">
                        <Input
                          type="number"
                          placeholder="∞"
                          value={cur.max_per_user_lifetime != null ? String(cur.max_per_user_lifetime) : ''}
                          onChange={(ev) => patch(rule.id, 'max_per_user_lifetime', ev.target.value ? parseInt(ev.target.value, 10) : null)}
                          disabled={!canEdit}
                          className="w-20"
                        />
                      </td>
                      <td className="py-2">
                        <input
                          type="checkbox"
                          checked={Boolean(cur.enabled)}
                          onChange={(e) => patch(rule.id, 'enabled', e.target.checked)}
                          disabled={!canEdit}
                          className="h-3.5 w-3.5 rounded border-edge text-brand focus:ring-brand/50"
                        />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  )
}

// ─── Tier ladder tab ──────────────────────────────────────────

export function TierLadderTab({ canEdit }: { canEdit: boolean }) {
  const toast = useToast()
  const { data: tiers, loading, error, reload } = usePageData<RewardTier[]>(
    `/v1/admin/rewards/tiers`,
  )
  const [saving, setSaving] = useState(false)
  const [edited, setEdited] = useState<Record<string, Partial<RewardTier>>>({})

  const patch = (id: string, key: keyof RewardTier, value: unknown) => {
    setEdited((prev) => ({ ...prev, [id]: { ...prev[id], [key]: value } }))
  }

  const saveAll = useCallback(async () => {
    if (!canEdit) return
    setSaving(true)
    const payload = (tiers ?? []).map((t) => ({ ...t, ...(edited[t.id] ?? {}) }))
    const res = await apiFetch('/v1/admin/rewards/tiers', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    setSaving(false)
    if (res.ok) { toast.success('Tiers saved'); setEdited({}); reload() }
    else toast.error('Save failed')
  }, [tiers, edited, canEdit, reload, toast])

  if (loading) return <TableSkeleton rows={4} />
  if (error) return <ErrorAlert message={error} />

  const allTiers = (tiers ?? []).sort((a, b) => a.points_threshold - b.points_threshold)

  return (
    <div className="space-y-4">
      {!canEdit && (
        <div className="rounded-xl p-3 text-xs bg-warn-muted/50 text-warn-foreground border border-warn/25">
          Upgrade to Builder or higher to edit tier thresholds.
        </div>
      )}

      <Section
        title="Tier ladder"
        icon={<IconRewards />}
        action={
          canEdit ? (
            <Btn kind="save"
              variant="primary"
              size="sm"
              loading={saving}
              onClick={saveAll}
              disabled={Object.keys(edited).length === 0}
            >
              Save tiers
            </Btn>
          ) : undefined
        }
      >
        {allTiers.length === 0 ? (
          <EmptyState
            title="Using default tiers"
            description="Free → Explorer (100 pts) → Contributor (500 pts) → Champion (2 000 pts)"
          />
        ) : (
          // Flat rows, not cards in the section card; on a phone the badge and switch sit on
          // one line and the fields stack full width (2026-11-18: "Contr", "Champ", "200").
          <div className="divide-y divide-edge-subtle" data-testid="rewards-tier-rows">
            {allTiers.map((tier) => {
              const e = edited[tier.id] ?? {}
              const cur = { ...tier, ...e }
              const badgeCls = TIER_BADGE[tier.slug.toLowerCase()] ?? 'bg-surface-overlay text-fg-secondary'
              return (
                <div key={tier.id} className="py-3 first:pt-0 last:pb-0 flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-3">
                  <div className="flex items-center justify-between gap-3 sm:w-36 sm:shrink-0 sm:flex-col sm:items-start">
                    <Badge className={`inline-flex items-center rounded-full px-2.5 py-1 text-2xs font-semibold capitalize ${badgeCls}`}>
                      {cur.display_name}
                    </Badge>
                    <label className="flex items-center gap-1.5 text-2xs text-fg-muted">
                      <input
                        type="checkbox"
                        checked={Boolean(cur.enabled)}
                        onChange={(ev) => patch(tier.id, 'enabled', ev.target.checked)}
                        disabled={!canEdit}
                        className="h-3.5 w-3.5 rounded border-edge text-brand focus:ring-brand/50"
                      />
                      Enabled
                    </label>
                  </div>
                  <div className="flex-1 grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-3">
                    <Input
                      label="Points threshold"
                      id={`tier-${tier.id}-threshold`}
                      type="number"
                      value={String(cur.points_threshold)}
                      onChange={(ev) => patch(tier.id, 'points_threshold', parseInt(ev.target.value, 10))}
                      disabled={!canEdit}
                      // mushi-mushi-allowlist: threshold input sized to its digits (8 digits, never clipped)
                      className="min-w-[8ch]"
                    />
                    <Input
                      label="Display name"
                      id={`tier-${tier.id}-name`}
                      value={cur.display_name}
                      onChange={(ev) => patch(tier.id, 'display_name', ev.target.value)}
                      disabled={!canEdit}
                    />
                    {cur.monetary_reward_usd != null && (
                      <Input
                        label="Monetary reward (USD)"
                        id={`tier-${tier.id}-usd`}
                        type="number"
                        step="0.01"
                        value={String(cur.monetary_reward_usd)}
                        onChange={(ev) => patch(tier.id, 'monetary_reward_usd', parseFloat(ev.target.value))}
                        disabled={!canEdit}
                        // mushi-mushi-allowlist: threshold input sized to its digits (8 digits, never clipped)
                        className="min-w-[8ch]"
                      />
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </Section>
    </div>
  )
}

// ─── Contributor detail types ────────────────────────────────

interface ContributorActivityEvent {
  action: string
  points_awarded: number | null
  rejected_reason: string | null
  metadata: Record<string, unknown> | null
  created_at: string
}

interface ContributorProfile {
  id: string
  external_user_id: string
  display_name: string | null
  anti_fraud_flags: string[]
  first_seen_at: string | null
  last_seen_at: string | null
  organization_id: string
  project_id: string | null
  metadata: Record<string, unknown> | null
}

interface ContributorDetail {
  profile: ContributorProfile
  points: {
    total_points: number
    current_tier_id: string | null
    reward_tiers: { slug: string; display_name: string; points_threshold: number } | null
  } | null
  activity: ContributorActivityEvent[]
}

// ─── Contributor detail drawer ───────────────────────────────

function ContributorDrawer({
  endUserId,
  displayName,
  onClose,
  onDataChange,
  canEdit = false,
}: {
  endUserId: string
  displayName: string | null
  onClose: () => void
  onDataChange?: () => void
  /** Award / Set tier are writes: hidden on read-only (Free) plans. */
  canEdit?: boolean
}) {
  const toast = useToast()
  const { data: tiers } = usePageData<RewardTier[]>('/v1/admin/rewards/tiers')
  const { data: detail, loading, error, reload: reloadDetail } = usePageData<ContributorDetail>(
    endUserId ? `/v1/admin/rewards/contributors/${endUserId}` : null,
    { deps: [endUserId] },
  )

  const [bonusPoints, setBonusPoints]   = useState('')
  const [bonusReason, setBonusReason]   = useState('')
  const [awardingBonus, setAwardingBonus] = useState(false)
  const [overrideTier, setOverrideTier] = useState('')
  const [tierReason, setTierReason]     = useState('')
  const [settingTier, setSettingTier]   = useState(false)
  const [showActions, setShowActions]   = useState(false)

  const awardBonus = useCallback(async () => {
    const pts = parseInt(bonusPoints, 10)
    if (!pts || pts < 1) { toast.error('Enter a positive point amount'); return }
    if (!bonusReason.trim()) { toast.error('Reason is required'); return }
    setAwardingBonus(true)
    const res = await apiFetch('/v1/admin/rewards/bonus-points', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ end_user_id: endUserId, points: pts, reason: bonusReason.trim() }),
    })
    setAwardingBonus(false)
    if (res.ok) {
      toast.success(`+${pts} pts awarded`)
      setBonusPoints('')
      setBonusReason('')
      reloadDetail()
      onDataChange?.()
    } else {
      toast.error(plainApiError(res.error, 'Could not award the bonus points. Try again.'))
    }
  }, [bonusPoints, bonusReason, endUserId, reloadDetail, onDataChange, toast])

  const setTier = useCallback(async () => {
    if (!overrideTier) { toast.error('Select a tier'); return }
    setSettingTier(true)
    const res = await apiFetch('/v1/admin/rewards/set-tier', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ end_user_id: endUserId, tier_slug: overrideTier, reason: tierReason.trim() || undefined }),
    })
    setSettingTier(false)
    if (res.ok) {
      toast.success('Tier updated')
      setOverrideTier('')
      setTierReason('')
      reloadDetail()
      onDataChange?.()
    } else {
      toast.error(plainApiError(res.error, 'Could not change the tier. Try again.'))
    }
  }, [overrideTier, tierReason, endUserId, reloadDetail, onDataChange, toast])

  const ACTION_TONE: Record<string, string> = {
    report_submit:                 CHIP_TONE.ok,
    screen_view_unique_per_day:    CHIP_TONE.info,
    session_minute:                'bg-brand/12 text-brand border border-brand/28',
    comment_posted:                CHIP_TONE.ok,
    app_launch:                    'bg-surface-overlay text-fg-secondary',
    quest_completed:               CHIP_TONE.warn,
  }

  const profileRows: DetailRowItem[] = detail?.profile
    ? [
        { label: 'External ID',  value: detail.profile.external_user_id, mono: true },
        { label: 'Internal ID',  value: detail.profile.id, mono: true },
        { label: 'First seen',   value: detail.profile.first_seen_at
          ? consoleDate(detail.profile.first_seen_at, { time: true })
          : '—' },
        { label: 'Last seen',    value: detail.profile.last_seen_at
          ? consoleDate(detail.profile.last_seen_at, { time: true })
          : '—' },
        ...(detail.profile.project_id
          ? [{ label: 'Project', value: detail.profile.project_id, mono: true }] as DetailRowItem[]
          : []),
        ...(detail.profile.metadata
          ? [{ label: 'Custom metadata', value: JSON.stringify(detail.profile.metadata), mono: true }] as DetailRowItem[]
          : []),
      ]
    : []

  const tierBadge = detail?.points?.reward_tiers
    ? (TIER_BADGE[detail.points.reward_tiers.slug.toLowerCase()] ?? 'bg-surface-overlay text-fg-secondary')
    : null

  return (
    <Drawer
      open={!!endUserId}
      onClose={onClose}
      width="md"
      title={
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-sm font-semibold text-fg truncate">
            {displayName ?? endUserId.slice(0, 12)}
          </span>
          {tierBadge && detail?.points?.reward_tiers && (
            <Badge className={`inline-flex items-center rounded-full px-2 py-0.5 text-2xs font-semibold capitalize shrink-0 ${tierBadge}`}>
              {detail.points.reward_tiers.display_name}
            </Badge>
          )}
        </div>
      }
      headerAction={
        !canEdit ? undefined :
        <button
          onClick={() => setShowActions((v) => !v)}
          className={`text-2xs font-medium px-2 py-0.5 rounded transition-opacity ${showActions ? 'bg-brand text-brand-fg' : 'text-fg-muted hover:text-fg hover:bg-surface-overlay'}`}
        >
          Admin actions
        </button>
      }
    >
      {loading && <TableSkeleton rows={6} />}
      {error && <div className="p-4 text-xs text-danger">{error}</div>}

      {detail && (
        <div className="p-4 space-y-5 overflow-y-auto">

          {/* ── Admin action panel ─── */}
          {canEdit && showActions && (
            <div className="rounded-xl border border-brand/20 bg-brand/5 p-3 space-y-3">
              <div className="text-2xs font-semibold text-fg">Admin actions</div>

              {/* Award bonus points */}
              <div className="space-y-1.5">
                <div className="text-2xs text-fg-secondary font-medium">Award bonus points</div>
                <div className="flex gap-2">
                  <Input
                    type="number"
                    placeholder="pts"
                    min={1}
                    max={50000}
                    value={bonusPoints}
                    onChange={(e) => setBonusPoints(e.target.value)}
                    className="w-24"
                  />
                  <Input
                    placeholder="Reason (e.g. beta participation)"
                    value={bonusReason}
                    onChange={(e) => setBonusReason(e.target.value)}
                    containerClassName="min-w-0 flex-1"
                  />
                  <Btn kind="send" glyph="pay" variant="success" size="sm" loading={awardingBonus} onClick={awardBonus}>
                    Award
                  </Btn>
                </div>
              </div>

              {/* Override tier */}
              <div className="space-y-1.5 border-t border-brand/15 pt-2.5">
                <div className="text-2xs text-fg-secondary font-medium">Override tier</div>
                <div className="flex gap-2">
                  <SelectField
                    value={overrideTier}
                    onChange={(e) => setOverrideTier(e.target.value)}
                    className="flex-1"
                  >
                    <option value="">— select tier —</option>
                    {(tiers ?? []).map((t) => (
                      <option key={t.id} value={t.slug}>{t.display_name}</option>
                    ))}
                  </SelectField>
                  <Input
                    placeholder="Reason (optional)"
                    value={tierReason}
                    onChange={(e) => setTierReason(e.target.value)}
                    containerClassName="min-w-0 flex-1"
                  />
                  <Btn kind="save" variant="ghost" size="sm" loading={settingTier} onClick={setTier}>
                    Set
                  </Btn>
                </div>
              </div>
            </div>
          )}

          {/* ── KPI strip ─── */}
          <div className="grid grid-cols-2 gap-2">
            <StatCard
              label="Lifetime points"
              value={(detail.points?.total_points ?? 0).toLocaleString()}
              hint="Total points earned since first activity."
            />
            <StatCard
              label="Activity events"
              value={detail.activity.length}
              hint="Last 100 activity events on record."
            />
          </div>

          {/* ── Anti-fraud flags ─── */}
          {(detail.profile.anti_fraud_flags ?? []).length > 0 && (
            <div className="rounded-xl border border-warn/25 bg-warn-muted/40 p-3 text-xs">
              <div className="font-semibold text-warn-foreground mb-1">Anti-fraud flags to review</div>
              <div className="flex flex-wrap gap-1.5 mt-1">
                {detail.profile.anti_fraud_flags.map((f) => (
                  <Badge key={f} tone="warn">{flagLabel(f)}</Badge>
                ))}
              </div>
            </div>
          )}

          {/* ── Profile metadata ─── */}
          <Section title="Profile" icon={<IconUser />}>
            <DetailRows items={profileRows} dense />
          </Section>

          {/* ── Activity log ─── */}
          <Section title={`Activity log (${detail.activity.length} events)`} icon={<IconGauge />}>
            {detail.activity.length === 0 ? (
              <EmptyState title="No activity recorded" description="Activity events appear here as the user interacts with the SDK." />
            ) : (
              // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
              <div className="divide-y divide-edge-subtle text-xs max-h-[420px] overflow-y-auto">
                {detail.activity.map((ev, i) => {
                  const toneKey = ev.action.replace(/:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, '')
                  const tone = ACTION_TONE[toneKey] ?? ACTION_TONE[ev.action] ?? 'bg-surface-overlay text-fg-secondary'
                  const rejected = !!ev.rejected_reason
                  const hasMeta = ev.metadata && Object.keys(ev.metadata).length > 0
                  return (
                    <ActivityEventRow
                      key={i}
                      event={ev}
                      tone={tone}
                      rejected={rejected}
                      hasMeta={hasMeta}
                    />
                  )
                })}
              </div>
            )}
          </Section>

        </div>
      )}
    </Drawer>
  )
}

function ActivityEventRow({
  event,
  tone,
  rejected,
  hasMeta,
}: {
  event: ContributorActivityEvent
  tone: string
  rejected: boolean
  hasMeta: boolean | null
}) {
  const [expanded, setExpanded] = useState(false)

  return (
    <div className={`py-2 ${rejected ? 'opacity-50' : ''}`}>
      <div className="flex items-start gap-2">
        <Badge title={event.action} className={`inline-flex items-center rounded-sm px-1.5 py-0.5 text-2xs shrink-0 mt-0.5 max-w-64 break-words ${tone}`}>
          {activityActionLabel(event.action, event.metadata)}
        </Badge>
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 flex-wrap">
              {event.points_awarded != null && !rejected && (
                <span className="font-semibold text-fg tabular-nums">+{event.points_awarded} pts</span>
              )}
              {rejected && (
                <Badge tone="neutral" className="text-2xs">rejected</Badge>
              )}
              {rejected && event.rejected_reason && (
                <span className="text-fg-faint text-2xs truncate max-w-36">{event.rejected_reason}</span>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-fg-faint">
                <RelativeTime value={event.created_at} />
              </span>
              {hasMeta && (
                <button
                  onClick={() => setExpanded((v) => !v)}
                  className="text-fg-faint hover:text-fg transition-opacity"
                  aria-label="Toggle metadata"
                >
                  {expanded
                    ? <IconChevronUp className="h-3 w-3" />
                    : <IconChevronDown className="h-3 w-3" />
                  }
                </button>
              )}
            </div>
          </div>
          {expanded && hasMeta && (
            <pre className="mushi-code-block mushi-code-body mt-1 text-2xs font-mono rounded p-1.5 overflow-auto max-h-24 break-all whitespace-pre-wrap">
              {JSON.stringify(event.metadata, null, 2)}
            </pre>
          )}
        </div>
      </div>
    </div>
  )
}

// ─── Contributors tab ────────────────────────────────────────

type ContributorRange = '30d' | 'all'
type ContributorView  = 'ranked' | 'grouped'

interface LeaderboardMeta { range: string; limit: number; offset: number; total: number }
interface LeaderboardPage { data: Contributor[]; meta: LeaderboardMeta }

const PAGE_SIZE = 25

export function ContributorsTab({ canEdit = false }: { canEdit?: boolean }) {
  const { data: tiers } = usePageData<RewardTier[]>('/v1/admin/rewards/tiers')

  const [range,   setRange]   = useState<ContributorRange>('30d')
  const [view,    setView]    = useState<ContributorView>('ranked')
  const [search,  setSearch]  = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [tierFilter, setTierFilter] = useState('') // '' = all
  const [heldOnly, setHeldOnly] = useState(false)
  const [page,    setPage]    = useState(0)
  // The held filter is for the page it was turned on for: a new page, range, search or tier
  // clears it, so it can't hide every row with no chip left to switch it off.
  useEffect(() => { setHeldOnly(false) }, [page, range, debouncedSearch, tierFilter])

  const [selectedId,   setSelectedId]   = useState<string | null>(null)
  const [selectedName, setSelectedName] = useState<string | null>(null)

  // Debounce search by 300ms
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const handleSearchChange = useCallback((v: string) => {
    setSearch(v)
    setPage(0)
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => setDebouncedSearch(v), 300)
  }, [])

  const params = new URLSearchParams({
    range,
    limit: String(PAGE_SIZE),
    offset: String(page * PAGE_SIZE),
  })
  if (debouncedSearch) params.set('search', debouncedSearch)
  if (tierFilter)      params.set('tier', tierFilter)

  const { data: page_data, loading, error, reload } =
    usePageData<LeaderboardPage>(`/v1/admin/rewards/leaderboard?${params.toString()}`, {
      deps: [range, debouncedSearch, tierFilter, page],
    })

  useRealtimeReload(['end_user_points'], reload, { debounceMs: 3_000 })

  const pageRows     = page_data?.data ?? []
  // Payout holds: one count and a filter chip, not an amber pill and row tint on every row (2026-11-19).
  const heldOnPage   = pageRows.filter((c) => (c.end_users?.anti_fraud_flags ?? []).length > 0).length
  const contributors = heldOnly ? pageRows.filter((c) => (c.end_users?.anti_fraud_flags ?? []).length > 0) : pageRows
  const anyStale     = range === '30d' && pageRows.some((c) => points30dCell(c.points_30d, c.end_users?.last_seen_at).kind === 'stale')
  const total        = page_data?.meta?.total ?? 0
  const totalPages   = Math.ceil(total / PAGE_SIZE)

  // Group by tier for the "grouped" view
  const grouped = useMemo(() => {
    if (view !== 'grouped') return null
    const map = new Map<string, { label: string; slug: string; items: Contributor[] }>()
    for (const c of contributors) {
      const key = c.reward_tiers?.slug ?? 'none'
      if (!map.has(key)) {
        map.set(key, { label: c.reward_tiers?.display_name ?? 'No tier', slug: key, items: [] })
      }
      map.get(key)!.items.push(c)
    }
    return [...map.entries()].sort(([a], [b]) => {
      const order = ['champion', 'contributor', 'explorer', 'none']
      return order.indexOf(a) - order.indexOf(b)
    })
  }, [contributors, view])

  const tierOptions = useMemo(() => {
    const opts = [{ id: '', label: 'All tiers' }]
    for (const t of tiers ?? []) opts.push({ id: t.slug, label: t.display_name })
    opts.push({ id: 'none', label: 'No tier' })
    return opts
  }, [tiers])

  const openDrawer = useCallback((c: Contributor) => {
    setSelectedId(c.end_user_id)
    setSelectedName((c.end_users as { display_name?: string | null })?.display_name ?? (c.end_users as { external_user_id?: string })?.external_user_id ?? null)
  }, [])

  // Phone: one card per tester instead of a 7-column table (2026-11-18: names cut to
  // "23ba", "5 months ago" on three lines, Flags off-screen).
  const wide = useMediaQuery('(min-width: 640px)', true)

  const rowParts = useCallback((c: Contributor) => {
    const flags   = c.end_users?.anti_fraud_flags ?? []
    const tierBadge = c.reward_tiers
      ? (TIER_BADGE[c.reward_tiers.slug.toLowerCase()] ?? 'bg-surface-overlay text-fg-secondary')
      : null
    const lastSeen   = c.end_users?.last_seen_at ? new Date(c.end_users.last_seen_at) : null
    const atRisk     = lastSeen ? (Date.now() - lastSeen.getTime()) > 7 * 24 * 60 * 60 * 1000 : false
    const cell       = range === '30d'
      ? points30dCell(c.points_30d, c.end_users?.last_seen_at)
      : { kind: 'value' as const, points: c.total_points }
    const name = testerLabel(c.end_users)
    const tier = tierBadge && c.reward_tiers ? (
      <Badge className={`inline-flex items-center rounded-full px-2 py-0.5 text-2xs font-semibold capitalize whitespace-nowrap ${tierBadge}`}>
        {c.reward_tiers.display_name}
      </Badge>
    ) : <span className="text-fg-faint">—</span>
    const points = cell.kind === 'stale' ? (
      // The stored 30-day total was not recounted for someone away 30+ days: "—", with one
      // legend under the table (2026-11-19: hatched "Not recounted" 16 times).
      <span
        className="font-normal text-fg-faint"
        title={`${cell.points.toLocaleString()} is an old 30-day total: no activity in the last 30 days, so it was not recounted.`}
        data-testid="rewards-points-stale"
      >
        —
      </span>
    ) : cell.points.toLocaleString()
    // A points-velocity check that holds payouts, not the Spam & abuse device check: one
    // small mark, the reasons in its label (warning shape, not a failure).
    const flagText = flags.map(flagLabel).join(', ')
    const flag = flags.length > 0
      ? (
        <span className="inline-flex items-center gap-1 whitespace-nowrap text-2xs text-warn-foreground" title={`Payouts held: ${flagText}`} data-testid="rewards-payout-hold">
          <StatusGlyph tone="warn" label={`Payouts held: ${flagText}`} />
          Held
        </span>
      )
      : null
    const seen = lastSeen ? <span className="whitespace-nowrap"><RelativeTime value={lastSeen.toISOString()} /></span> : '—'
    return { flags, atRisk, name, tier, points, flag, seen }
  }, [range])

  const renderRow = useCallback((c: Contributor, rank: number) => {
    const p = rowParts(c)
    const idLine = c.end_users?.display_name ? c.end_users.external_user_id : null

    if (!wide) {
      return (
        <li key={c.end_user_id}>
          <button
            type="button"
            onClick={() => openDrawer(c)}
            className="w-full text-left py-2.5 flex items-start gap-2"
            data-testid="rewards-contributor-card"
          >
            <span className="w-6 shrink-0 text-fg-faint tabular-nums text-xs">{rank}</span>
            <span className="min-w-0 flex-1 space-y-1">
              <span className="flex items-center justify-between gap-2">
                <span className="min-w-0 break-words font-medium text-fg text-xs">{p.name}</span>
                <span className="shrink-0 tabular-nums font-semibold text-fg text-xs">{p.points}</span>
              </span>
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-fg-muted">
                {p.tier}
                <span>{p.seen}</span>
                {p.flag}
              </span>
            </span>
            <IconChevronRight className="h-3 w-3 mt-1 shrink-0 text-fg-faint" />
          </button>
        </li>
      )
    }

    return (
      <tr
        key={c.end_user_id}
        className="cursor-pointer transition-opacity hover:bg-surface-overlay/50"
        onClick={() => openDrawer(c)}
      >
        <td className="py-2.5 pr-3 text-fg-faint tabular-nums w-8">{rank}</td>
        {/* mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas) */}
        <td className="py-2.5 pr-4 max-w-0 w-[35%]">
          <div className="min-w-0">
            <div className="font-medium text-fg truncate flex items-center gap-1">
              {p.name}
              {p.atRisk && (
                <span title="No activity in 7+ days" className="inline-block w-1.5 h-1.5 rounded-full bg-warn shrink-0" />
              )}
            </div>
            {idLine && <div className="text-fg-faint font-mono truncate text-2xs">{idLine}</div>}
          </div>
        </td>
        <td className="py-2.5 pr-4">{p.tier}</td>
        <td className="py-2.5 pr-4 tabular-nums font-semibold text-fg text-right">{p.points}</td>
        <td className="py-2.5 pr-4 text-fg-muted">{p.seen}</td>
        <td className="py-2.5 pr-2">{p.flag ?? <span className="text-fg-faint">—</span>}</td>
        <td className="py-2.5 text-fg-faint w-6">
          <IconChevronRight className="h-3 w-3" />
        </td>
      </tr>
    )
  }, [rowParts, openDrawer, wide])

  const renderRows = (list: Contributor[], rankOf: (i: number) => number, head: boolean) =>
    wide ? (
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          {head && (
            <thead>
              <tr className="border-b border-edge-subtle text-left text-fg-secondary text-2xs font-semibold">
                <th className="py-2 pr-3 w-8">#</th>
                <th className="py-2 pr-4">Tester</th>
                <th className="py-2 pr-4">Tier</th>
                <th className="py-2 pr-4 text-right">{range === '30d' ? 'Pts (30d)' : 'Pts (all)'}</th>
                <th className="py-2 pr-4">Last seen</th>
                <th className="py-2 pr-2" title="Payouts held by the points-velocity check">Payout</th>
                <th className="py-2 w-6" />
              </tr>
            </thead>
          )}
          <tbody className="divide-y divide-edge-subtle">
            {list.map((c, i) => renderRow(c, rankOf(i)))}
          </tbody>
        </table>
      </div>
    ) : (
      <ul className="divide-y divide-edge-subtle">{list.map((c, i) => renderRow(c, rankOf(i)))}</ul>
    )

  return (
    <>
      {/* ── Filter bar ── */}
      <div className="flex flex-wrap gap-2 items-center mb-3">
        <Input
          value={search}
          onChange={(e) => handleSearchChange(e.target.value)}
          placeholder="Search by name or ID…"
          className="w-52"
        />
        <SegmentedControl
          value={tierFilter}
          options={tierOptions}
          onChange={(v) => { setTierFilter(v); setPage(0) }}
          ariaLabel="Filter by tier"
          size="sm"
        />
        <div className="flex-1" />
        {(heldOnPage > 0 || heldOnly) && (
          <button
            type="button"
            aria-pressed={heldOnly}
            onClick={() => setHeldOnly((v) => !v)}
            // mushi-mushi-allowlist: a filter chip toggle, not card chrome
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-2xs ${heldOnly ? 'border-accent bg-accent-muted text-accent-foreground' : 'border-edge-subtle text-fg-secondary hover:bg-surface-overlay'}`}
            data-testid="rewards-held-filter"
          >
            <StatusGlyph tone="warn" />
            {heldOnPage} held on this page
          </button>
        )}
        <SegmentedControl
          value={range}
          options={[
            { id: '30d', label: '30 days' },
            { id: 'all', label: 'All time' },
          ]}
          onChange={(v) => { setRange(v as ContributorRange); setPage(0) }}
          ariaLabel="Time range"
          size="sm"
        />
        <SegmentedControl
          value={view}
          options={[
            { id: 'ranked', label: 'Ranked' },
            { id: 'grouped', label: 'By tier' },
          ]}
          onChange={(v) => setView(v as ContributorView)}
          ariaLabel="View mode"
          size="sm"
        />
      </div>

      {/* The title follows the selected range (2026-11-19: "839 · all time" over a selected
          "30 days"). The 30-day head count is the status line's; this list ranks every tester
          with points, so its count is said as "with points" only on All time. */}
      <Section
        title={range === '30d' ? 'Testers · last 30 days · all apps' : total > 0 ? `${total.toLocaleString()} testers with points · all time` : 'Testers'}
        icon={<IconUser />}
      >
        {range === '30d' && total > 0 && (
          <p className="mb-2 text-2xs text-fg-muted" data-testid="rewards-contributors-scope">Ranked by points earned in the last 30 days.</p>
        )}
        {loading && <TableSkeleton rows={PAGE_SIZE} />}
        {error && <ErrorAlert message={error} />}

        {!loading && !error && contributors.length === 0 && (
          <EmptyState
            title={debouncedSearch || tierFilter ? 'No matches' : 'No contributors yet'}
            description={debouncedSearch || tierFilter
              ? 'Try adjusting your search or filter.'
              : 'Enable rewards on a project and identify users via the SDK.'}
          />
        )}

        {!loading && !error && contributors.length > 0 && (
          <>
            {/* ── Ranked flat view ── */}
            {/* Real ranks while filtered: the row's place on the page, not 1..n of the filter. */}
            {view === 'ranked' && renderRows(contributors, (i) => page * PAGE_SIZE + pageRows.indexOf(contributors[i]!) + 1, true)}

            {/* ── Grouped by tier view ── */}
            {view === 'grouped' && grouped && (
              <div className="space-y-4">
                {grouped.map(([slug, group]) => {
                  const badgeCls = TIER_BADGE[slug.toLowerCase()] ?? 'bg-surface-overlay text-fg-secondary'
                  const groupPts = group.items.reduce((s, c) => s + (range === '30d' ? c.points_30d : c.total_points), 0)
                  return (
                    <div key={slug}>
                      <div className="flex items-center gap-2 mb-2 pb-1.5 border-b border-edge-subtle">
                        <Badge className={`inline-flex items-center rounded-full px-2 py-0.5 text-2xs font-semibold capitalize ${badgeCls}`}>
                          {group.label}
                        </Badge>
                        <span className="text-xs text-fg-muted">{group.items.length} users</span>
                        <span className="text-xs tabular-nums text-fg-muted">
                          · {groupPts.toLocaleString()} pts total
                        </span>
                      </div>
                      {renderRows(group.items, (i) => i + 1, false)}
                    </div>
                  )
                })}
              </div>
            )}

            {/* ── Pagination ── */}
            {totalPages > 1 && (
              <div className="flex items-center justify-between gap-2 pt-3 border-t border-edge-subtle text-xs">
                {/* Short enough not to wrap at 390 (2026-11-19: "1–25 / of / 839"). */}
                <span className="whitespace-nowrap tabular-nums text-fg-muted">
                  {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)}/{total.toLocaleString()}
                </span>
                <div className="flex flex-wrap justify-end gap-1.5">
                  <Btn kind="open" glyph="none" variant="ghost" size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)} aria-label="Previous page">
                    ←
                  </Btn>
                  {paginationWindow(page, totalPages).map((p) => {
                    return (
                      <button
                        key={p}
                        onClick={() => setPage(p)}
                        className={`px-2 py-0.5 rounded text-2xs font-medium transition-opacity ${p === page ? 'bg-brand text-brand-fg' : 'text-fg-muted hover:text-fg hover:bg-surface-overlay'}`}
                      >
                        {p + 1}
                      </button>
                    )
                  })}
                  <Btn kind="open" glyph="none" variant="ghost" size="sm" disabled={page >= totalPages - 1} onClick={() => setPage((p) => p + 1)} aria-label="Next page">
                    →
                  </Btn>
                </div>
              </div>
            )}
          </>
        )}
      </Section>

      {anyStale && (
        <p className="text-2xs text-fg-faint mt-1" data-testid="rewards-stale-legend">
          — = no activity in the last 30 days, so the 30-day total was not recounted.
        </p>
      )}
      {/* ── At-risk legend ── */}
      {contributors.some((c) => {
        const ls = c.end_users?.last_seen_at ? new Date(c.end_users.last_seen_at) : null
        return ls && (Date.now() - ls.getTime()) > 7 * 24 * 60 * 60 * 1000
      }) && (
        <p className="text-2xs text-fg-faint mt-1">
          <span className="inline-block w-1.5 h-1.5 rounded-full bg-warn mr-1" />
          Orange dot = no activity in 7+ days — consider a re-engagement campaign.
        </p>
      )}

      {selectedId && (
        <ContributorDrawer
          endUserId={selectedId}
          displayName={selectedName}
          onClose={() => { setSelectedId(null); setSelectedName(null) }}
          onDataChange={reload}
          canEdit={canEdit}
        />
      )}
    </>
  )
}

// ─── Identity providers section ──────────────────────────────

const PROVIDER_DEFAULTS: Record<string, { jwks_url: string; issuer: string; label: string }> = {
  apple:    { label: 'Apple Sign In',  jwks_url: 'https://appleid.apple.com/auth/keys', issuer: 'https://appleid.apple.com' },
  google:   { label: 'Google Sign In', jwks_url: 'https://www.googleapis.com/oauth2/v3/certs', issuer: 'https://accounts.google.com' },
  supabase: { label: 'Supabase Auth',  jwks_url: '', issuer: '' },
  custom:   { label: 'Custom OIDC',    jwks_url: '', issuer: '' },
}

/** @internal Exported for tests only. */
export function IdentityProvidersSection({ canEdit }: { canEdit: boolean }) {
  const toast = useToast()
  const { data: providers, loading, error, reload: reloadProviders } = usePageData<IdentityProvider[]>('/v1/admin/rewards/identity-providers')
  // GET /v1/admin/projects answers { projects, admin_host, … }, not an array:
  // mapping the object threw and the error boundary replaced the whole tab.
  const { data: projectsPayload } = usePageData<{ projects?: ProjectOption[] }>('/v1/admin/projects?view=switcher')
  const projects = projectsPayload?.projects ?? []

  const [showForm, setShowForm] = useState(false)
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState({
    project_id: '',
    provider: 'supabase' as IdentityProvider['provider'],
    jwks_url: PROVIDER_DEFAULTS.supabase.jwks_url,
    audience: '',
    issuer: PROVIDER_DEFAULTS.supabase.issuer,
  })

  const setProvider = useCallback((p: IdentityProvider['provider']) => {
    const defaults = PROVIDER_DEFAULTS[p]
    setForm((prev) => ({ ...prev, provider: p, jwks_url: defaults.jwks_url, issuer: defaults.issuer }))
  }, [])

  const saveProvider = useCallback(async () => {
    if (!form.project_id || !form.jwks_url) { toast.error('Project and JWKS URL are required'); return }
    setSaving(true)
    const res = await apiFetch('/v1/admin/rewards/identity-providers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project_id: form.project_id, provider: form.provider, jwks_url: form.jwks_url, audience: form.audience || null, issuer: form.issuer || null }),
    })
    setSaving(false)
    if (res.ok) { toast.success('Identity provider saved'); setShowForm(false); reloadProviders() }
    else toast.error(plainApiError(res.error, 'Could not save the identity provider. Check the JWKS URL and try again.'))
  }, [form, reloadProviders, toast])

  const toggleProvider = useCallback(async (id: string, enabled: boolean) => {
    const res = await apiFetch(`/v1/admin/rewards/identity-providers/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    })
    if (res.ok) reloadProviders()
    else toast.error(plainApiError(res.error, 'Could not update the provider. Try again.'))
  }, [reloadProviders, toast])

  const deleteProvider = useCallback(async (id: string) => {
    const res = await apiFetch(`/v1/admin/rewards/identity-providers/${id}`, { method: 'DELETE' })
    if (res.ok) { toast.success('Provider removed'); reloadProviders() }
    else toast.error(plainApiError(res.error, 'Could not remove the provider. Try again.'))
  }, [reloadProviders, toast])
  const confirmProvider = useConfirmAction()

  if (loading) return <TableSkeleton rows={2} />
  if (error) return <ErrorAlert message={error} />

  return (
    <Section
      title="Identity verification"
      icon={<IconShield />}
      action={
        canEdit ? (
          <Btn kind="save" glyph="plus" variant="ghost" size="sm" onClick={() => setShowForm(!showForm)}>
            Add provider
          </Btn>
        ) : undefined
      }
    >
      <p className="text-2xs text-fg-muted mb-3">
        Configure JWKS endpoints for Apple, Google, or Supabase sign-in. A verified JWT is{' '}
        <strong>required</strong> before any monetary payout is processed (KYC/AML gate).
      </p>

      {showForm && (
        <Card className="p-3 mb-3 space-y-2.5">
          <SelectField
            label="Project"
            value={form.project_id}
            onChange={(ev) => setForm((p) => ({ ...p, project_id: ev.target.value }))}
          >
            <option value="">— select project —</option>
            {projects.map((proj) => (
              <option key={proj.id} value={proj.id}>{proj.name}</option>
            ))}
          </SelectField>
          <SelectField
            label="Provider"
            value={form.provider}
            onChange={(ev) => setProvider(ev.target.value as IdentityProvider['provider'])}
          >
            {Object.entries(PROVIDER_DEFAULTS).map(([key, meta]) => (
              <option key={key} value={key}>{meta.label}</option>
            ))}
          </SelectField>
          <Input
            label="JWKS URL (HTTPS)"
            placeholder="https://…/.well-known/jwks.json"
            value={form.jwks_url}
            onChange={(ev) => setForm((p) => ({ ...p, jwks_url: ev.target.value }))}
          />
          <Input
            label="Audience (optional)"
            placeholder="e.g. com.yourapp.bundle"
            value={form.audience}
            onChange={(ev) => setForm((p) => ({ ...p, audience: ev.target.value }))}
          />
          <Input
            label="Issuer (optional)"
            placeholder="e.g. https://accounts.google.com"
            value={form.issuer}
            onChange={(ev) => setForm((p) => ({ ...p, issuer: ev.target.value }))}
          />
          <p className="text-2xs text-fg-faint">JWKS payloads are cached for 6 hours to avoid rate-limit issues.</p>
          <div className="flex gap-2 justify-end pt-1">
            <Btn kind="quiet" variant="cancel" size="sm" onClick={() => setShowForm(false)}>Cancel</Btn>
            <Btn kind="save" variant="primary" size="sm" loading={saving} onClick={saveProvider}>Save</Btn>
          </div>
        </Card>
      )}

      {(providers ?? []).length === 0 && !showForm && (
        <EmptyState
          title="No identity providers configured"
          description="Add an Apple, Google, or Supabase JWKS endpoint to unlock monetary payouts."
        />
      )}

      {(providers ?? []).map((p) => (
        <div key={p.id} className="flex items-center justify-between py-2.5 border-b border-edge-subtle last:border-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-fg capitalize">{p.provider}</span>
              <Badge tone={p.enabled ? 'ok' : 'neutral'}>
                {p.enabled ? 'Active' : 'Disabled'}
              </Badge>
            </div>
            <div className="text-2xs text-fg-faint mt-0.5 truncate max-w-xs font-mono">{p.jwks_url}</div>
            {p.audience && <div className="text-2xs text-fg-faint">aud: {p.audience}</div>}
          </div>
          {canEdit && (
            <div className="flex items-center gap-1.5 shrink-0">
              <Btn kind={p.enabled ? 'destructive' : 'save'} variant="ghost" size="sm" onClick={() => toggleProvider(p.id, !p.enabled)}>
                {p.enabled ? 'Disable' : 'Enable'}
              </Btn>
              <Tooltip content="Remove provider">
                <Btn kind="destructive" glyph="none"
                  variant="ghost"
                  size="sm"
                  className="px-2"
                  aria-label={`Remove ${p.provider} provider`}
                  onClick={() => confirmProvider.ask({
                    title: `Remove the ${p.provider} identity provider?`,
                    body: 'Monetary payouts need a verified sign-in. Without a provider, payouts for this project stop until you add one again.',
                    confirmLabel: 'Remove provider',
                    run: () => deleteProvider(p.id),
                  })}
                >
                  <IconTrash />
                </Btn>
              </Tooltip>
            </div>
          )}
        </div>
      ))}
      {confirmProvider.dialog}
    </Section>
  )
}

// ─── Disputes section ────────────────────────────────────────

interface DisputeRow {
  id: string
  end_user_id: string
  payout_id: string | null
  reason: string
  status: string
  resolution_notes: string | null
  opened_at: string
  resolved_at: string | null
  end_users: { external_user_id: string; display_name: string | null } | null
}

const DISPUTE_BADGE: Record<string, string> = {
  open:         CHIP_TONE.warn,
  under_review: CHIP_TONE.info,
  approved:     CHIP_TONE.ok,
  denied:       CHIP_TONE.danger,
  withdrawn:    'bg-surface-overlay text-fg-muted',
}

function DisputesSection({ canEdit = false }: { canEdit?: boolean } = {}) {
  const toast = useToast()
  const confirmDeny = useConfirmAction()
  const { data: disputes, loading, error, reload } = usePageData<DisputeRow[]>('/v1/admin/rewards/disputes')
  const [resolving, setResolving] = useState<string | null>(null)

  const resolve = useCallback(async (id: string, decision: 'approved' | 'denied') => {
    setResolving(id)
    const res = await apiFetch(`/v1/admin/rewards/disputes/${id}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision }),
    })
    setResolving(null)
    if (res.ok) { toast.success(`Dispute ${decision}`); reload() }
    else toast.error(plainApiError(res.error, 'Could not resolve the dispute. Try again.'))
  }, [reload, toast])

  if (loading) return <TableSkeleton rows={2} />
  if (error) {
    return (
      <Section title="Disputes" icon={<IconShield />}>
        <ErrorAlert message={error} onRetry={reload} />
      </Section>
    )
  }

  if ((disputes ?? []).length === 0) return null

  return (
    <Section title="Disputes" icon={<IconShield />}>
      <p className="text-2xs text-fg-muted mb-3">
        Review flagged rewards. Denied disputes cancel associated pending payouts and remain on the ledger.
      </p>
      <div className="divide-y divide-edge-subtle text-xs">
        {(disputes ?? []).map((d) => (
          <div key={d.id} className="py-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-medium text-fg">
                    {d.end_users?.display_name ?? d.end_users?.external_user_id ?? d.end_user_id.slice(0, 8)}
                  </span>
                  <Badge tone={chipToneKeyOf(DISPUTE_BADGE[d.status])}>
                    {d.status}
                  </Badge>
                </div>
                <p className="text-2xs text-fg-muted mt-0.5 break-words">{d.reason}</p>
                {d.resolution_notes && (
                  <p className="text-2xs text-fg-secondary mt-0.5">Resolution: {d.resolution_notes}</p>
                )}
                <p className="text-2xs text-fg-faint mt-0.5">
                  Opened <RelativeTime value={d.opened_at} />
                  {d.resolved_at && <> · Resolved <RelativeTime value={d.resolved_at} /></>}
                </p>
              </div>
              {canEdit && (d.status === 'open' || d.status === 'under_review') && (
                <div className="flex gap-1.5 shrink-0">
                  {/* Icon is suppressed while loading — Btn renders its spinner
                      in the leading slot and would otherwise show both. */}
                  <Tooltip content="Approve dispute">
                    <Btn kind="send" glyph="none"
                      variant="ghost"
                      size="sm"
                      className="px-2"
                      aria-label="Approve dispute"
                      loading={resolving === d.id}
                      onClick={() => resolve(d.id, 'approved')}
                    >
                      {resolving === d.id ? null : <IconCheck />}
                    </Btn>
                  </Tooltip>
                  <Tooltip content="Deny dispute">
                    <Btn kind="destructive" glyph="none"
                      variant="ghost"
                      size="sm"
                      className="px-2"
                      aria-label="Deny dispute"
                      loading={resolving === d.id}
                      // Deny cancels the linked pending payout: confirm first.
                      onClick={() => confirmDeny.ask({
                        title: 'Deny this dispute?',
                        body: 'Any pending payout linked to it is cancelled. The entry stays on the ledger.',
                        confirmLabel: 'Deny dispute',
                        run: () => resolve(d.id, 'denied'),
                      })}
                    >
                      {resolving === d.id ? null : <IconClose />}
                    </Btn>
                  </Tooltip>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
      {confirmDeny.dialog}
    </Section>
  )
}

// ─── Payout ledger ───────────────────────────────────────────

interface PayoutRow {
  id: string
  amount_usd: number
  currency: string
  status: string
  tier_slug: string | null
  requested_at: string
  paid_at: string | null
  end_user_id: string
}

const PAYOUT_BADGE: Record<string, string> = {
  paid:       CHIP_TONE.ok,
  pending:    CHIP_TONE.warn,
  processing: CHIP_TONE.info,
  failed:     CHIP_TONE.danger,
  withheld:   'bg-surface-overlay text-fg-muted',
  cancelled:  'bg-surface-overlay text-fg-muted',
}

function PayoutLiabilitySection() {
  const { has } = useEntitlements()
  const { data: payouts, loading, error, reload } = usePageData<PayoutRow[]>('/v1/admin/rewards/payouts')
  if (!has('rewards_monetary')) return null
  if (loading) return <TableSkeleton rows={3} />
  if (error) {
    return (
      <Section title="Payout ledger" icon={<IconBilling />}>
        <ErrorAlert message={error} onRetry={reload} />
      </Section>
    )
  }

  return (
    <Section title="Payout ledger" icon={<IconBilling />}>
      <p className="text-2xs text-fg-muted mb-3">
        Monetary payouts via Stripe Connect Express. Aggregator runs on the 1st of each month.
        KYC must be complete and anti-fraud flags must be clear before funds transfer.
      </p>
      {(payouts ?? []).length === 0 ? (
        <EmptyState
          title="No payouts yet"
          description="Payouts are enqueued when a user reaches a tier with monetary_reward_usd configured."
        />
      ) : (
        <div className="divide-y divide-edge-subtle text-xs">
          {(payouts ?? []).map((p) => (
            <div key={p.id} className="flex items-center justify-between py-2.5">
              <div>
                <span className="font-medium font-mono text-fg">${Number(p.amount_usd).toFixed(2)} {p.currency.toUpperCase()}</span>
                {p.tier_slug && <span className="text-fg-muted ml-2 capitalize">{p.tier_slug}</span>}
                <div className="text-2xs text-fg-faint mt-0.5">
                  <RelativeTime value={p.requested_at} />
                  {p.paid_at && <> → paid <RelativeTime value={p.paid_at} /></>}
                </div>
              </div>
              <Badge tone={chipToneKeyOf(PAYOUT_BADGE[p.status])}>
                {p.status}
              </Badge>
            </div>
          ))}
        </div>
      )}
    </Section>
  )
}

// ─── Settings tab ────────────────────────────────────────────

export function SettingsTab({ canEdit }: { canEdit: boolean }) {
  const toast = useToast()
  const { data: webhooks, loading, error, reload } = usePageData<WebhookRow[]>('/v1/admin/rewards/webhooks')
  const [showNewWebhook, setShowNewWebhook] = useState(false)
  const [webhookUrl, setWebhookUrl] = useState('')
  const [webhookSecret, setWebhookSecret] = useState('')
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  // One-time signing secret from the create response (meta.secret). State
  // only: never logged or stored, gone on dismiss or unmount.
  const [revealedSecret, setRevealedSecret] = useState<RevealedWebhookSecret | null>(null)
  const confirmWebhook = useConfirmAction()

  const createWebhook = useCallback(async () => {
    const urlErr = httpsUrl({ optional: false })(webhookUrl.trim())
    if (urlErr) { toast.error(urlErr.message); return }
    if (webhookSecret.trim()) {
      const secretErr = token({ minLength: 16, optional: false })(webhookSecret.trim())
      if (secretErr) { toast.error(secretErr.message); return }
    }
    setSaving(true)
    const res = await apiFetch('/v1/admin/rewards/webhooks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: webhookUrl.trim(),
        ...(webhookSecret.trim() ? { secret: webhookSecret.trim() } : {}),
        events: ['reward.tier_changed'],
      }),
    })
    setSaving(false)
    if (res.ok) {
      // A blank secret is minted server-side and returned only here.
      const minted = webhookSecret.trim() ? null : revealedSecretFromMeta(webhookUrl.trim(), res.meta)
      setRevealedSecret(minted)
      toast.success(minted ? 'Webhook created — copy its signing secret below' : 'Webhook created')
      setShowNewWebhook(false); setWebhookUrl(''); setWebhookSecret(''); reload()
    }
    else toast.error(plainApiError(res.error, 'Could not create the webhook. Try again.'))
  }, [webhookUrl, webhookSecret, reload, toast])

  const deleteWebhook = useCallback(async (id: string) => {
    const res = await apiFetch(`/v1/admin/rewards/webhooks/${id}`, { method: 'DELETE' })
    if (res.ok) { toast.success('Webhook deleted'); reload() }
    else toast.error(plainApiError(res.error, 'Could not delete the webhook. Try again.'))
  }, [reload, toast])

  const testWebhooks = useCallback(async () => {
    setTesting(true)
    const res = await apiFetch<WebhookTestSummary>('/v1/admin/rewards/webhooks/test', { method: 'POST' })
    setTesting(false)
    // Refresh the per-row "Last: …" status, then report each endpoint's answer.
    reload()
    if (!res.ok) { toast.error(plainApiError(res.error, 'Could not send the test event. Try again.')); return }
    const outcome = describeWebhookTest(res.data)
    if (outcome.ok) toast.success(outcome.title)
    else toast.error(outcome.title, outcome.detail)
  }, [reload, toast])

  if (loading) return <TableSkeleton rows={3} />
  if (error) return <ErrorAlert message={error} />

  return (
    <div className="space-y-4">
      <Section
        title="Host webhooks"
        icon={<IconIntegrations />}
        action={
          canEdit ? (
            <Btn kind="save" glyph="plus" variant="ghost" size="sm" onClick={() => setShowNewWebhook(!showNewWebhook)}>
              Add webhook
            </Btn>
          ) : undefined
        }
      >
        <p className="text-2xs text-fg-muted mb-3">
          Receive a signed POST when a user's tier changes. Use this to apply credits, badges, or Pro access in your app.
        </p>

        {revealedSecret && (
          <WebhookSecretReveal revealed={revealedSecret} onDismiss={() => setRevealedSecret(null)} />
        )}

        {showNewWebhook && (
          <Card className="p-3 mb-3 space-y-2.5">
            <Input
              label="Endpoint URL (HTTPS)"
              placeholder="https://yourapp.com/api/mushi/reward-webhook"
              value={webhookUrl}
              onChange={(ev) => setWebhookUrl(ev.target.value)}
              validate={httpsUrl({ optional: false })}
            />
            <SecretInput
              label="Signing secret (≥ 16 chars, optional)"
              placeholder="Leave blank to auto-generate — shown once after save"
              value={webhookSecret}
              onChange={(ev) => setWebhookSecret(ev.target.value)}
              validate={token({ minLength: 16, optional: true })}
            />
            <p className="text-2xs text-fg-faint">
              Leave blank to auto-generate a secret. It is shown once after saving — copy it immediately.
              Wire it as <code className="font-mono text-fg-secondary">MUSHI_REWARD_WEBHOOK_SECRET</code> in your server environment to verify the HMAC signature.
            </p>
            <div className="flex gap-2 justify-end pt-1">
              <Btn kind="quiet" variant="cancel" size="sm" onClick={() => setShowNewWebhook(false)}>Cancel</Btn>
              <Btn kind="save" variant="primary" size="sm" loading={saving} onClick={createWebhook}>Save</Btn>
            </div>
          </Card>
        )}

        {(webhooks ?? []).length === 0 && !showNewWebhook && (
          <EmptyState title="No webhooks yet" description="Add one to receive tier-change events in your app." />
        )}

        {(webhooks ?? []).map((w) => (
          <div key={w.id} className="flex items-center justify-between py-2.5 border-b border-edge-subtle last:border-0">
            <div className="min-w-0">
              <div className="text-xs font-medium text-fg truncate max-w-sm font-mono">{w.url}</div>
              <div className="text-2xs text-fg-faint mt-0.5">
                Events: {w.events.join(', ')} ·{' '}
                {w.last_status != null ? (
                  <span className={w.last_status >= 200 && w.last_status < 300 ? 'text-ok' : 'text-danger'}>
                    Last: {w.last_status}
                  </span>
                ) : 'Never delivered'}
              </div>
            </div>
            {canEdit && (
              <Tooltip content="Remove webhook">
                <Btn kind="destructive" glyph="none"
                  variant="ghost"
                  size="sm"
                  className="px-2"
                  aria-label={`Remove webhook ${w.url}`}
                  onClick={() => confirmWebhook.ask({
                    title: 'Remove this webhook?',
                    body: `${w.url} stops receiving tier-change events, and its signing secret is gone for good.`,
                    confirmLabel: 'Remove webhook',
                    run: () => deleteWebhook(w.id),
                  })}
                >
                  <IconTrash />
                </Btn>
              </Tooltip>
            )}
          </div>
        ))}

        {canEdit && (webhooks ?? []).length > 0 && (
          <div className="flex justify-end pt-2">
            <Btn kind="send" variant="ghost" size="sm" loading={testing} onClick={testWebhooks}>
              Send test event
            </Btn>
          </div>
        )}
      </Section>

      {confirmWebhook.dialog}
      <IdentityProvidersSection canEdit={canEdit} />
      <PayoutLiabilitySection />
      <DisputesSection canEdit={canEdit} />
    </div>
  )
}

// ─── Quests tab ──────────────────────────────────────────────

interface QuestStep { action: string; label: string; metadata_match?: Record<string, unknown> | null }
interface QuestRow {
  id: string; name: string; description: string | null; steps: QuestStep[]
  completion_points: number; expires_after_days: number | null; enabled: boolean
  repeatable: boolean; project_id: string | null; created_at: string
}

/** `paused`: the app's rewards are off, so an enabled quest awards nothing right now. */
export function QuestsTab({ canEdit, paused = false, projectId = null }: { canEdit: boolean; paused?: boolean; projectId?: string | null }) {
  const toast = useToast()
  const { data: allQuests, loading, error, reload } = usePageData<QuestRow[]>('/v1/admin/rewards/quests')
  // The open app's quests and team-wide ones; other apps' quests are counted, not listed
  // (2026-11-19: glot.it's "Welcome to glot.it" under "one app at a time: kensaur.us").
  const { mine: quests, otherApps } = questsForApp(allQuests ?? [], projectId)
  const [showForm, setShowForm] = useState(false)
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState({
    name: '', description: '', completion_points: 50,
    expires_after_days: '' as string | number, repeatable: false,
    steps: [{ action: '', label: '' }] as QuestStep[],
  })

  const addStep = useCallback(() => setForm((f) => ({ ...f, steps: [...f.steps, { action: '', label: '' }] })), [])
  const removeStep = useCallback((i: number) => setForm((f) => ({ ...f, steps: f.steps.filter((_, idx) => idx !== i) })), [])
  const patchStep = useCallback((i: number, field: keyof QuestStep, value: string) =>
    setForm((f) => { const steps = [...f.steps]; steps[i] = { ...steps[i], [field]: value }; return { ...f, steps } }), [])

  const saveQuest = useCallback(async () => {
    if (!form.name || form.steps.some((s) => !s.action || !s.label)) { toast.error('Name and all step actions/labels are required'); return }
    const pointsErr = numberInRange({ min: 0, max: 100_000, optional: false })(String(form.completion_points))
    if (pointsErr) { toast.error(pointsErr.message); return }
    const expiresRaw = form.expires_after_days === '' ? null : Number(form.expires_after_days)
    if (expiresRaw != null) {
      const expErr = numberInRange({ min: 1, max: 3650, optional: false })(String(expiresRaw))
      if (expErr) { toast.error(expErr.message); return }
    }
    setSaving(true)
    const res = await apiFetch('/v1/admin/rewards/quests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: form.name,
        description: form.description || null,
        completion_points: form.completion_points,
        expires_after_days: expiresRaw,
        repeatable: form.repeatable,
        steps: form.steps.map((s) => ({ action: s.action, label: s.label })),
      }),
    })
    setSaving(false)
    if (res.ok) {
      toast.success('Quest saved'); setShowForm(false)
      setForm({ name: '', description: '', completion_points: 50, expires_after_days: '', repeatable: false, steps: [{ action: '', label: '' }] })
      reload()
    } else toast.error(plainApiError(res.error, 'Could not save the quest. Try again.'))
  }, [form, reload, toast])

  const deleteQuest = useCallback(async (id: string) => {
    const res = await apiFetch(`/v1/admin/rewards/quests/${id}`, { method: 'DELETE' })
    if (res.ok) { toast.success('Quest deleted'); reload() }
    else toast.error(plainApiError(res.error, 'Could not delete the quest. Try again.'))
  }, [reload, toast])
  const confirmQuest = useConfirmAction()

  const toggleQuest = useCallback(async (quest: QuestRow) => {
    const res = await apiFetch('/v1/admin/rewards/quests', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...quest, enabled: !quest.enabled }),
    })
    if (res.ok) reload()
    else toast.error('Failed to update quest')
  }, [reload, toast])

  if (loading) return <TableSkeleton rows={3} />
  if (error) return <ErrorAlert message={error} />

  return (
    <Section
      title="Quests"
      icon={<IconRewards />}
      action={
        canEdit ? (
          <Btn kind="save" glyph="plus" variant="ghost" size="sm" onClick={() => setShowForm(!showForm)}>New quest</Btn>
        ) : undefined
      }
    >
      <p className="text-2xs text-fg-muted mb-3">
        Multi-step goals users complete to earn bonus points. Each step matches an SDK activity action.
        When all steps complete in order the quest awards bonus points and fires a webhook.
      </p>

      {showForm && (
        <div className="mb-3 space-y-2.5 border-b border-edge-subtle pb-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Input
              label="Quest name"
              placeholder="Tour the app"
              value={form.name}
              onChange={(ev) => setForm((f) => ({ ...f, name: ev.target.value }))}
            />
            <Input
              label="Bonus points on completion"
              type="number"
              value={String(form.completion_points)}
              onChange={(ev) => setForm((f) => ({ ...f, completion_points: parseInt(ev.target.value, 10) || 0 }))}
            />
          </div>
          <Input
            label="Description (optional)"
            value={form.description}
            onChange={(ev) => setForm((f) => ({ ...f, description: ev.target.value }))}
          />
          <Input
            label="Expires after (days, optional)"
            type="number"
            placeholder="e.g. 7"
            value={String(form.expires_after_days)}
            onChange={(ev) => setForm((f) => ({ ...f, expires_after_days: ev.target.value }))}
          />
          <div>
            <div className="text-2xs font-medium text-fg-secondary mb-1.5">Steps (in order)</div>
            {form.steps.map((step, i) => (
              <div key={i} className="flex gap-2 items-end mb-1.5">
                <div className="flex-1">
                  <Input label={`Step ${i + 1} action`} placeholder="screen_view" value={step.action} onChange={(ev) => patchStep(i, 'action', ev.target.value)} />
                </div>
                <div className="flex-1">
                  <Input label="Label" placeholder="Visit /pricing" value={step.label} onChange={(ev) => patchStep(i, 'label', ev.target.value)} />
                </div>
                {form.steps.length > 1 && <Btn kind="destructive" glyph="none" variant="ghost" size="sm" onClick={() => removeStep(i)}>×</Btn>}
              </div>
            ))}
            <Btn kind="save" glyph="edit" variant="ghost" size="sm" onClick={addStep}>+ Add step</Btn>
          </div>
          <div className="flex gap-2 justify-end pt-1">
            <Btn kind="quiet" variant="cancel" size="sm" onClick={() => setShowForm(false)}>Cancel</Btn>
            <Btn kind="save" variant="primary" size="sm" loading={saving} onClick={saveQuest}>Save quest</Btn>
          </div>
        </div>
      )}

      {otherApps > 0 && (
        <p className="text-2xs text-fg-muted mb-3" data-testid="rewards-quests-other-apps">
          {otherApps} more {otherApps === 1 ? 'quest belongs' : 'quests belong'} to your other apps. Switch app to see {otherApps === 1 ? 'it' : 'them'}.
        </p>
      )}

      {quests.length === 0 && !showForm ? (
        <EmptyState
          title="No quests yet"
          description="Create multi-step goals to guide users through key app flows and reward exploration."
        />
      ) : (
        // Flat rows in the section card, not a card per quest.
        <div className="divide-y divide-edge-subtle" data-testid="rewards-quest-rows">
          {quests.map((q) => {
            const state = questRowState(q.enabled, paused)
            return (
            <div key={q.id} className="py-3 first:pt-0 last:pb-0">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-medium text-xs text-fg">{q.name}</span>
                    <Badge
                      className={state.tone === 'on' ? `text-2xs ${CHIP_TONE.ok}` : `text-2xs ${CHIP_TONE.neutral}`}
                      title={state.tone === 'paused' ? 'Rewards are off for this app, so this quest awards nothing until you turn them on.' : undefined}
                    >
                      {state.label}
                    </Badge>
                    <Badge tone="neutral" className="text-2xs">+{q.completion_points} pts</Badge>
                    {q.repeatable && <Badge tone="info" className="text-2xs">Repeatable</Badge>}
                  </div>
                  {q.description && <p className="text-2xs text-fg-muted mt-0.5">{q.description}</p>}
                  <div className="flex gap-1.5 flex-wrap mt-1.5">
                    {q.steps.map((s, i) => (
                      <Badge tone="neutral" key={i}>
                        {i + 1}. {s.label}
                      </Badge>
                    ))}
                  </div>
                  {q.expires_after_days && (
                    <p className="text-2xs text-fg-faint mt-0.5">Expires {q.expires_after_days}d after start</p>
                  )}
                </div>
                {canEdit && (
                  <div className="flex gap-1.5 shrink-0">
                    <Btn kind={q.enabled ? 'destructive' : 'save'} variant="ghost" size="sm" onClick={() => toggleQuest(q)}>{q.enabled ? 'Disable' : 'Enable'}</Btn>
                    <Tooltip content="Delete quest">
                      <Btn kind="destructive" glyph="none"
                        variant="ghost"
                        size="sm"
                        className="px-2"
                        aria-label={`Delete quest ${q.name}`}
                        onClick={() => confirmQuest.ask({
                          title: `Delete the quest "${q.name}"?`,
                          body: 'Contributors lose their progress on it. Disable it instead if you may bring it back.',
                          confirmLabel: 'Delete quest',
                          run: () => deleteQuest(q.id),
                        })}
                      >
                        <IconTrash />
                      </Btn>
                    </Tooltip>
                  </div>
                )}
              </div>
            </div>
            )
          })}
        </div>
      )}
    </Section>
  )
}

// ─── Retention analytics tab ─────────────────────────────────

export function RetentionAnalyticsTab() {
  const { data, loading, error } = usePageData<RetentionData>('/v1/admin/rewards/retention-impact')

  if (loading) return <TableSkeleton rows={3} />
  if (error) return <EmptyState title="Could not load retention data" description={String(error)} />

  // One rule for the number, its colour and the callout: a 0 base or a tiny cohort is
  // "Not enough data", never a percentage (2026-11-18: "+45708510%" over "Others median 0d").
  const lift = retentionLift(data)
  const top = data?.top_tier
  const rest = data?.all_others

  return (
    <Section title="Retention impact" icon={<IconDashboard />}>
      <p className="text-2xs text-fg-muted mb-4">
        Median days between first and last visit: testers who reached the top tier vs everyone else.
      </p>

      {!top || !rest ? (
        <EmptyState title="Not enough data" description={lift.kind === 'insufficient' ? lift.reason : 'Retention appears once testers earn points.'} />
      ) : (
        <div className="space-y-4" data-testid="rewards-retention">
          {/* One flat row in the card, not three bordered tiles inside it; a median that the
              lift can't use reads "—", not "0d" beside "Not enough data" (2026-11-19). */}
          <dl className="flex flex-wrap gap-x-8 gap-y-2" data-testid="rewards-retention-stats">
            {[
              {
                label: `${top.display_name} median`,
                value: top.count > 0 && top.median_retention_days >= 1 ? `${top.median_retention_days}d` : '—',
                hint: `Median active span for ${top.count} top-tier tester${top.count !== 1 ? 's' : ''}.`,
                tone: 'text-fg',
              },
              {
                label: 'Others median',
                value: rest.count > 0 && rest.median_retention_days >= 1 ? `${rest.median_retention_days}d` : '—',
                hint: `Median active span for the other ${rest.count} testers.`,
                tone: 'text-fg',
              },
              {
                label: 'Retention lift',
                value: lift.kind === 'lift' ? `${lift.pct > 0 ? '+' : ''}${lift.pct.toLocaleString()}%` : 'Not enough data',
                hint: lift.kind === 'insufficient' ? lift.reason : 'Top-tier median relative to the others median.',
                tone: lift.kind === 'lift' ? (lift.tone === 'ok' ? 'text-ok-foreground' : lift.tone === 'danger' ? 'text-danger-foreground' : 'text-warn-foreground') : 'text-fg-muted',
              },
            ].map((m) => (
              <div key={m.label} className="min-w-0" title={m.hint}>
                <dt className="text-2xs text-fg-muted">{m.label}</dt>
                <dd className={`text-lg font-semibold tabular-nums ${m.tone}`}>{m.value}</dd>
              </div>
            ))}
          </dl>

          {lift.kind === 'lift' && lift.strong && (
            <p className="text-xs text-fg-secondary">
              Top-tier testers stay <strong className="text-fg">{lift.pct.toLocaleString()}% longer</strong> than the others.
            </p>
          )}
          {lift.kind === 'lift' && lift.negative && (
            <div className="rounded-xl p-3 text-xs bg-warn-muted/50 text-warn-foreground border border-warn/25">
              Top contributors are retaining <strong>less</strong> than average. Consider adding
              recurring incentives or time-gated perks to retain power users after they hit the top tier.
            </div>
          )}

          <p className="text-2xs text-fg-faint">Recounted daily from each tester&apos;s first and last visit.</p>
        </div>
      )}
    </Section>
  )
}

// ─── Sandbox simulator tab ───────────────────────────────────

interface SimulationResult {
  total_points: number
  breakdown: Array<{ action: string; count: number; per_event: number; subtotal: number; capped: boolean; unknown: boolean }>
  reached_tier: { id: string; slug: string; display_name: string; host_credit_payload: unknown } | null
  next_tier: { id: string; slug: string; display_name: string; points_threshold: number } | null
}

export function SandboxSimulatorTab() {
  const toast = useToast()
  // Start from the action names the live feed shows ("report.submitted", "session_minute"),
  // and suggest the ones your rules and feed use (2026-11-18: the simulator said "report_submit").
  const [lines, setLines] = useState<Array<{ action: string; count: number }>>(() => DEFAULT_SIM_LINES.map((l) => ({ ...l })))
  const { data: simRules } = usePageData<RewardRule[]>('/v1/admin/rewards/rules')
  const { data: simFeed } = usePageData<ActivityFeed>('/v1/admin/rewards/activity')
  const actionNames = useMemo(() => knownActionNames(simRules, simFeed?.stats_24h.top_actions), [simRules, simFeed])
  const [result, setResult] = useState<SimulationResult | null>(null)
  const [running, setRunning] = useState(false)

  const addLine = useCallback(() => setLines((prev) => [...prev, { action: '', count: 1 }]), [])
  const updateLine = useCallback((idx: number, field: 'action' | 'count', value: string | number) =>
    setLines((prev) => prev.map((l, i) => i === idx ? { ...l, [field]: value } : l)), [])
  const removeLine = useCallback((idx: number) => setLines((prev) => prev.filter((_, i) => i !== idx)), [])

  const run = useCallback(async () => {
    const events = lines.filter((l) => l.action.trim() !== '')
    if (!events.length) { toast.error('Add at least one event'); return }
    setRunning(true)
    const res = await apiFetch<SimulationResult>('/v1/admin/rewards/simulate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events }),
    })
    setRunning(false)
    if (res.ok && res.data) setResult(res.data)
    else toast.error('Simulation failed')
  }, [lines, toast])

  return (
    <Section title="Sandbox simulator" icon={<IconQuery />}>
      <p className="text-2xs text-fg-muted mb-4">
        Enter a hypothetical activity log and see how many points it would earn and which tier it would
        reach — without touching real user data. Use this to tune rules before going live.
      </p>

      <div className="space-y-1.5 mb-4">
        {lines.map((line, i) => (
          // Phone: the action takes the full row so "screen_view_unique_per_day" isn't cut; no
          // "×" beside the remove button (2026-11-19).
          <div key={i} className="flex flex-wrap items-end gap-2 sm:flex-nowrap">
            <div className="min-w-0 basis-full sm:basis-auto sm:flex-1">
              <Input
                value={line.action}
                onChange={(e) => updateLine(i, 'action', e.target.value)}
                placeholder="action e.g. report.submitted"
                list="rewards-sim-actions"
                aria-label={`Event ${i + 1} action`}
              />
            </div>
            <div className="w-24">
              <Input
                type="number"
                min={1}
                max={10000}
                label={i === 0 ? 'Count' : undefined}
                aria-label={`Event ${i + 1} count`}
                value={String(line.count)}
                onChange={(e) => updateLine(i, 'count', parseInt(e.target.value, 10) || 1)}
              />
            </div>
            <Btn kind="destructive" glyph="none" variant="ghost" size="sm" onClick={() => removeLine(i)} aria-label={`Remove event ${i + 1}`}>
              <IconClose />
            </Btn>
          </div>
        ))}
        <datalist id="rewards-sim-actions">
          {actionNames.map((name) => <option key={name} value={name} />)}
        </datalist>
        <div className="flex items-center gap-2.5 pt-1">
          <Btn kind="save" glyph="edit" variant="ghost" size="sm" onClick={addLine}>+ Add event</Btn>
          <Btn kind="run" variant="primary" size="sm" loading={running} onClick={run}>Run simulation</Btn>
        </div>
      </div>

      {result && (
        <div className="space-y-4 pt-2 border-t border-edge-subtle">
          <div className="grid grid-cols-2 gap-2">
            <StatCard label="Total points" value={result.total_points.toLocaleString()} />
            <StatCard
              label="Reached tier"
              value={result.reached_tier?.display_name ?? '–'}
              accent={result.reached_tier ? 'text-ok' : undefined}
              delta={result.next_tier
                ? { value: `${(result.next_tier.points_threshold - result.total_points).toLocaleString()} to ${result.next_tier.display_name}`, positive: false }
                : undefined
              }
            />
          </div>

          <div>
            <div className="text-xs font-semibold text-fg-secondary mb-1.5">Breakdown</div>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-fg-muted border-b border-edge-subtle uppercase tracking-wider">
                  <th className="text-left py-1.5">Action</th>
                  <th className="text-right py-1.5">Count</th>
                  <th className="text-right py-1.5">Per event</th>
                  <th className="text-right py-1.5">Subtotal</th>
                  <th className="text-left py-1.5 pl-3">Note</th>
                </tr>
              </thead>
              <tbody>
                {result.breakdown.map((row, i) => (
                  <tr key={i} className="border-b border-edge-subtle">
                    <td className="py-1.5 font-mono text-fg">{row.action}</td>
                    <td className="text-right py-1.5 text-fg-muted tabular-nums">{row.count}</td>
                    <td className="text-right py-1.5 text-fg-muted tabular-nums">{row.unknown ? '–' : row.per_event}</td>
                    <td className="text-right py-1.5 font-semibold text-fg tabular-nums">
                      {row.unknown ? '–' : row.subtotal.toLocaleString()}
                    </td>
                    <td className="py-1.5 pl-3">
                      {row.unknown && <Badge tone="warn" className="text-2xs">unknown action</Badge>}
                      {row.capped && <Badge tone="info" className="text-2xs">daily cap applied</Badge>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {result.reached_tier?.host_credit_payload != null && (
            <div className="rounded-xl bg-surface-overlay border border-edge-subtle p-3">
              <div className="text-2xs font-semibold text-fg-secondary mb-1.5">
                Host credit payload that would fire
              </div>
              <pre className="text-2xs text-fg-muted overflow-auto font-mono">
                {JSON.stringify(result.reached_tier.host_credit_payload as Record<string, unknown>, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </Section>
  )
}

function IconBilling(p: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className={p.className ?? 'h-3.5 w-3.5'} aria-hidden>
      <rect x="1" y="3" width="14" height="10" rx="1.5" />
      <path d="M1 6h14" />
    </svg>
  )
}
