// mushi-mushi-allowlist: a page of panes (pageFrameForPath): Layout adds no padding here, so there is no stack root; each pane pads itself with PANE_PAD
/**
 * FILE: apps/admin/src/pages/AntiGamingPage.tsx
 * PURPOSE: The devices that send reports, and which of them look like abuse: many accounts, too many
 *          reports, or flagged by a person. The list stays beside the device being read (ADR 0153); every
 *          flag and unflag is in Recent events, one press away at the foot of the list.
 */

import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { refreshNavCounts } from '../lib/useNavCounts'
import { THIS_IS_ME_BODY } from '../lib/antiGamingTrust'
import { PANE_FROM_REM, PANE_PAD, TOP_LINE_CLASS } from '../lib/pageLayout'
import { apiFetch } from '../lib/supabase'
import { useRealtime } from '../lib/realtime'
import { usePageData } from '../lib/usePageData'
import { usePaneList, withParam } from '../lib/usePaneList'
import { useWideBody } from '../lib/useWideBody'
import { useEntitlements } from '../lib/useEntitlements'
import { useToast } from '../lib/toast'
import { isMushiSelfProject } from '../lib/projectMushiEnv'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { AntiGamingStatusBanner } from '../components/anti-gaming/AntiGamingStatusBanner'
import {
  EMPTY_ANTI_GAMING_STATS,
  type AntiGamingStats,
  type AntiGamingTabId,
} from '../components/anti-gaming/AntiGamingStatsTypes'
import { DeviceActions, DeviceFacts, DevicePane, DeviceSign, deviceTitle, type ReporterDevice } from '../components/anti-gaming/DevicePane'
import { EventLog, groupEvents, type AntiGamingEvent } from '../components/anti-gaming/EventLog'
import { WithheldRedemptionRow, type WithheldRedemption } from '../components/anti-gaming/WithheldRedemptionRow'
import { Btn, FilterSelect, InfoHint, Input, SegmentedControl, StatLine } from '../components/ui'
import { PaneBody, PaneFoot } from '../components/split/PaneBody'
import { PaneGroup } from '../components/split/PaneList'
import { StatusGlyph } from '../components/signal/StatusGlyph'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { NextStep } from '../components/NextStep'
import { ConfigHelp } from '../components/ConfigHelp'
import { ConfirmDialog, PromptDialog } from '../components/ConfirmDialog'
import { plainApiError } from '../lib/humanizeApiError'
import { consoleDate, pluralizeWithCount } from '../lib/format'
import { BarCell } from '../components/signal/BarCell'
import { agoWords, shortAge } from '../components/reports/types'
import { IconChevronUp, IconEye } from '../components/icons'
import { REPORTS_RECEIVED } from '../lib/numberNames'
import { PageLoadError } from '../components/PageLoadError'

type DeviceGroupBy = 'flat' | 'ip' | 'date' | 'status'

const DEVICE_GROUP_OPTIONS = [
  { id: 'flat' as const, label: 'Flat' },
  { id: 'ip' as const, label: 'IP' },
  { id: 'date' as const, label: 'Date' },
  { id: 'status' as const, label: 'Status' },
] as const

