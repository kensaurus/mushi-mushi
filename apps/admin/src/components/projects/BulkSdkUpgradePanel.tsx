/**
 * FILE: apps/admin/src/components/projects/BulkSdkUpgradePanel.tsx
 * PURPOSE: One-click "Update all apps" — fan out the existing per-project
 *          "Create Upgrade PR" flow across every GitHub-connected app so the
 *          operator never has to switch the active app and click N times.
 *          Since 2026-11-18 (round 2) it lives inside "What needs you, per app"
 *          (ProjectNextStepsPanel): each row's SDK cell is a `SdkUpgradeCell`
 *          (version + Open PR) and the bulk buttons sit in the table header
 *          (`BulkUpgradeToolbar`); a second card repeated every version pair.
 *
 * WHY: Every other upgrade affordance (ConnectPage UpdateCenter, the
 *      SdkUpgradeCTA on the projects list, the DashboardPage banner) is bound to
 *      a single active/selected project. Upgrading a whole workspace meant
 *      Switch → Create Upgrade PR → wait, repeated once per repo. This panel
 *      gives an aggregate view ("which repos are behind") plus a single button
 *      that enqueues an upgrade PR for all eligible repos at once.
 *
 * DESIGN: Each cell mounts the existing `useSdkUpgrade(projectId)` hook, so it
 *      reuses the fully-tested enqueue → SSE → poll → resume machinery and the
 *      already-deployed `POST /v1/admin/projects/:pid/sdk-upgrade` endpoint —
 *      no new backend surface, no new migration, no edge-function deploy. The
 *      "Open PRs" button bumps a `runToken`; each eligible cell fires its own
 *      `createUpgradePr()` when the token changes. POST dedupe: in-flight jobs
 *      return 409; open upgrade PRs return 200 reused (no new branch); use
 *      `refreshUpgradePr()` to update an existing PR branch.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { Btn, Tooltip, MetricTooltipContent, Badge } from '../ui'
import { ConfirmDialog } from '../ConfirmDialog'
import { CHIP_TONE } from '../../lib/chipTone'
import {
  IconBolt,
  IconCheck,
  IconExternalLink,
  IconInfo,
  IconRefresh,
} from '../icons'
import { useSdkUpgrade, type BumpEntry, type SdkUpgradeStatus } from '../../lib/useSdkUpgrade'
import { compareSemver, resolveSdkDisplay } from '../../lib/sdkVersionCompare'
import {
  buildFreshnessTooltip,
  buildPanelLegendTooltip,
  buildPrJobTooltip,
  buildReleaseStatusTooltip,
  catalogPrSignalsConflict,
  freshnessChipLabel,
  liveBehindRepoLine,
  prJobChipLabel,
} from '../../lib/bulkSdkUpgradeTooltips'
import type { SdkStatus } from '../SdkVersionBadge'
import { StatusGlyph, type SignalTone } from '../signal/StatusGlyph'
import { useLockfileHelper } from '../../lib/useLockfileHelper'

export interface BulkUpgradeProject {
  id: string
  name: string
  slug: string
  sdk_package?: string | null
  sdk_version?: string | null
  sdk_latest_version?: string | null
  sdk_status?: SdkStatus
  sdk_observation_source?: string | null
  /** True when a GitHub repo is connected (upgrade PRs require it). */
  hasRepo: boolean
}

const IN_FLIGHT: SdkUpgradeStatus[] = ['queueing', 'queued', 'running', 'awaiting_lockfile']

/**
 * The catalog says this app already runs the latest SDK: no row button, and not counted in
 * "Open PRs (N)". Both read this one source, so the header count matches the rows marked
 * behind (fresh-eyes review 2026-11-18: "Open PRs (9)" beside 7 apps behind).
 * @internal Exported for tests only.
 */
