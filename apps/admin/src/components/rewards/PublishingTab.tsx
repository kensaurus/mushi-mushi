/**
 * FILE: apps/admin/src/components/rewards/PublishingTab.tsx
 * PURPOSE: Dev/PM interface for managing a project's Mushi Bounties listing.
 *   Lets developers publish their app to the public tester marketplace,
 *   configure a bounty schedule, set targeting criteria, and monitor stats.
 *
 *   API surface: /v1/admin/published-apps/:projectId
 *   Entitlement: marketplace_publish (Studio and up). Shows an upgrade prompt if the
 *   org doesn't have the entitlement.
 */

import { MARKETPLACE_PLATFORMS, platformLabel } from '@mushi-mushi/brand/platforms'
import { NoAppState } from '../NoAppState'
import { useState, useCallback, useEffect, useMemo } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { plainApiError } from '../../lib/humanizeApiError'
import { usePageData } from '../../lib/usePageData'
import { apiFetch } from '../../lib/supabase'
import { getActiveProjectIdSnapshot } from '../../lib/activeProject'
import { RESOLVED_PUBLIC_ORIGIN } from '../../lib/env'
import { useToast } from '../../lib/toast'
import {
  Section,
  Badge,
  Btn,
  Input,
  EmptyState,
  ErrorAlert,
  StatCard, StatGrid,
  DetailRows,
} from '../ui'
import { TableSkeleton } from '../skeletons/TableSkeleton'
import { bountyRowState, publishBlockedReason } from './rewardsView'

// ─── Types ────────────────────────────────────────────────────

interface BountyTier {
  action: string
  points_per_event: number
  enabled: boolean
  daily_cap?: number | null
  lifetime_cap_per_tester?: number | null
}

interface TargetingConfig {
  country_codes: string[]
  languages: string[]
  expertise_tags: string[]
  reputation_min: number
  min_age: number | null
}

interface MarketplaceSettings {
  marketplace_monthly_budget_usd: number
  marketplace_max_testers: number
}

interface PublishedApp {
  id: string
  project_id: string
  slug: string
  name: string
  tagline: string | null
  description: string | null
  /** DB column is `visibility`; values: 'draft' | 'public' | 'paused' */
  visibility: 'draft' | 'public' | 'paused'
  platforms: string[]
  sentry_dsn: string | null
  published_at: string | null
  created_at: string
}

interface BountyStats {
  submissions_30d: number
  accepted_30d: number
  active_testers: number
  points_spent_30d: number
  monthly_budget_usd: number
  monthly_budget_used_pct: number
}

// ─── Bounty action labels + colours ──────────────────────────

// Severity names are labels, not states: ink, not red/amber (2026-11-18 colour rule).
const BOUNTY_ACTIONS = [
  { action: 'bug_critical', label: 'Critical bug',        pts: 2500, color: 'text-fg' },
  { action: 'bug_high',     label: 'High severity bug',   pts: 1000, color: 'text-fg' },
  { action: 'bug_medium',   label: 'Medium severity bug', pts: 500,  color: 'text-fg' },
  { action: 'bug_low',      label: 'Low severity bug',    pts: 100,  color: 'text-fg-secondary' },
  { action: 'enhancement',  label: 'Enhancement',         pts: 50,   color: 'text-fg-secondary' },
]

function statusBadge(visibility: PublishedApp['visibility']) {
  if (visibility === 'public')  return <Badge tone="ok">Live</Badge>
  if (visibility === 'paused')  return <Badge tone="warn">Paused</Badge>
  return <Badge className="whitespace-nowrap">Not published</Badge>
}

// ─── Main component ──────────────────────────────────────────