export function AntiGamingPage() {
  const toast = useToast()
  const projectId = useActiveProjectId()
  const statsQuery = usePageData<AntiGamingStats>(
    projectId ? `/v1/admin/anti-gaming/stats?project_id=${projectId}` : null,
    { deps: [projectId] },
  )
  const stats = statsQuery.data ?? EMPTY_ANTI_GAMING_STATS
  const [params, setParams] = useSearchParams()
  const filter: 'flagged' | 'all' = params.get('filter') === 'all' ? 'all' : 'flagged'
  const setParam = useCallback(
    (key: string, value: string | null) => setParams((now) => withParam(now, key, value), { replace: true, preventScrollReset: true }),
    [setParams],
  )
  const [unflagTarget, setUnflagTarget] = useState<string | null>(null)
  const [trustTarget, setTrustTarget] = useState<string | null>(null)
  const [flagTarget, setFlagTarget] = useState<string | null>(null)
  const [eventFilter, setEventFilter] = useState('')
  const [search, setSearch] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [groupBy, setGroupBy] = useState<DeviceGroupBy>('flat')
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set())
  const fold = (key: string, away: boolean) =>
    setFolded((prev) => {
      const next = new Set(prev)
      if (away) next.add(key)
      else next.delete(key)
      return next
    })

  const deviceParams = new URLSearchParams()
  if (filter === 'flagged') deviceParams.set('flagged', 'true')
  // The API honours project_id: without it another app's devices would show next to this app's.
  if (projectId) deviceParams.set('project_id', projectId)
  const devicesQs = deviceParams.toString()
  const devicesQuery = usePageData<{ devices: ReporterDevice[] }>(
    `/v1/admin/anti-gaming/devices${devicesQs ? `?${devicesQs}` : ''}`,
    { deps: [filter, projectId] },
  )
  const eventParams = new URLSearchParams()
  if (eventFilter) eventParams.set('event_type', eventFilter)
  if (projectId) eventParams.set('project_id', projectId)
  const eventsQs = eventParams.toString()
  const eventsQuery = usePageData<{ events: AntiGamingEvent[] }>(
    `/v1/admin/anti-gaming/events${eventsQs ? `?${eventsQs}` : ''}`,
    { deps: [eventFilter, projectId] },
  )

  const allDevices = devicesQuery.data?.devices ?? []
  const events = eventsQuery.data?.events ?? []

  const reloadAll = useCallback(() => {
    devicesQuery.reload()
    eventsQuery.reload()
    statsQuery.reload()
  }, [devicesQuery, eventsQuery, statsQuery])

  // Mushi Bounties: withheld tester redemptions. A tester's reward belongs to no app, so only the operator
  // sees it, on Mushi Mushi's own app. REGRESSION (2027-01-01): one withheld reward stood on every app's Spam page.
  const { isSuperAdmin, canEditProject } = useEntitlements()
  const withheldQuery = usePageData<{ count: number; items: WithheldRedemption[] }>(
    isSuperAdmin && isMushiSelfProject(projectId) ? '/v1/admin/tester-redemptions/withheld' : null,
  )
  const withheld = withheldQuery.data?.items ?? []

  useRealtime({ table: 'reporter_devices' }, devicesQuery.reload)
  useRealtime({ table: 'anti_gaming_events' }, eventsQuery.reload)
  useRealtime({ table: 'tester_redemptions' }, withheldQuery.reload)

  const devices = useMemo(() => {
    if (!search.trim()) return allDevices
    const needle = search.trim().toLowerCase()
    return allDevices.filter((d) =>
      d.device_fingerprint.toLowerCase().includes(needle)
      || d.fingerprint_hash?.toLowerCase().includes(needle)
      || d.flag_reason?.toLowerCase().includes(needle)
      || d.reporter_tokens.some((t) => t.toLowerCase().includes(needle))
      || d.ip_addresses.some((ip) => ip.toLowerCase().includes(needle)),
    )
  }, [allDevices, search])

  const deviceGroups = useMemo<Array<{ key: string; label: string; sublabel?: string; count: number; devices: ReporterDevice[] }>>(() => {
    if (groupBy === 'flat') {
      return [{ key: 'all', label: 'All devices', count: devices.length, devices }]
    }
    if (groupBy === 'ip') {
      const buckets = new Map<string, ReporterDevice[]>()
      for (const d of devices) {
        const key = d.ip_addresses[0] ?? '(no IP)'
        if (!buckets.has(key)) buckets.set(key, [])
        buckets.get(key)!.push(d)
      }
      return Array.from(buckets.entries())
        .sort((a, b) => {
          if (a[0] === '(no IP)') return 1
          if (b[0] === '(no IP)') return -1
          if (b[1].length !== a[1].length) return b[1].length - a[1].length
          return a[0].localeCompare(b[0])
        })
        .map(([ip, devs]) => ({
          key: `ip:${ip}`,
          label: ip,
          sublabel: devs.length > 1 ? `${devs.length} devices share this IP` : undefined,
          count: devs.length,
          devices: devs,
        }))
    }
    if (groupBy === 'date') {
      const now = Date.now()
      const ms = (n: number) => n * 24 * 60 * 60 * 1000
      const bucketFor = (created: string): { rank: number; key: string; label: string } => {
        const age = now - new Date(created).getTime()
        if (age < ms(1)) return { rank: 0, key: 'today', label: 'Today' }
        if (age < ms(2)) return { rank: 1, key: 'yesterday', label: 'Yesterday' }
        if (age < ms(7)) return { rank: 2, key: 'this-week', label: 'This week' }
        if (age < ms(30)) return { rank: 3, key: 'last-30d', label: 'Last 30 days' }
        return { rank: 4, key: 'older', label: 'Older' }
      }
      const buckets = new Map<string, { rank: number; label: string; devices: ReporterDevice[] }>()
      for (const d of devices) {
        const b = bucketFor(d.created_at)
        if (!buckets.has(b.key)) buckets.set(b.key, { rank: b.rank, label: b.label, devices: [] })
        buckets.get(b.key)!.devices.push(d)
      }
      return Array.from(buckets.entries())
        .sort((a, b) => a[1].rank - b[1].rank)
        .map(([key, { label, devices: devs }]) => ({
          key: `date:${key}`,
          label,
          count: devs.length,
          devices: devs,
        }))
    }
    // status — severity descending so the most actionable bucket is at top
    const buckets = {
      cross: [] as ReporterDevice[],
      flagged: [] as ReporterDevice[],
      tracked: [] as ReporterDevice[],
    }
    for (const d of devices) {
      if (d.cross_account_flagged) buckets.cross.push(d)
      else if (d.flagged_as_suspicious) buckets.flagged.push(d)
      else buckets.tracked.push(d)
    }
    const out: Array<{ key: string; label: string; sublabel?: string; count: number; devices: ReporterDevice[] }> = []
    if (buckets.cross.length > 0) {
      out.push({ key: 'status:cross', label: 'Cross-account', sublabel: 'Tokens reused across distinct users, the strongest abuse signal', count: buckets.cross.length, devices: buckets.cross })
    }
    if (buckets.flagged.length > 0) {
      out.push({ key: 'status:flagged', label: 'Flagged', sublabel: 'Looks suspicious, review before clearing', count: buckets.flagged.length, devices: buckets.flagged })
    }
    if (buckets.tracked.length > 0) {
      out.push({ key: 'status:tracked', label: 'Tracked', sublabel: 'No abuse signals, listed for completeness', count: buckets.tracked.length, devices: buckets.tracked })
    }
    return out
  }, [devices, groupBy])

  const [bodyRef, wide] = useWideBody<HTMLDivElement>(PANE_FROM_REM)
  const inHand = usePaneList({
    rows: deviceGroups.flatMap((g) => g.devices),
    idOf: (d) => d.id,
    picked: params.get('device'),
    scopeKey: `${projectId ?? ''}:${filter}:${search}`,
    onPick: (id) => {
      const group = deviceGroups.find((g) => g.devices.some((d) => d.id === id))
      if (group) fold(group.key, false)
      setParams((now) => withParam(withParam(now, 'tab', null), 'device', id), { replace: true, preventScrollReset: true })
    },
    wide,
    noun: 'device',
  })
  const eventsShown = params.get('tab') === 'events' || !inHand.row

  async function commitUnflag() {
    const deviceId = unflagTarget
    if (!deviceId) return
    setBusy(deviceId)
    try {
      const res = await apiFetch(`/v1/admin/anti-gaming/devices/${deviceId}/unflag`, { method: 'POST' })
      if (!res.ok) {
        toast.error('Could not unflag device', plainApiError(res.error, 'Try again in a moment.'))
        return
      }
      toast.success('Device unflagged')
      inHand.settled(deviceId)
      reloadAll()
      refreshNavCounts()
    } catch (err) {
      toast.error('Could not unflag device', err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
      setUnflagTarget(null)
    }
  }

  // Banner buttons act on this page instead of only changing the URL.
  const goToSection = useCallback(
    (tab: AntiGamingTabId) => {
      if (tab === 'events') {
        setParam('tab', 'events')
        document.getElementById('anti-gaming-events')?.scrollIntoView({ block: 'start' })
        return
      }
      const showFlagged = stats.topPriority === 'cross_account' || stats.topPriority === 'flagged'
      setSearch('')
      setParams((now) => withParam(withParam(now, 'tab', null), 'filter', showFlagged ? 'flagged' : 'all'), { replace: true, preventScrollReset: true })
    },
    [setParam, setParams, stats.topPriority],
  )

  async function setTrusted(deviceId: string, trusted: boolean) {
    setBusy(deviceId)
    try {
      const res = await apiFetch(`/v1/admin/anti-gaming/devices/${deviceId}/trust`, {
        method: 'POST',
        body: JSON.stringify({ trusted }),
      })
      if (!res.ok) {
        toast.error('Not saved', plainApiError(res.error, 'Try again in a moment.'))
        return
      }
      if (trusted) inHand.settled(deviceId)
      toast.success(trusted ? 'Marked as yours. It will not be flagged again.' : 'No longer marked as yours.')
      reloadAll()
      refreshNavCounts()
    } finally {
      setBusy(null)
      setTrustTarget(null)
    }
  }

  async function commitFlag(reason: string) {
    if (!flagTarget) return
    const deviceId = flagTarget
    setBusy(deviceId)
    setFlagTarget(null)
    try {
      const res = await apiFetch(`/v1/admin/anti-gaming/devices/${deviceId}/flag`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      })
      if (!res.ok) throw new Error(res.error?.message ?? 'Flag failed')
      toast.success('Device flagged')
      reloadAll()
    } catch (err) {
      toast.error('Could not flag device', err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const decisions = (d: ReporterDevice) => ({
    mayDecide: canEditProject,
    busy: busy === d.id,
    onFlag: () => setFlagTarget(d.id),
    onUnflag: () => setUnflagTarget(d.id),
    onThisIsMe: () => setTrustTarget(d.id),
    onUntrust: () => void setTrusted(d.id, false),
  })

  const answered = statsQuery.data != null && !devicesQuery.loading && !devicesQuery.error && !eventsQuery.loading
  // Said once, by the status line: no counts, filters or empty lists of nothing (2026-11-19).
  const nothingYet = !projectId || !stats.hasAnyProject && statsQuery.data != null || (answered && stats.trackedDevices === 0 && allDevices.length === 0 && !search && events.length === 0 && !eventFilter)
  // The list already shows what "Review devices" and "Open flagged" would open.
  const listSaysIt = !nothingYet && filter === 'flagged' && !search && (stats.topPriority === 'cross_account' || stats.topPriority === 'flagged')
  const status = (
    <PagePosture
      slots={[
        {
          priority: POSTURE_PRIORITY.status,
          show: !projectId || (statsQuery.data != null && !listSaysIt),
          children: (
            <AntiGamingStatusBanner
              stats={stats}
              onTab={goToSection}
              onRefresh={reloadAll}
              refreshing={devicesQuery.loading || eventsQuery.loading || statsQuery.isValidating}
            />
          ),
        },
      ]}
    />
  )

  const numbers = statsQuery.data ? (
    <div data-dav-anchor="anti-gaming:decide">
      <StatLine
        className="-mx-1.5"
        label="Devices"
        items={[
          { key: 'tracked', label: 'Tracked', value: stats.trackedDevices, detail: "Distinct devices the SDK has seen sending reports. A flat number can mean the SDK isn't installed widely." },
          { key: 'flagged', mark: <StatusGlyph tone={stats.flaggedDevices > 0 ? 'danger' : 'ok'} />, label: 'Flagged', value: stats.flaggedDevices, detail: 'Devices Mushi Mushi or you marked as abusive. Their reports are still saved, but no fix starts for them on its own.' },
          { key: 'cross', label: 'Cross-account', value: stats.crossAccountDevices, detail: 'Devices that sent reports under more than one reporter token in the same window. A shared network can look the same.' },
          { key: 'reports', label: REPORTS_RECEIVED.label, value: stats.totalReports, detail: REPORTS_RECEIVED.meaning },
        ]}
      />
    </div>
  ) : null

  const head = (
    <div className="layout-nested flex shrink-0 flex-col gap-2 border-b border-rule-subtle bg-surface-raised px-4 py-3">
      {status}
      <ReadOnlyLine />
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Input
          placeholder="Search devices…"
          aria-label="Search fingerprint, token, IP or reason"
          title="Search fingerprint, token, IP or reason"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-8 min-w-32 flex-1 text-sm! max-sm:min-h-10"
        />
        <span className="inline-flex items-center gap-1.5">
          <FilterSelect
            label="devices"
            aria-label="Show"
            value={filter === 'flagged' ? 'flagged' : ''}
            options={['flagged']}
            optionLabel={() => 'Flagged'}
            onChange={(e) => setParam('filter', e.currentTarget.value || 'all')}
          />
          <ConfigHelp helpId="anti-gaming.flagged_filter" />
        </span>
        <SegmentedControl<DeviceGroupBy>
          size="sm"
          ariaLabel="Group devices by"
          label="Group"
          value={groupBy}
          options={DEVICE_GROUP_OPTIONS}
          onChange={(next) => {
            setGroupBy(next)
            setFolded(new Set())
          }}
        />
      </div>
    </div>
  )

  const mostReports = Math.max(0, ...devices.map((d) => d.report_count))
  const row = (d: ReporterDevice): ReactNode => {
    if (wide) {
      return (
        <DeviceRow
          key={d.id}
          device={d}
          current={!eventsShown && inHand.rowId === d.id}
          to={withParam(withParam(params, 'tab', null), 'device', d.id).toString()}
          onPick={() => inHand.pick(d.id)}
        />
      )
    }
    const open = expanded === d.id
    return (
      <li key={d.id} className="flex flex-col gap-2 border-b border-rule-subtle px-4 py-3" data-testid="device-row">
        <div className="flex min-w-0 flex-col gap-0.5">
          <DeviceSign device={d} />
          <p className="text-sm font-medium text-fg wrap-break-word">{deviceTitle(d)}</p>
          <p className="text-xs text-fg-secondary">
            {pluralizeWithCount(d.reporter_tokens.length, 'token')} · {pluralizeWithCount(d.ip_addresses.length, 'IP')} · {agoWords(d.updated_at)}
          </p>
          <BarCell value={d.report_count} max={mostReports} text={pluralizeWithCount(d.report_count, 'report')} widthClass="w-24" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Btn
            kind="open"
            glyph="down"
            variant="ghost"
            size="sm"
            onClick={() => setExpanded(open ? null : d.id)}
            aria-expanded={open}
            aria-label={open ? 'Hide device details' : 'Show device details'}
            leadingIcon={open ? <IconChevronUp size={14} /> : <IconEye size={14} />}
          >
            {open ? 'Hide' : 'Details'}
          </Btn>
          <DeviceActions device={d} {...decisions(d)} />
        </div>
        {open ? <DeviceFacts device={d} /> : null}
      </li>
    )
  }

  const listed = devicesQuery.loading && !devicesQuery.data ? (
    <div className="px-4 py-3"><TableSkeleton rows={6} columns={4} showFilters={false} label="Loading devices" /></div>
  ) : devicesQuery.error && !devicesQuery.data ? (
    <div className="layout-nested px-4 py-3"><PageLoadError error={devicesQuery.error} resource="devices" onRetry={devicesQuery.reload} /></div>
  ) : devices.length === 0 ? (
    <div className="layout-nested px-4 py-3">
      {search ? (
        <EmptyLine text="No devices match this search." hint="Try a different fingerprint, token, or IP fragment." />
      ) : filter === 'flagged' ? (
        <EmptyLine text="No flagged devices." hint="Show all devices to see every one that sent a report." />
      ) : (
        <NextStep
          variant="inline"
          requires={['first_report_received']}
          emptyTitle="No tracked devices yet"
          emptyDescription="Devices appear here once a reporter submits at least one report from them."
        />
      )}
    </div>
  ) : (
    deviceGroups.map((g) => {
      const flat = groupBy === 'flat'
      return (
        <PaneGroup
          key={g.key}
          title={flat ? (filter === 'flagged' ? 'Flagged devices' : 'All devices') : g.label}
          count={g.count}
          after={g.sublabel ? <InfoHint content={g.sublabel} /> : search && flat ? <span className="font-normal text-fg-muted">of {allDevices.length} match</span> : null}
          open={!folded.has(g.key)}
          onToggle={flat ? undefined : () => fold(g.key, !folded.has(g.key))}
        >
          <ul aria-label={flat ? 'Devices' : g.label}>{g.devices.map(row)}</ul>
        </PaneGroup>
      )
    })
  )

  const log = eventsQuery.error && !eventsQuery.data ? (
    <PageLoadError error={eventsQuery.error} resource="events" onRetry={eventsQuery.reload} />
  ) : (
    <EventLog events={events} loading={eventsQuery.loading && !eventsQuery.data} type={eventFilter} onType={setEventFilter} />
  )
  const newest = groupEvents(events)[0]

  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col" data-testid="mushi-page-anti-gaming">
      <div className={TOP_LINE_CLASS.panes}>
        <PageHeaderBar
          title="Spam"
          strip={nothingYet ? null : numbers}
          keepTitle
          helpTitle="About Spam"
          helpWhatIsIt="Detects abusive reporters: the same device fingerprint registering many distinct reporter tokens (multi-account), or a single token submitting too many reports in a short window (velocity anomaly). Device fingerprint is derived server-side from IP + User-Agent and supplemented by an SDK-supplied stable hash."
          helpUseCases={[
            'See who may be farming reward points',
            'Identify scripted submission attempts',
            'Find a single misconfigured client that floods the report queue',
          ]}
          helpHowToUse="A flag marks the device and never blocks a report: it is still saved and diagnosed. Unflag a false alarm (a shared office network, a test account). If a flagged client is your own script or test rig, press This is me: it is never flagged again and stops lighting the red dot. Reports sent with your private CLI key are never flagged. Flag a device by hand once you are sure it is abuse. The event log keeps every decision."
        />
      </div>
      <PaneBody
        bodyRef={bodyRef}
        wide={wide}
        instead={nothingYet ? status : null}
        id="anti-gaming"
        listName="device list"
        listRef={inHand.listRef}
        head={head}
        list={
          <>
            {withheld.length > 0 ? (
              <PaneGroup
                title="Withheld tester redemptions"
                count={withheldQuery.data?.count ?? withheld.length}
                after={<InfoHint content="Gift cards the anti-fraud checks paused: over the daily limit, or an anti-fraud flag. Review each one and approve or deny." />}
              >
                <ul aria-label="Withheld tester redemptions">
                  {withheld.map((r) => (
                    <WithheldRedemptionRow key={r.id} redemption={r} onAction={withheldQuery.reload} />
                  ))}
                </ul>
              </PaneGroup>
            ) : null}
            {listed}
            {wide ? null : <div className={`layout-nested ${PANE_PAD}`}>{log}</div>}
          </>
        }
        foot={
          inHand.row ? (
            <PaneFoot
              title="Recent events"
              words={newest ? `${pluralizeWithCount(events.length, 'event')}, newest ${agoWords(newest.last_at)}` : 'None yet'}
              shown={eventsShown}
              onShow={() => setParam('tab', 'events')}
              data-testid="anti-gaming-events-line"
            />
          ) : null
        }
        label={eventsShown ? 'Recent events' : 'The selected device'}
        itemId={eventsShown ? 'events' : inHand.rowId}
        paneTestId="anti-gaming-side-pane"
        pane={eventsShown || !inHand.row ? log : <DevicePane device={inHand.row} gone={inHand.gone} {...decisions(inHand.row)} />}
      />

      {unflagTarget && (
        <ConfirmDialog confirmKind="save"
          title="Unflag this device?"
          body="Its reports will count normally again and it can earn rewards. This also clears its cross-account flag. Only unflag after checking it was a false alarm (shared office network, a test account)."
          confirmLabel="Unflag device"
          tone="danger"
          loading={busy === unflagTarget}
          onConfirm={commitUnflag}
          onCancel={() => setUnflagTarget(null)}
        />
      )}

      {trustTarget && (
        <ConfirmDialog confirmKind="save"
          title="Is this your own client?"
          body={THIS_IS_ME_BODY}
          confirmLabel="This is me"
          loading={busy === trustTarget}
          onConfirm={() => void setTrusted(trustTarget, true)}
          onCancel={() => setTrustTarget(null)}
        />
      )}

      {flagTarget && (
        <PromptDialog confirmKind="destructive"
          title="Flag this device?"
          body="Captured in the audit trail for compliance + future reviewers. Flagged devices stop earning rewards immediately."
          label="Reason"
          defaultValue="Suspicious activity confirmed"
          confirmLabel="Flag device"
          loading={busy === flagTarget}
          validate={(v) => (v.length >= 4 ? null : 'Give a short reason (≥4 chars).')}
          onConfirm={commitFlag}
          onCancel={() => setFlagTarget(null)}
        />
      )}
    </div>
  )
}

/** One device beside its pane: how many reports it sent, why it stands here in full, and when it last sent one. */
function DeviceRow({ device: d, current, to, onPick }: { device: ReporterDevice; current: boolean; to: string; onPick: () => void }) {
  const accounts = d.distinct_user_count > 1 && !d.flagged_as_suspicious && !d.cross_account_flagged ? `${d.distinct_user_count} accounts` : null
  return (
    <li
      aria-current={current || undefined}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('a, button') || window.getSelection?.()?.toString()) return
        onPick()
      }}
      // mushi-mushi-allowlist: the number column is one width, so every reason starts at the same x
      className={`grid cursor-pointer grid-cols-[3.25rem_minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 border-b border-l-2 border-b-rule-subtle py-2 pr-4 pl-3.5 ${current ? 'border-l-accent bg-accent-muted' : 'border-l-transparent forced-colors:border-l-[Canvas] hover:bg-surface-overlay/60'}`}
      data-pane-row={d.id}
      data-testid="device-row"
    >
      <span className="ground-figure text-right leading-6 text-fg" aria-label={pluralizeWithCount(d.report_count, 'report')} title={pluralizeWithCount(d.report_count, 'report')}>{d.report_count}</span>
      <Link
        to={{ search: to }}
        replace
        onClick={(e) => {
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
          e.preventDefault()
          onPick()
        }}
        className="min-w-0 rounded-xs text-sm leading-6 font-semibold text-fg wrap-break-word focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
      >
        {deviceTitle(d)}
      </Link>
      <time dateTime={d.updated_at} title={consoleDate(d.updated_at, { time: true })} aria-label={agoWords(d.updated_at)} className="text-sm leading-6 whitespace-nowrap tabular-nums text-fg-secondary">{shortAge(d.updated_at)}</time>
      <span aria-hidden="true" className="text-right text-xs leading-5 text-fg-secondary">{d.report_count === 1 ? 'report' : 'reports'}</span>
      <span className="col-span-2 flex min-w-0 flex-wrap items-center gap-x-3 text-sm text-fg-secondary">
        <DeviceSign device={d} />
        {accounts ? <span>{accounts}</span> : null}
        <span>{pluralizeWithCount(d.reporter_tokens.length, 'token')}</span>
      </span>
    </li>
  )
}

function EmptyLine({ text, hint }: { text: string; hint: string }) {
  return (
    <p className="text-sm text-fg" data-testid="anti-gaming-empty-line">
      {text} <span className="text-fg-secondary">{hint}</span>
    </p>
  )
}