function catalogUpToDate(project: Pick<BulkUpgradeProject, 'sdk_version' | 'sdk_latest_version' | 'sdk_status'>): boolean {
  return (
    resolveSdkDisplay({
      observedVersion: project.sdk_version ?? null,
      latestVersion: project.sdk_latest_version ?? null,
      backendStatus: project.sdk_status,
      deprecated: project.sdk_status === 'deprecated',
    }).kind === 'up-to-date'
  )
}

/**
 * A finished job that did not bump this project's SDK to the latest release: it
 * belongs to an older version. Every row kept its October job and showed
 * "PR ready · Deploying…" with only Refresh PR, so a newer SDK (0.24.7, the
 * lost-reports fix) could not be opened from here (2026-11-16).
 * @internal Exported for tests only.
 */
export function upgradeJobSuperseded(
  plan: Array<{ package: string; to: string }> | undefined,
  project: Pick<BulkUpgradeProject, 'sdk_package' | 'sdk_latest_version'>,
): boolean {
  const latest = project.sdk_latest_version
  if (!latest || !plan?.length) return false
  const mine = plan.find((b) => b.package === project.sdk_package)
  // A bump of the `mushi-mushi` package ships the scoped SDK's code too (ADR
  // 0060). Reading it as "superseded" put Open PR back on a row whose PR had
  // just opened, counted it in "Open PRs (1)" and synced it anyway (P10). It
  // is versioned with core / web / react (same major.minor, its own patch), so
  // it is superseded only once their latest moves to a newer minor: a merged
  // 1.40.1 bump kept "Merged · Deploying…" and no Open PR for 1.41.0.
  if (!mine) {
    const umbrella = plan.find((b) => b.package === 'mushi-mushi')
    if (!umbrella) return true
    const minor = (v: string) => v.split('.').slice(0, 2).concat('0').join('.')
    return compareSemver(minor(umbrella.to), minor(latest)) < 0
  }
  return mine.to !== latest
}

/**
 * The upgrade PR's state on GitHub, from the job row or the last sync.
 */
function upgradePrOutcome(state: { prState?: string; mergedAt?: string }): 'merged' | 'closed' | 'open' {
  if (state.prState === 'merged' || state.mergedAt) return 'merged'
  if (state.prState === 'closed') return 'closed'
  return 'open'
}

// ---------------------------------------------------------------------------
// Per-row live status pill (mirrors ConnectPage UpgradeStatusIndicator).
// ---------------------------------------------------------------------------
function RowStatus({
  status,
  prUrl,
  error,
  plan,
  releaseStatus,
  prOutcome,
  project,
}: {
  status: SdkUpgradeStatus
  prUrl?: string
  error?: string
  plan?: BumpEntry[]
  releaseStatus?: string
  prOutcome: 'merged' | 'closed' | 'open'
  project: BulkUpgradeProject
}) {
  const tooltip = buildPrJobTooltip({ status, prUrl, error, plan, releaseStatus, prOutcome, project })
  const label = prJobChipLabel(status, prOutcome)
  const spinner = (
    <span
      className="inline-block h-3 w-3 shrink-0 rounded-full border-2 border-current/30 border-t-current motion-safe:animate-spin"
      aria-hidden
    />
  )

  const wrap = (node: React.ReactNode, ariaLive: 'polite' | 'assertive' = 'polite') => (
    <Tooltip content={<MetricTooltipContent data={tooltip} />} side="top" nowrap={false} portal>
      <span role="status" aria-live={ariaLive} className="cursor-help inline-flex">
        {node}
      </span>
    </Tooltip>
  )

  if (status === 'queueing' || status === 'queued') {
    return wrap(
      <span className="inline-flex items-center gap-1.5 rounded-full bg-surface-overlay px-2.5 py-0.5 text-2xs text-fg-muted border border-edge-subtle">
        {spinner} {label}
      </span>,
    )
  }
  if (status === 'running' || status === 'awaiting_lockfile') {
    return wrap(
      <Badge tone="info">
        {spinner} {label}
      </Badge>,
    )
  }
  if (status === 'completed' && prUrl && prOutcome === 'closed') {
    return wrap(
      <a
        href={prUrl}
        target="_blank"
        rel="noopener noreferrer"
        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-2xs font-medium transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${CHIP_TONE.neutral}`}
      >
        {label}
        <IconExternalLink className="h-3.5 w-3.5 opacity-60" aria-hidden />
      </a>,
    )
  }
  if (status === 'completed' && prUrl) {
    return wrap(
      <a
        href={prUrl}
        target="_blank"
        rel="noopener noreferrer"
        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-2xs font-medium hover:bg-ok-muted/40 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${CHIP_TONE.ok}`}
      >
        <IconCheck className="h-3.5 w-3.5" aria-hidden /> {label}
        <IconExternalLink className="h-3.5 w-3.5 opacity-60" aria-hidden />
      </a>,
    )
  }
  if (status === 'completed_no_pr') {
    return wrap(
      <Badge tone="info" icon={<IconCheck className="h-3.5 w-3.5" aria-hidden />}>
        {label}
      </Badge>,
    )
  }
  if (status === 'failed') {
    return wrap(
      <Badge tone="danger">
        {label}
      </Badge>,
      'assertive',
    )
  }
  return null
}