/** `paused`: the app's rewards are off, so enabled bounties pay nothing right now. `canEdit` false: the listing in words. */
export function PublishingTab({ paused = false, canEdit = true }: { paused?: boolean; canEdit?: boolean }) {
  const projectId = getActiveProjectIdSnapshot()
  const toast = useToast()
  const navigate = useNavigate()

  const { data, loading, error, reload } = usePageData<PublishedApp>(
    projectId ? `/v1/admin/published-apps/${projectId}` : null,
  )

  const { data: bounties, loading: bLoading, reload: reloadBounties } = usePageData<BountyTier[]>(
    projectId ? `/v1/admin/published-apps/${projectId}/bounties` : null,
  )

  const { data: stats, loading: sLoading, reload: reloadStats } = usePageData<BountyStats>(
    projectId ? `/v1/admin/published-apps/${projectId}/stats` : null,
  )

  const { data: targeting, loading: tLoading, reload: reloadTargeting } = usePageData<TargetingConfig | null>(
    projectId ? `/v1/admin/published-apps/${projectId}/targeting` : null,
  )

  const { data: marketplaceSettings, loading: mLoading, reload: reloadSettings } = usePageData<MarketplaceSettings>(
    projectId ? `/v1/admin/published-apps/${projectId}/marketplace-settings` : null,
  )

  // Form state — synced from API data on first load
  const [name, setName]           = useState('')
  const [tagline, setTagline]     = useState('')
  const [description, setDesc]    = useState('')
  const [platforms, setPlatforms] = useState<string[]>(['web'])
  const [sentryDsn, setSentryDsn] = useState('')
  const [saving, setSaving]       = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [savingBounties, setSavingBounties] = useState(false)
  const [savingTargeting, setSavingTargeting] = useState(false)
  const [savingBudget, setSavingBudget] = useState(false)

  const [bountyDraft, setBountyDraft] = useState<Array<{
    action: string
    label: string
    color: string
    points_per_event: number
    enabled: boolean
    daily_cap: string
    lifetime_cap_per_tester: string
  }>>([])

  const [countryCodes, setCountryCodes] = useState('')
  const [languages, setLanguages] = useState('')
  const [expertiseTags, setExpertiseTags] = useState('')
  const [reputationMin, setReputationMin] = useState('0')
  const [minAge, setMinAge] = useState('')

  const [monthlyBudget, setMonthlyBudget] = useState('')
  const [maxTesters, setMaxTesters] = useState('')

  // Each form copies its server snapshot when a NEW snapshot arrives (first
  // load, or the reload after a save) — never while the user types. Every
  // onChange used to clear a "ready" flag that re-copied the server values on
  // the next render, so each keystroke was reverted.
  const populateForm = useCallback((app: PublishedApp) => {
    setName(app.name)
    setTagline(app.tagline ?? '')
    setDesc(app.description ?? '')
    setPlatforms(app.platforms.length ? app.platforms : ['web'])
    setSentryDsn(app.sentry_dsn ?? '')
  }, [])

  useEffect(() => {
    if (data) populateForm(data)
  }, [data, populateForm])

  useEffect(() => {
    const rows = BOUNTY_ACTIONS.map(({ action, label, pts, color }) => {
      const override = (bounties ?? []).find(b => b.action === action)
      return {
        action,
        label,
        color,
        points_per_event: override?.points_per_event ?? pts,
        enabled: override?.enabled ?? true,
        daily_cap: override?.daily_cap != null ? String(override.daily_cap) : '',
        lifetime_cap_per_tester: override?.lifetime_cap_per_tester != null
          ? String(override.lifetime_cap_per_tester)
          : '',
      }
    })
    setBountyDraft(rows)
  }, [bounties])

  useEffect(() => {
    if (tLoading || targeting === undefined) return
    setCountryCodes((targeting?.country_codes ?? []).join(', '))
    setLanguages((targeting?.languages ?? []).join(', '))
    setExpertiseTags((targeting?.expertise_tags ?? []).join(', '))
    setReputationMin(String(targeting?.reputation_min ?? 0))
    setMinAge(targeting?.min_age != null ? String(targeting.min_age) : '')
  }, [targeting, tLoading])

  useEffect(() => {
    if (mLoading || !marketplaceSettings) return
    setMonthlyBudget(String(marketplaceSettings.marketplace_monthly_budget_usd ?? 0))
    setMaxTesters(String(marketplaceSettings.marketplace_max_testers ?? 0))
  }, [marketplaceSettings, mLoading])

  const parseCsv = (raw: string) =>
    raw.split(/[,;\s]+/).map(s => s.trim()).filter(Boolean)

  const pendingCountHint = useMemo(
    () => (stats?.submissions_30d ?? 0) > 0,
    [stats?.submissions_30d],
  )

  // ── Mutations ──────────────────────────────────────────────

  async function handleSave() {
    if (!projectId) return
    setSaving(true)
    try {
      const res = await apiFetch<PublishedApp>(`/v1/admin/published-apps/${projectId}`, {
        method: 'PUT',
        body: JSON.stringify({
          name, tagline, description, platforms,
          sentry_dsn: sentryDsn || null,
        }),
      })
      if (res.ok) {
        toast.success('Listing saved.')
        reload()
      } else {
        toast.error(plainApiError(res.error, 'Could not save the listing. Try again.'))
      }
    } finally {
      setSaving(false)
    }
  }

  async function handlePublish() {
    if (!projectId) return
    setPublishing(true)
    try {
      const res = await apiFetch<PublishedApp>(
        `/v1/admin/published-apps/${projectId}/publish`,
        { method: 'POST' },
      )
      if (res.ok) {
        toast.success('App is now live on the marketplace!')
        reload()
      } else {
        toast.error(plainApiError(res.error, 'Could not publish the listing. Try again.'))
      }
    } finally {
      setPublishing(false)
    }
  }

  async function handlePause() {
    if (!projectId) return
    setPublishing(true)
    try {
      const res = await apiFetch<PublishedApp>(
        `/v1/admin/published-apps/${projectId}/pause`,
        { method: 'POST' },
      )
      if (res.ok) {
        toast.success('Listing paused — hidden from the marketplace.')
        reload()
      } else {
        toast.error(plainApiError(res.error, 'Could not pause the listing. Try again.'))
      }
    } finally {
      setPublishing(false)
    }
  }

  async function handleSaveBounties() {
    if (!projectId || bountyDraft.length === 0) return
    setSavingBounties(true)
    try {
      const payload = {
        bounties: bountyDraft.map(row => ({
          action: row.action,
          points_per_event: row.points_per_event,
          enabled: row.enabled,
          daily_cap: row.daily_cap ? Number(row.daily_cap) : null,
          lifetime_cap_per_tester: row.lifetime_cap_per_tester
            ? Number(row.lifetime_cap_per_tester)
            : null,
        })),
      }
      const res = await apiFetch(`/v1/admin/published-apps/${projectId}/bounties`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      })
      if (res.ok) {
        toast.success('Bounty schedule saved.')
        reloadBounties()
        reloadStats()
      } else {
        toast.error(plainApiError(res.error, 'Could not save the bounty schedule. Check the numbers and try again.'))
      }
    } finally {
      setSavingBounties(false)
    }
  }

  async function handleSaveTargeting() {
    if (!projectId) return
    setSavingTargeting(true)
    try {
      const res = await apiFetch(`/v1/admin/published-apps/${projectId}/targeting`, {
        method: 'PUT',
        body: JSON.stringify({
          country_codes: parseCsv(countryCodes).map(c => c.toUpperCase()),
          languages: parseCsv(languages),
          expertise_tags: parseCsv(expertiseTags),
          reputation_min: Number(reputationMin) || 0,
          min_age: minAge ? Number(minAge) : null,
        }),
      })
      if (res.ok) {
        toast.success('Targeting rules saved.')
        reloadTargeting()
      } else {
        toast.error(plainApiError(res.error, 'Could not save targeting. Country codes must be two letters, such as US or GB.'))
      }
    } finally {
      setSavingTargeting(false)
    }
  }

  async function handleSaveBudget() {
    if (!projectId) return
    setSavingBudget(true)
    try {
      const res = await apiFetch(`/v1/admin/published-apps/${projectId}/marketplace-settings`, {
        method: 'PUT',
        body: JSON.stringify({
          marketplace_monthly_budget_usd: Number(monthlyBudget) || 0,
          marketplace_max_testers: Number(maxTesters) || 0,
        }),
      })
      if (res.ok) {
        toast.success('Budget settings saved.')
        reloadSettings()
        reloadStats()
      } else {
        toast.error(plainApiError(res.error, 'Could not save the budget. Use whole numbers of 0 or more.'))
      }
    } finally {
      setSavingBudget(false)
    }
  }

  function togglePlatform(p: string) {
    setPlatforms(prev =>
      prev.includes(p) ? prev.filter(x => x !== p) : [...prev, p],
    )
  }

  // ── Render ─────────────────────────────────────────────────

  if (!projectId) {
    return (
<NoAppState purpose="manage its marketplace listing" />
    )
  }

  if (loading) return <TableSkeleton rows={6} />

  if (error) {
    const isEntitlementError = error.includes('not_entitled') || error.includes('403') || error.includes('forbidden')
    if (isEntitlementError) {
      return (
        <EmptyState
          title="Marketplace publishing needs Studio"
          description="Upgrade your workspace to publish apps to the Mushi Mushi Bounties marketplace and start rewarding testers."
          action={<Btn kind="open" variant="primary" onClick={() => navigate('/billing')}>Upgrade to Studio</Btn>}
        />
      )
    }
    return <ErrorAlert message={error} onRetry={reload} />
  }

  const app = data
  const visibility = app?.visibility ?? 'draft'
  const isLive = visibility === 'public'
  const marketplaceUrl = app
    ? `${RESOLVED_PUBLIC_ORIGIN}/mushi-mushi/testers/apps/${app.slug}/`
    : null
  const publishBlocked = publishBlockedReason(app != null, name)

  return (
    <div className="space-y-6">
      {/* ── Header ── */}
      {/* Phone: title, chip and text take the full width and the buttons get their own row
          (2026-11-19: "Marketplace / listing" squeezed into a narrow column, Publish clipped). */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold whitespace-nowrap">Marketplace listing</h2>
            {/* Always said, so the tab never implies a live listing (2026-11-18). */}
            {statusBadge(visibility)}
          </div>
          <p className="text-sm text-fg-secondary mt-0.5">
            Publish this project to the Mushi Mushi Bounties marketplace so public testers can find and test it.
          </p>
          {marketplaceUrl && isLive && (
            <a
              href={marketplaceUrl}
              target="_blank"
              rel="noreferrer"
              className="text-xs text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity mt-1 inline-block"
            >
              {marketplaceUrl} ↗
            </a>
          )}
        </div>
        <div className="flex flex-wrap gap-2 sm:shrink-0">
          <Link
            to="/rewards/tester-review"
            className="inline-flex items-center rounded-md border border-edge-subtle px-3 py-1.5 text-xs font-medium text-fg-secondary hover:text-fg hover:border-fg-muted transition-opacity"
          >
            Review submissions
          </Link>
          {!canEdit ? null : isLive ? (
            <Btn kind="save" variant="ghost" size="sm" loading={publishing} onClick={handlePause}>
              Pause
            </Btn>
          ) : (
            <Btn kind="send" variant="primary" size="sm" loading={publishing} onClick={handlePublish}
              disabled={publishBlocked != null}
              aria-describedby={publishBlocked ? 'rewards-publish-blocked' : undefined}
            >
              {visibility === 'paused' ? 'Re-publish' : 'Publish'}
            </Btn>
          )}
        </div>
      </div>
      {canEdit && !isLive && publishBlocked && (
        // Why Publish is grey, said once beside it (2026-11-18: disabled with no reason).
        <p id="rewards-publish-blocked" className="-mt-4 text-xs text-fg-secondary sm:text-right" data-testid="rewards-publish-blocked">
          {publishBlocked}
        </p>
      )}

      {/* ── Stats + budget ── */}
      {!sLoading && stats && (
        <StatGrid>
          {/* Named by scope: three bare "testers" counts (75 earning points in 30 days, 500 max on the
              listing, 909 with points ever) read as one disagreeing number (review §4.11). */}
          <StatCard label="Signed up to this listing" value={stats.active_testers} />
          <StatCard label="Submissions (30d)" value={stats.submissions_30d} />
          <StatCard label="Accepted (30d)" value={stats.accepted_30d} />
          <StatCard label="Points spent (30d)" value={stats.points_spent_30d.toLocaleString()} />
          <StatCard
            label="Budget used"
            // A % of a $0 cap is not a number (2026-11-18 data-honesty rule).
            value={stats.monthly_budget_usd > 0 ? `${Math.round(stats.monthly_budget_used_pct)}%` : 'No cap set'}
            hint={stats.monthly_budget_usd > 0 ? `$${stats.monthly_budget_usd} cap` : canEdit ? 'Set a monthly budget below to track spend.' : undefined}
          />
        </StatGrid>
      )}

      {canEdit && !pendingCountHint && !sLoading && (
        <p className="text-xs text-fg-secondary">
          Publish your listing, set bounties, then{' '}
          <Link to="/rewards/tester-review" className="text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity">
            review submissions
          </Link>{' '}
          as testers join.
        </p>
      )}

      {/* ── Listing form ── */}
      <Section title="Listing details">
        {!canEdit ? (
          app ? (
            <DetailRows items={[
              { label: 'App name', value: app.name },
              { label: 'Tagline', value: app.tagline || 'None' },
              { label: 'Description', value: app.description || 'None', wrap: true },
              { label: 'Platforms', value: app.platforms.map(platformLabel).join(', ') || 'None' },
              { label: 'Sentry', value: app.sentry_dsn ? 'Tester reports go there too' : 'Not connected' },
            ]} />
          ) : (
            <p className="text-xs text-fg-secondary">No listing yet.</p>
          )
        ) : (
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-fg-secondary mb-1">App name *</label>
              <Input
                value={name}
                onChange={e => { setName(e.target.value) }}
                placeholder="e.g. Mushi Mushi"
                maxLength={80}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-fg-secondary mb-1">Tagline</label>
              <Input
                value={tagline}
                onChange={e => { setTagline(e.target.value) }}
                placeholder="One-line description shown on app cards (max 140 chars)"
                maxLength={140}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-fg-secondary mb-1">Description</label>
              <textarea
                // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
                className="w-full rounded-md border border-edge-subtle bg-surface px-3 py-2 text-sm text-fg
                           placeholder:text-fg-secondary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/60
                           min-h-[100px] resize-y"
                value={description}
                onChange={e => { setDesc(e.target.value) }}
                placeholder="Tell testers what the app does and what kind of bugs to look for."
                maxLength={4000}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-fg-secondary mb-1">Platforms</label>
              <div className="flex flex-wrap gap-2">
                {MARKETPLACE_PLATFORMS.map(p => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => togglePlatform(p)}
                    className={`rounded-full border px-3 py-1 text-xs font-medium transition-opacity ${
                      platforms.includes(p)
                        ? 'border-brand bg-brand/12 text-brand border border-brand/28'
                        : 'border-edge-subtle bg-transparent text-fg-secondary hover:border-fg-muted'
                    }`}
                  >
                    {platformLabel(p)}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-fg-secondary mb-1">
                Sentry DSN{' '}
                <span className="text-fg-secondary font-normal">(optional — tester reports forward here)</span>
              </label>
              <Input
                value={sentryDsn}
                onChange={e => { setSentryDsn(e.target.value) }}
                placeholder="https://xxx@oXXX.ingest.sentry.io/XXX"
              />
            </div>
            <div className="flex justify-end pt-2">
              <Btn kind="save" variant="ghost" size="sm" loading={saving} onClick={handleSave}
                disabled={!name.trim()}
              >
                Save draft
              </Btn>
            </div>
          </div>
        )}
      </Section>

      {/* ── Budget & caps ── */}
      <Section title="Payout budget">
        {mLoading ? (
          <TableSkeleton rows={2} />
        ) : !canEdit ? (
          <DetailRows items={[
            { label: 'Monthly gift-card budget', value: Number(monthlyBudget) > 0 ? `$${monthlyBudget}` : 'No gift cards' },
            { label: 'Most testers this listing takes', value: Number(maxTesters) > 0 ? maxTesters : 'No limit' },
          ]} />
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-fg-secondary mb-1">
                  Monthly gift-card budget (USD)
                </label>
                <Input
                  type="number"
                  min={0}
                  value={monthlyBudget}
                  onChange={e => { setMonthlyBudget(e.target.value) }}
                  placeholder="0 = no gift cards"
                />
                <p className="mt-1 text-xs text-fg-secondary">
                  Mushi Mushi funds redemptions; this caps per-project Tremendous spend.
                </p>
                <p className="mt-1 text-xs text-fg-secondary">Redeeming points is not switched on in the hosted service.</p>
              </div>
              <div>
                <label className="block text-xs font-medium text-fg-secondary mb-1">
                  Most testers this listing takes
                </label>
                <Input
                  type="number"
                  min={0}
                  value={maxTesters}
                  onChange={e => { setMaxTesters(e.target.value) }}
                  placeholder="0 = unlimited"
                />
              </div>
            </div>
            <div className="mt-3 flex justify-end border-t border-edge-subtle/40 pt-3">
              <Btn kind="save" variant="ghost" size="sm" loading={savingBudget} onClick={handleSaveBudget}>
                Save budget
              </Btn>
            </div>
          </>
        )}
      </Section>

      {/* ── Bounty schedule ── */}
      <Section title="Bounty schedule">
        {bLoading || bountyDraft.length === 0 ? (
          <TableSkeleton rows={5} />
        ) : !canEdit ? (
          <DetailRows items={bountyDraft.map((row) => ({
            label: row.label,
            value: `${row.points_per_event} points · ${row.daily_cap ? `${row.daily_cap} a day at most` : 'No cap'} · ${bountyRowState(row.enabled, paused).label}`,
          }))} />
        ) : (
          <div data-testid="rewards-bounty-rows">
            <div
              // mushi-mushi-allowlist: bounty columns shared by the header and every row
              className="hidden sm:grid sm:grid-cols-[minmax(0,1fr)_7rem_7rem_5rem] sm:gap-3 border-b border-edge-subtle pb-2 text-xs font-medium text-fg-secondary">
              <span>Severity</span>
              <span className="text-right">Points</span>
              <span className="text-right">Daily cap</span>
              <span className="text-right">Status</span>
            </div>
            <ul className="divide-y divide-edge-subtle/60">
              {bountyDraft.map((row, idx) => {
                const state = bountyRowState(row.enabled, paused)
                return (
                  <li
                    key={row.action}
                    // mushi-mushi-allowlist: bounty columns shared by the header and every row
                    className="grid grid-cols-2 items-end gap-x-3 gap-y-2 py-2.5 sm:grid-cols-[minmax(0,1fr)_7rem_7rem_5rem] sm:items-center"
                    data-testid="rewards-bounty-row"
                  >
                    <span className={`col-span-2 sm:col-span-1 text-xs font-medium ${row.color}`}>{row.label}</span>
                    <div>
                      <span aria-hidden="true" className="mb-1 block text-xs text-fg-secondary sm:hidden">Points</span>
                      <Input
                        type="number"
                        min={0}
                        max={10000}
                        aria-label={`${row.label} points`}
                        // mushi-mushi-allowlist: points input sized to its digits (7 digits, never clipped)
                        className="min-w-[7ch] text-right tabular-nums"
                        value={row.points_per_event}
                        onChange={e => {
                          const v = Number(e.target.value)
                          setBountyDraft(prev => prev.map((r, i) =>
                            i === idx ? { ...r, points_per_event: Number.isFinite(v) ? v : 0 } : r,
                          ))
                        }}
                      />
                    </div>
                    <div>
                      <span aria-hidden="true" className="mb-1 block text-xs text-fg-secondary sm:hidden">Daily cap</span>
                      <Input
                        type="number"
                        min={1}
                        aria-label={`${row.label} daily cap`}
                        // mushi-mushi-allowlist: points input sized to its digits (7 digits, never clipped)
                        className="min-w-[7ch] text-right tabular-nums"
                        placeholder="No cap"
                        value={row.daily_cap}
                        onChange={e => {
                          setBountyDraft(prev => prev.map((r, i) =>
                            i === idx ? { ...r, daily_cap: e.target.value } : r,
                          ))
                        }}
                      />
                    </div>
                    <div className="col-span-2 flex justify-end sm:col-span-1">
                      <button
                        type="button"
                        aria-pressed={row.enabled}
                        aria-label={`${row.label}: ${state.label}. ${row.enabled ? 'Turn off' : 'Turn on'}`}
                        title={state.tone === 'paused' ? 'Rewards are off for this app, so this bounty pays nothing until you turn them on.' : undefined}
                        onClick={() => {
                          setBountyDraft(prev => prev.map((r, i) =>
                            i === idx ? { ...r, enabled: !r.enabled } : r,
                          ))
                        }}
                        className="inline-flex"
                      >
                        {state.tone === 'on' ? (
                          <Badge tone="ok">{state.label}</Badge>
                        ) : (
                          <Badge>{state.label}</Badge>
                        )}
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-edge-subtle/40 pt-3">
              <p className="text-xs text-fg-secondary">
                1,000 pts ≈ $10 gift card or $13 Mushi Mushi Pro credit (1.3×). Points are stamped at submit time.
              </p>
              <Btn kind="save" variant="ghost" size="sm" loading={savingBounties} onClick={handleSaveBounties}>
                Save bounties
              </Btn>
            </div>
          </div>
        )}
      </Section>

      {/* ── Targeting ── */}
      <Section title="Tester targeting">
        {tLoading ? (
          <TableSkeleton rows={4} />
        ) : !canEdit ? (
          <DetailRows items={[
            { label: 'Countries', value: countryCodes || 'All' },
            { label: 'Languages', value: languages || 'All' },
            { label: 'Expertise', value: expertiseTags || 'Open to all' },
            { label: 'Minimum reputation', value: reputationMin },
            { label: 'Minimum age', value: minAge || 'None' },
          ]} />
        ) : (
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-fg-secondary mb-1">
                  Country codes (ISO-2, comma-separated)
                </label>
                <Input
                  value={countryCodes}
                  onChange={e => { setCountryCodes(e.target.value) }}
                  placeholder="US, CA, GB — empty = all countries"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-fg-secondary mb-1">
                  Languages (comma-separated)
                </label>
                <Input
                  value={languages}
                  onChange={e => { setLanguages(e.target.value) }}
                  placeholder="en, ja — empty = all languages"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-fg-secondary mb-1">
                  Expertise tags (comma-separated)
                </label>
                <Input
                  value={expertiseTags}
                  onChange={e => { setExpertiseTags(e.target.value) }}
                  placeholder="mobile, accessibility — empty = open to all"
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-fg-secondary mb-1">
                    Minimum reputation
                  </label>
                  <Input
                    type="number"
                    min={0}
                    value={reputationMin}
                    onChange={e => { setReputationMin(e.target.value) }}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-fg-secondary mb-1">
                    Minimum age (optional)
                  </label>
                  <Input
                    type="number"
                    min={13}
                    max={100}
                    value={minAge}
                    onChange={e => { setMinAge(e.target.value) }}
                    placeholder="13+"
                  />
                </div>
              </div>
              <div className="flex justify-end pt-2">
                <Btn kind="save" variant="ghost" size="sm" loading={savingTargeting} onClick={handleSaveTargeting}>
                  Save targeting
                </Btn>
              </div>
            </div>
        )}
      </Section>
    </div>
  )
}
