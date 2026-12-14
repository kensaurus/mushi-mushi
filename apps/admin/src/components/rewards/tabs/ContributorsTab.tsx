/**
 * FILE: apps/admin/src/components/rewards/tabs/ContributorsTab.tsx
 * PURPOSE: The Rewards Contributors tab and its contributor detail drawer.
 */

import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { apiFetch } from '../../../lib/supabase'
import { useRealtimeReload } from '../../../lib/realtime'
import { usePageData } from '../../../lib/usePageData'
import { useToast } from '../../../lib/toast'
import {
  Section,
  Badge,
  Btn,
  Input,
  EmptyState,
  ErrorAlert,
  SelectField,
  StatCard,
  RelativeTime,
  SegmentedControl,
  DetailRows,
  type DetailRowItem,
} from '../../ui'
import { IconUser, IconGauge, IconChevronRight, IconChevronDown, IconChevronUp } from '../../icons'
import { Drawer } from '../../Drawer'
import { TableSkeleton } from '../../skeletons/TableSkeleton'
import { testerLabel } from '../overviewHelpers'
import { flagLabel, points30dCell } from '../rewardsView'
import { useMediaQuery } from '../../../lib/useMediaQuery'
import { CHIP_TONE } from '../../../lib/chipTone'
import { plainApiError } from '../../../lib/humanizeApiError'
import { paginationWindow } from '../paginationWindow'
import { activityActionLabel } from './activityMetadata'
import { StatusGlyph } from '../../signal/StatusGlyph'
import { consoleDate } from '../../../lib/format'
import { type RewardTier, TIER_BADGE } from './panelShared'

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