// ---------------------------------------------------------------------------
// Release status pill shown in the cockpit section after a PR is opened.
// ---------------------------------------------------------------------------
const RELEASE_STATUS_LABELS: Record<string, string> = {
  pr_opened: 'Awaiting CI',
  blocked: 'CI blocked',
  ready_to_merge: 'Ready to merge',
  merging: 'Merging…',
  merged: 'Merged',
  deploying: 'Deploying…',
  deployed: 'Deployed',
  verified: 'Verified',
  failed: 'Release failed',
}
const RELEASE_STATUS_COLORS: Record<string, string> = {
  pr_opened: CHIP_TONE.info,
  blocked: CHIP_TONE.danger,
  ready_to_merge: CHIP_TONE.ok,
  merging: CHIP_TONE.info,
  merged: CHIP_TONE.ok,
  deploying: CHIP_TONE.info,
  deployed: CHIP_TONE.ok,
  verified: CHIP_TONE.ok,
  failed: CHIP_TONE.danger,
}

function ReleaseStatusPill({
  releaseStatus,
  checkRunConclusion,
  deployUrl,
  prUrl,
}: {
  releaseStatus: string | undefined
  checkRunConclusion?: string
  deployUrl?: string
  prUrl?: string
}) {
  if (!releaseStatus) return null
  const label = RELEASE_STATUS_LABELS[releaseStatus] ?? releaseStatus
  const color = RELEASE_STATUS_COLORS[releaseStatus] ?? CHIP_TONE.neutral
  return (
    <Tooltip
      content={
        <MetricTooltipContent
          data={buildReleaseStatusTooltip(releaseStatus, { checkRunConclusion, deployUrl, prUrl })}
        />
      }
      side="top"
      nowrap={false}
      portal
    >
      <span className={`inline-flex cursor-help items-center gap-1 rounded-sm px-2 py-px text-2xs font-medium ${color}`}>
        {label}
      </span>
    </Tooltip>
  )
}

interface RowReleaseMeta {
  releaseStatus?: string
  jobId?: string
  checkRunConclusion?: string
  deployUrl?: string
  prUrl?: string
}

// ---------------------------------------------------------------------------
// The SDK version, with its catalog-freshness details on hover or focus.
// ---------------------------------------------------------------------------
function VersionText({ project, upgradeStatus }: { project: BulkUpgradeProject; upgradeStatus?: SdkUpgradeStatus }) {
  const resolution = resolveSdkDisplay({
    observedVersion: project.sdk_version ?? null,
    latestVersion: project.sdk_latest_version ?? null,
    backendStatus: project.sdk_status,
    deprecated: project.sdk_status === 'deprecated',
  })
  const tone: SignalTone =
    resolution.kind === 'deprecated'
      ? 'danger'
      : resolution.kind === 'upgrade-available'
        ? 'warn'
        : resolution.kind === 'up-to-date'
          ? 'ok'
          : resolution.kind === 'catalog-ahead'
            ? 'info'
            : 'off'
  const { text } = freshnessChipLabel(project)
  return (
    <Tooltip content={<MetricTooltipContent data={buildFreshnessTooltip(project, upgradeStatus)} />} side="top" nowrap={false} portal>
      <span
        // Focusable, so a tap (or Tab) opens the details too: the tooltip opens on hover and focus.
        tabIndex={0}
        className="inline-flex cursor-help items-center gap-1.5 rounded-sm text-sm whitespace-nowrap text-fg tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        aria-label={`SDK ${project.sdk_version ?? 'unknown'}. Catalog freshness: ${text}`}
        data-testid={`project-needs-sdk-${project.id}`}
      >
        <StatusGlyph tone={tone} />
        {resolution.upgradeTarget && project.sdk_version ? `${project.sdk_version} → ${resolution.upgradeTarget}` : project.sdk_version}
      </span>
    </Tooltip>
  )
}

// ---------------------------------------------------------------------------
// An open upgrade PR without the lockfile workflow fails a frozen install: one
// click opens the PR that adds the workflow (ADR 0108). Nothing shows when the
// repo already has it.
// ---------------------------------------------------------------------------
function LockfileRowAction({ project }: { project: BulkUpgradeProject }) {
  const { ui, open } = useLockfileHelper(project.id, { check: true })
  if (ui.kind === 'missing' || ui.kind === 'opening') {
    return (
      <Tooltip
        content="Upgrade PRs change package.json only, so CI installs the old lockfile. This opens a PR that adds the lockfile workflow; after you merge it, upgrade PRs arrive with their lockfile."
        side="top"
        nowrap={false}
      >
        <Btn kind="send"
          size="sm"
          variant="ghost"
          onClick={() => void open()}
          loading={ui.kind === 'opening'}
          disabled={ui.kind === 'opening'}
          aria-label={`Add the lockfile workflow to ${project.name}`}
          className="whitespace-nowrap"
        >
          Add lockfile workflow
        </Btn>
      </Tooltip>
    )
  }
  if (ui.kind === 'pr') {
    return (
      <a href={ui.prUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-2xs text-fg-muted underline hover:text-fg">
        Lockfile workflow PR #{ui.prNumber}
        <IconExternalLink className="h-3 w-3 opacity-60" aria-hidden />
      </a>
    )
  }
  if (ui.kind === 'error') {
    return (
      <span className="text-2xs text-danger-foreground" role="status">
        {ui.message}
      </span>
    )
  }
  return null
}

// ---------------------------------------------------------------------------
// One app's SDK cell in "What needs you, per app". Mounts the per-project
// upgrade hook, so the version and its Open PR live in one place (2026-11-18
// round 2: the same version pairs sat in a second card below the table).
// ---------------------------------------------------------------------------
export function SdkUpgradeCell({ project, bulk }: { project: BulkUpgradeProject; bulk: BulkSdkUpgrade }) {
  const { runToken, syncToken, mergeToken, onStatus, onReleaseMeta } = bulk
  const { state, createUpgradePr, refreshUpgradePr, mergePr, syncStatus } = useSdkUpgrade(project.id)
  const lastRunToken = useRef(0)
  const lastSyncToken = useRef(0)
  const lastMergeToken = useRef(0)

  const superseded = state.status === 'completed' && upgradeJobSuperseded(state.plan, project)
  const upToDate = catalogUpToDate(project)
  const prOutcome = upgradePrOutcome(state)
  // Closed without merging: the PR is gone, so the row can open a new one.
  const prClosed = state.status === 'completed' && prOutcome === 'closed'

  // Report status up so the toolbar can summarise progress. A superseded
  // job, or a PR closed unmerged, counts as not started, so "Open PRs (N)" includes the row.
  useEffect(() => {
    onStatus(project.id, superseded || prClosed ? 'idle' : state.status)
  }, [project.id, state.status, onStatus, superseded, prClosed])

  // Report release metadata for the toolbar's Refresh all / Merge all ready.
  useEffect(() => {
    if (state.status === 'completed' && state.prUrl && state.jobId && !superseded) {
      onReleaseMeta(project.id, {
        releaseStatus: state.releaseStatus,
        jobId: state.jobId,
        checkRunConclusion: state.checkRunConclusion,
        deployUrl: state.deployUrl,
        prUrl: state.prUrl,
      })
      return
    }
    onReleaseMeta(project.id, null)
  }, [
    project.id,
    state.status,
    state.prUrl,
    state.jobId,
    state.releaseStatus,
    state.checkRunConclusion,
    state.deployUrl,
    onReleaseMeta,
    superseded,
  ])

  // Fire when "Open PRs" bumps the shared runToken — skip rows that already
  // have an open PR (completed) so a bulk update cannot stack duplicates.
  useEffect(() => {
    if (runToken === 0 || runToken === lastRunToken.current) return
    lastRunToken.current = runToken
    if (state.status === 'completed' && state.prUrl && !superseded && !prClosed) return
    if (state.status !== 'idle' && state.status !== 'failed' && !superseded && !prClosed) return
    if (upToDate) return
    void createUpgradePr()
  }, [runToken, state.status, state.prUrl, createUpgradePr, superseded, prClosed, upToDate])

  // Toolbar Refresh all — sync CI / deploy for every open PR row.
  useEffect(() => {
    if (syncToken === 0 || syncToken === lastSyncToken.current) return
    lastSyncToken.current = syncToken
    // Not a superseded job (an older version's PR) nor a PR closed unmerged: nothing left to follow.
    if (state.status !== 'completed' || !state.jobId || superseded || prClosed) return
    void syncStatus(state.jobId)
  }, [syncToken, state.status, state.jobId, syncStatus, superseded, prClosed])

  // Toolbar Merge all ready — only rows with green CI.
  useEffect(() => {
    if (mergeToken === 0 || mergeToken === lastMergeToken.current) return
    lastMergeToken.current = mergeToken
    if (state.releaseStatus !== 'ready_to_merge' || !state.jobId) return
    void mergePr(state.jobId)
  }, [mergeToken, state.releaseStatus, state.jobId, mergePr])

  const inFlight = IN_FLIGHT.includes(state.status)
  const openPrWord = inFlight ? 'Opening…' : state.status === 'failed' ? 'Retry PR' : 'Open PR'
  const signalConflict = catalogPrSignalsConflict(project, state.status)
  const hasOpenPr = state.status === 'completed' && Boolean(state.prUrl) && !superseded && prOutcome === 'open'
  const showOpenAction =
    inFlight || ((state.status === 'idle' || state.status === 'failed' || superseded || prClosed) && !upToDate)
  // Refresh PR re-runs the bump on the PR's branch: only while the PR is open (P12).
  const showRefreshAction = hasOpenPr && !inFlight
  // After a merge the chip already says Merged; the pill adds only what follows (deploying, deployed).
  const showReleasePill =
    state.status === 'completed' && Boolean(state.prUrl) && Boolean(state.releaseStatus) && !superseded && !prClosed &&
    !(prOutcome === 'merged' && (state.releaseStatus === 'merged' || state.releaseStatus === 'merging'))

  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <VersionText project={project} upgradeStatus={state.status} />
        {state.status !== 'idle' && !superseded && (
          <RowStatus
            status={state.status}
            prUrl={state.prUrl}
            error={state.error}
            plan={state.plan}
            releaseStatus={state.releaseStatus}
            prOutcome={prOutcome}
            project={project}
          />
        )}
        {showReleasePill && state.releaseStatus && (
          <ReleaseStatusPill
            releaseStatus={state.releaseStatus}
            checkRunConclusion={state.checkRunConclusion}
            deployUrl={state.deployUrl}
            prUrl={state.prUrl}
          />
        )}
        {showOpenAction && (
          <Btn kind="send"
            size="sm"
            variant="ghost"
            onClick={() => void createUpgradePr()}
            disabled={inFlight}
            leadingIcon={state.status === 'failed' ? <IconRefresh className="h-3.5 w-3.5" aria-hidden /> : <IconBolt className="h-3.5 w-3.5" aria-hidden />}
            // The name starts with the words on the button (WCAG 2.5.3): "Open SDK bump PR for …"
            // did not hold "Open PR" (Screens run 20261212-061113-ffvp).
            aria-label={`${openPrWord}: SDK bump for ${project.name}`}
            className="whitespace-nowrap max-sm:ml-auto"
          >
            {openPrWord}
          </Btn>
        )}
        {hasOpenPr && <LockfileRowAction project={project} />}
        {showRefreshAction && (
          <Btn kind="bring" glyph="refresh"
            size="sm"
            variant="ghost"
            onClick={() => void refreshUpgradePr()}
            leadingIcon={<IconRefresh className="h-3.5 w-3.5" aria-hidden />}
            aria-label={`Refresh existing upgrade PR for ${project.name}`}
            className="whitespace-nowrap"
          >
            Refresh PR
          </Btn>
        )}
      </span>
      {signalConflict && (
        <Tooltip content={<MetricTooltipContent data={buildFreshnessTooltip(project, state.status)} />} side="bottom" nowrap={false} portal>
          <span className="cursor-help text-2xs leading-snug text-fg-muted" data-testid={`sdk-live-behind-${project.id}`}>
            {liveBehindRepoLine(project)}
          </span>
        </Tooltip>
      )}
      {/* The chip's hint held the reason, and a phone has no pointer to open it. */}
      {state.status === 'failed' && state.error && !superseded && (
        <span className="text-xs text-fg-secondary" data-testid={`sdk-pr-failed-${project.id}`}>
          {state.error}
        </span>
      )}
      {state.syncError && (
        <span className="text-2xs text-danger-foreground" role="status">
          {state.syncError}
        </span>
      )}
    </span>
  )
}

// ---------------------------------------------------------------------------
// Shared state for the cells and the toolbar.
// ---------------------------------------------------------------------------
export interface BulkSdkUpgrade {
  /** Apps an upgrade PR can be opened for (a GitHub repo is connected). */
  eligible: BulkUpgradeProject[]
  runToken: number
  syncToken: number
  mergeToken: number
  onStatus: (id: string, status: SdkUpgradeStatus) => void
  onReleaseMeta: (id: string, meta: RowReleaseMeta | null) => void
  statusMap: Record<string, SdkUpgradeStatus>
  releaseMetaMap: Record<string, RowReleaseMeta>
  openAll: () => void
  syncAll: () => void
  mergeAllReady: () => void
}

export function useBulkSdkUpgrade(eligible: BulkUpgradeProject[]): BulkSdkUpgrade {
  const [runToken, setRunToken] = useState(0)
  const [syncToken, setSyncToken] = useState(0)
  const [mergeToken, setMergeToken] = useState(0)
  const [statusMap, setStatusMap] = useState<Record<string, SdkUpgradeStatus>>({})
  const [releaseMetaMap, setReleaseMetaMap] = useState<Record<string, RowReleaseMeta>>({})

  const onStatus = useCallback((id: string, status: SdkUpgradeStatus) => {
    setStatusMap((prev) => (prev[id] === status ? prev : { ...prev, [id]: status }))
  }, [])

  const onReleaseMeta = useCallback((id: string, meta: RowReleaseMeta | null) => {
    setReleaseMetaMap((prev) => {
      if (!meta) {
        if (!(id in prev)) return prev
        const { [id]: _removed, ...rest } = prev
        return rest
      }
      const cur = prev[id]
      if (
        cur?.releaseStatus === meta.releaseStatus &&
        cur?.jobId === meta.jobId &&
        cur?.checkRunConclusion === meta.checkRunConclusion &&
        cur?.deployUrl === meta.deployUrl
      ) {
        return prev
      }
      return { ...prev, [id]: meta }
    })
  }, [])

  return {
    eligible,
    runToken,
    syncToken,
    mergeToken,
    onStatus,
    onReleaseMeta,
    statusMap,
    releaseMetaMap,
    openAll: () => setRunToken((t) => t + 1),
    syncAll: () => setSyncToken((t) => t + 1),
    mergeAllReady: () => setMergeToken((t) => t + 1),
  }
}

// ---------------------------------------------------------------------------
// The bulk actions, in the table's header: Open PRs (N), Refresh all, Merge all ready.
// ---------------------------------------------------------------------------
const RELEASE_SETTLED = new Set(['merged', 'deployed', 'failed'])

export function BulkUpgradeToolbar({ bulk }: { bulk: BulkSdkUpgrade }) {
  const { eligible, statusMap, releaseMetaMap } = bulk
  // Both bulk actions write to GitHub (open PRs; squash-merge PRs). Each asks
  // first and lists every repo it will touch (QA bug 32).
  const [confirmBulk, setConfirmBulk] = useState<'merge' | 'open' | null>(null)

  const statuses = Object.values(statusMap)
  const anyInFlight = statuses.some((s) => IN_FLIGHT.includes(s))
  // Rows whose PR is merged and settled (or failed) have nothing left to pull from GitHub.
  const prCount = Object.entries(statusMap).filter(([id, s]) => s === 'completed' && !RELEASE_SETTLED.has(releaseMetaMap[id]?.releaseStatus ?? '')).length
  const failedCount = statuses.filter((s) => s === 'failed').length
  const readyToMergeCount = Object.values(releaseMetaMap).filter((m) => m.releaseStatus === 'ready_to_merge').length

  // Rows still worth bulk-opening: never run, idle, or failed — not rows that
  // already have an open PR (completed) or are up to date (completed_no_pr).
  const pendingRows = eligible.filter((p) => {
    if (catalogUpToDate(p)) return false
    const s = statusMap[p.id]
    return !s || s === 'idle' || s === 'failed'
  })
  const pendingCount = pendingRows.length
  const nothingToDo = statuses.length > 0 && !anyInFlight && pendingCount === 0
  const readyRows = eligible.filter((p) => releaseMetaMap[p.id]?.releaseStatus === 'ready_to_merge')

  if (eligible.length === 0) return null

  return (
    <div className="flex flex-wrap items-center justify-end gap-2" data-testid="bulk-upgrade-toolbar">
      <Tooltip content={<MetricTooltipContent data={buildPanelLegendTooltip()} />} side="bottom" nowrap={false} portal>
        <button
          type="button"
          className="inline-flex cursor-help items-center rounded-sm text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          aria-label="How catalog freshness and upgrade PRs relate"
        >
          <IconInfo className="h-3.5 w-3.5" aria-hidden />
        </button>
      </Tooltip>
      {failedCount > 0 && (
        <Badge tone="danger" role="status">
          {failedCount} PR{failedCount === 1 ? '' : 's'} failed
        </Badge>
      )}
      {prCount > 0 && (
        <Tooltip content={`Pull the latest CI and deploy status from GitHub for the ${prCount} open bump PR${prCount === 1 ? '' : 's'}.`} side="top">
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={bulk.syncAll} leadingIcon={<IconRefresh className="h-3.5 w-3.5" aria-hidden />} aria-label="Refresh CI and deploy status for all open PRs">
            Refresh all ({prCount})
          </Btn>
        </Tooltip>
      )}
      {readyToMergeCount > 0 && (
        <Tooltip content={`Squash-merge ${readyToMergeCount} PR${readyToMergeCount === 1 ? '' : 's'} that passed CI.`} side="top">
          <Btn kind="send" glyph="merge"
            size="sm"
            variant="ghost"
            onClick={() => setConfirmBulk('merge')}
            leadingIcon={<IconCheck className="h-3.5 w-3.5" aria-hidden />}
            aria-label={`Merge ${readyToMergeCount} PRs that passed CI`}
          >
            Merge all ready ({readyToMergeCount})
          </Btn>
        </Tooltip>
      )}
      {nothingToDo && !anyInFlight ? (
        // Nothing to do is a fact, not a disabled primary button (ADR 0099; consistency pass 2026-12-06:
        // every app row showed a solid, greyed "Nothing to open").
        <span className="inline-flex items-center gap-1 text-xs text-fg-muted" data-testid="bulk-sdk-nothing-to-open">
          <IconCheck className="h-3.5 w-3.5" aria-hidden />
          Every connected repo has its update PR or needs none.
        </span>
      ) : (
      <Tooltip
        content={
          anyInFlight
            ? 'Opening bump PRs on GitHub…'
            : `Open a draft bump PR on ${pendingCount} connected repo${pendingCount === 1 ? '' : 's'}.`
        }
        side="top"
      >
        <Btn kind="send"
          size="sm"
          // The page's one filled button is "See what is stuck" (ProjectsPage); both stood filled (walk of 2026-12-27).
          variant="ghost"
          loading={anyInFlight}
          disabled={anyInFlight}
          onClick={() => setConfirmBulk('open')}
          leadingIcon={<IconBolt className="h-3.5 w-3.5" aria-hidden />}
        >
          {anyInFlight ? 'Opening PRs…' : `Open PRs (${pendingCount})`}
        </Btn>
      </Tooltip>
      )}

      {confirmBulk === 'merge' && (
        <ConfirmDialog confirmKind="send"
          title={`Merge ${readyRows.length} upgrade PR${readyRows.length === 1 ? '' : 's'} on GitHub?`}
          body="Each PR below passed CI and is squash-merged into its repo's default branch. A merge cannot be undone from Mushi Mushi."
          details={<BulkRepoList projects={readyRows} meta={releaseMetaMap} />}
          confirmLabel={`Merge ${readyRows.length}`}
          tone="danger"
          onCancel={() => setConfirmBulk(null)}
          onConfirm={() => {
            setConfirmBulk(null)
            bulk.mergeAllReady()
          }}
        />
      )}

      {confirmBulk === 'open' && (
        <ConfirmDialog confirmKind="send"
          title={`Open ${pendingRows.length} upgrade PR${pendingRows.length === 1 ? '' : 's'} on GitHub?`}
          body="Mushi Mushi pushes a branch that bumps the SDK in each repo below and opens a PR for you to review. Nothing merges until you merge it."
          details={<BulkRepoList projects={pendingRows} meta={releaseMetaMap} />}
          confirmLabel={`Open ${pendingRows.length} PR${pendingRows.length === 1 ? '' : 's'}`}
          onCancel={() => setConfirmBulk(null)}
          onConfirm={() => {
            setConfirmBulk(null)
            bulk.openAll()
          }}
        />
      )}
    </div>
  )
}

/** The repos (and PR links) a bulk action will touch, shown in its confirm. */
function BulkRepoList({
  projects,
  meta,
}: {
  projects: BulkUpgradeProject[]
  meta: Record<string, RowReleaseMeta>
}) {
  return (
    <ul className="list-disc space-y-0.5 pl-4" data-testid="bulk-upgrade-confirm-list">
      {projects.map((p) => (
        <li key={p.id}>
          <span className="font-medium text-fg">{p.name}</span>
          {meta[p.id]?.prUrl ? (
            <>
              {' '}
              <a href={meta[p.id]!.prUrl} target="_blank" rel="noopener noreferrer" className="underline">
                {prLabel(meta[p.id]!.prUrl!)}
              </a>
            </>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

function prLabel(url: string): string {
  const m = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url)
  return m ? `${m[1]}#${m[2]}` : 'PR'
}
