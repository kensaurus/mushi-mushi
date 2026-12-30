/**
 * FILE: apps/admin/src/pages/ReleasesPage.tsx
 * PURPOSE: Releases, in the order a person checks them:
 *            1. What is live (DeployTimeline): the newest deploy that worked,
 *               fixes merged but not live yet, then each deploy with its
 *               commit, PR, OK or failed, and the fixes it carried (Live or
 *               Confirmed, each opening its report). From stored deploys only.
 *            2. Release notes: their status, then tabs: Drafts | Published
 *               (each row says how many reporters were told) | New
 *               draft | Batch | App stores, readout at the foot. A release's
 *               panel has five tabs (ReleaseDrawer): Notes, Security, Video,
 *               Stores and People (Plan 025 P4-P6, ADR 0074).
 *          App videos (/releases?view=videos) is the page's second view: the
 *          finished videos of the app, no release needed (AppVideos.tsx).
 *          Lead's walk 2026-12-10: the page led with "Your app is at 0.1.787"
 *          (a bug report five days old) and three seven-month-old test notes,
 *          while batch PRs had shipped all week.
 */

import { NoAppState } from '../components/NoAppState'
import { useState, useCallback, useMemo } from 'react'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { apiErrorText } from '../lib/apiErrorText'
import { useEntitlements } from '../lib/useEntitlements'
import { mayManageActiveOrg } from '../lib/orgPermissions'
import { usePageData } from '../lib/usePageData'
import { listRows } from '../lib/listRows'
import { statsWithProjectPresence } from '../lib/projectPresence'
import { useRealtimeReload } from '../lib/realtime'
import { useToast } from '../lib/toast'
import { usePublishPageContext } from '../lib/pageContext'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { NextStep } from '../components/NextStep'
import { useSetupStatus } from '../lib/useSetupStatus'
import { usePageCopy } from '../lib/copy'
import { resolveReleasesLandingTab } from '../lib/releasesView'
import {
  Card,
  Btn,
  Input,
  ErrorAlert,
  ListRow,
  ListRows,
  PageColumns,
  RelativeTime,
  SegmentedControl,
  PanelGroup,
} from '../components/ui'
import { ReleasesStatusBanner } from '../components/releases/ReleasesStatusBanner'
import { ReleasesSnapshotStrip, releasesFirstStep } from '../components/releases/ReleasesSnapshotStrip'
import { ReleasesProvenanceReadout } from '../components/releases/ReleasesProvenanceReadout'
import { AutoReleaseCard } from '../components/releases/AutoReleaseCard'
import { ReleaseBatchTab } from '../components/releases/ReleaseBatchTab'
import { hasReportersToTell, toldText } from '../components/releases/releaseTold'
import { ReleasesGround } from '../components/ground/places/ReleasesGround'
import { DeployTimeline, useDeployTimeline, type DeployRow } from '../components/releases/DeployTimeline'
import { ReleaseDrawer, type Release } from '../components/releases/ReleaseDrawer'
import { AppVideos } from '../components/releases/AppVideos'
import { AddVideoButton, useConnectLazycow } from '../components/releases/AppVideoActions'
import type { AppVideo } from '../lib/appVideos'
import {
  SignalChip,
} from '../components/report-detail/ReportSurface'
import {
  EMPTY_RELEASES_STATS,
  type ReleasesStats,
  type ReleasesTabId,
} from '../components/releases/ReleasesStatsTypes'
import { IconReleases } from '../components/icons'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { PhoneLead } from '../components/phone/PhoneBar'
import { PageState } from '../components/PageState'
import { TabbedSubNav } from '../components/TabbedSubNav'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { StorePanel } from '../components/portfolio/StorePanel'
import { StoreReviewsPanel } from '../components/portfolio/StoreReviewsPanel'
import { PageLoadError } from '../components/PageLoadError'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'

// No Overview tab: the banner states the posture and the readout sits at the page foot.
const TABS: Array<{ id: ReleasesTabId; label: string; description: string }> = [
  { id: 'drafts', label: 'Drafts', description: 'Edit changelog Markdown, link feedback tickets, then publish to notify credited reporters.' },
  { id: 'published', label: 'Published', description: 'Shipped changelogs with fix counts, contributor credits, and notification stamps.' },
  { id: 'draft', label: 'Draft', description: 'Generate a new AI changelog from fixed reports in a time window.' },
  { id: 'batch', label: 'Next to ship', description: 'The approved fixes that merge together now or next: their review and tests, database changes, and the deploy after them.' },
  { id: 'store', label: 'App stores', description: 'The version in each store and its review state, store listing checks, the pre-submission checklist, and store reviews filed as reports.' },
]

/**
 * A release id from the URL (`?release=`), or null for anything that is not a uuid.
 */
export function releaseIdParam(value: string | null): string | null {
  return value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : null
}

/** The tab named in the URL, or null so the posture picks one. */
function explicitReleasesTab(value: string | null): ReleasesTabId | null {
  if (value === 'drafts' || value === 'published' || value === 'draft' || value === 'batch' || value === 'store') return value
  return null
}

function DraftForm({ onCreated, projectName }: { onCreated: (releaseId: string | null) => void; projectName: string | null }) {
  const [version, setVersion] = useState('')
  const [title, setTitle] = useState('')
  const [windowDays, setWindowDays] = useState(30)
  const [loading, setLoading] = useState(false)
  const toast = useToast()
  const projectId = useActiveProjectId()

  const handleDraft = useCallback(async () => {
    if (!version.trim()) { toast.error('Enter a version number'); return }
    if (!projectId) { toast.error('Pick an app at the top first'); return }
    setLoading(true)
    try {
      const windowEnd = new Date()
      const windowStart = new Date(windowEnd.getTime() - windowDays * 24 * 60 * 60 * 1000)
      const res = await apiFetch<{ release?: { id?: string } }>('/v1/admin/releases/draft', {
        method: 'POST',
        body: JSON.stringify({
          project_id: projectId,
          version,
          title: title || undefined,
          window_start: windowStart.toISOString(),
          window_end: windowEnd.toISOString(),
        }),
      })
      if (!res.ok) {
        toast.error('Could not draft the release', apiErrorText(res.error, 'Try again in a minute.'))
        return
      }
      const madeId = releaseIdParam(res.data?.release?.id ?? null)
      toast.success('Release draft created', madeId ? 'It is open here. Read it, then publish it.' : 'Read it under Drafts, then publish it.')
      setVersion('')
      setTitle('')
      onCreated(madeId)
    } catch {
      toast.error('Could not draft the release', 'Check your connection and try again.')
    } finally {
      setLoading(false)
    }
  }, [version, title, projectId, windowDays, onCreated, toast])

  return (
    // Sized by its own column, not the window: in the Releases side column (30rem) the fields
    // stack; three across only when the card itself is wide (live walk, 2026-12-10).
    <Card className="@container p-4">
      <h2 className="mb-3 text-xs font-semibold text-fg-secondary">Release notes for a new version</h2>
      <div className="flex flex-col gap-4 @2xl:flex-row @2xl:items-end @2xl:justify-between">
        <div className="grid flex-1 grid-cols-1 gap-3 @xl:grid-cols-3">
          <Input label="Version" placeholder="1.2.3" value={version} onChange={(e) => setVersion(e.target.value)} />
          <Input label="Title (optional)" placeholder="Performance update" value={title} onChange={(e) => setTitle(e.target.value)} />
          <Input
            label="Days to look back"
            type="number"
            min={1}
            max={365}
            value={String(windowDays)}
            onChange={(e) => setWindowDays(Math.max(1, parseInt(e.target.value, 10) || 30))}
          />
        </div>
        <div className="flex shrink-0 flex-col gap-1.5 @2xl:items-end">
          <Btn kind="run"
            variant="primary"
            loading={loading}
            onClick={handleDraft}
            leadingIcon={<IconReleases className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Generate draft with AI
          </Btn>
          {/* A sentence, so body text at 14 px (ADR 0147), not a 12 px chip. */}
          <p className="max-w-xs text-xs text-fg-muted @2xl:text-right">
            Scans fixed reports in the last {windowDays} days
            {projectName ? ` for ${projectName}` : ''}, drafts a changelog, and credits reporters.
          </p>
        </div>
      </div>
    </Card>
  )
}

function ReleasesList({
  status,
  releases,
  loading,
  error,
  projectName,
  onReload,
  canEdit,
  hideEmpty = false,
  deploys,
}: {
  status: 'draft' | 'published'
  releases: Release[]
  loading: boolean
  error: string | null
  projectName: string | null
  onReload: () => void
  canEdit: boolean
  /** The status block above is already the empty state with the one Draft button. */
  hideEmpty?: boolean
  deploys?: readonly DeployRow[]
}) {
  const [selected, setSelected] = useState<Release | null>(null)

  if (error) return <ErrorAlert message={error} />
  if (loading) return <PageState><TableSkeleton rows={5} /></PageState>

  if (releases.length === 0) {
    if (hideEmpty) return null
    return (
      <NextStep
        variant="inline"
        requires={['project']}
        emptyTitle={status === 'draft' ? 'No draft releases' : 'No published releases'}
        emptyDescription={
          status === 'draft'
            ? projectName
              ? `No drafts for ${projectName} yet. Write one on the New draft tab.`
              : 'Generate a changelog draft from recent fixed reports.'
            : projectName
              ? `Nothing published for ${projectName} yet. Publish a draft to notify credited reporters.`
              : 'Publish a draft release to see it here.'
        }
        emptyHints={
          status === 'draft'
            ? ['Scans reports marked fixed in the selected window', 'Credits reporters by display name', 'Edit the Markdown before publishing']
            : ['Published releases queue in-app attribution toasts', 'Credits show who helped ship each fix']
        }
      />
    )
  }

  // One line a release (lead, on the owner's delegation, 2026-12-10: the table was cut at its last column
  // in the side column): version · title (whole on hover) · state · fixes and Open at the right. Who
  // was credited and when it changed open with the row.
  return (
    <>
      <ListRows aria-label="Release notes" data-testid="releases-list">
        {releases.map((r) => (
          <ListRow
            key={r.id}
            data-testid="releases-row"
            toggleLabel={`More on v${r.version}`}
            mark={<span className="text-xs font-semibold tabular-nums text-fg">v{r.version}</span>}
            title={<span className="text-sm font-normal text-fg-secondary" title={r.title}>{r.title}</span>}
            sub={
              <>
                {r.published_at ? 'Shipped ' : 'Written '}
                <RelativeTime value={r.published_at ?? r.created_at} />
                {hasReportersToTell(r) ? <span className={`block truncate ${toldText(r).tone === 'warn' ? 'text-warn-foreground' : ''}`}>{toldText(r).text}</span> : null}
              </>
            }
            actions={
              <>
                <SignalChip tone={r.fixed_report_ids.length > 0 ? 'info' : 'neutral'}>
                  {r.fixed_report_ids.length} fix{r.fixed_report_ids.length === 1 ? '' : 'es'}
                </SignalChip>
                <Btn kind="open" size="sm" variant="ghost" onClick={() => setSelected(r)}>
                  Open
                </Btn>
              </>
            }
            detail={
              <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
                <SignalChip tone={r.credited_reporter_ids.length > 0 ? 'ok' : 'neutral'}>
                  {r.credited_reporter_ids.length} credited
                </SignalChip>
                {(r.fulfilled_ticket_ids?.length ?? 0) > 0 && (
                  <span title="Admin feedback credited">
                    <SignalChip tone="ok">+{r.fulfilled_ticket_ids!.length} feedback</SignalChip>
                  </span>
                )}
              </div>
            }
          />
        ))}
      </ListRows>

      {selected && (
        <ReleaseDrawer release={selected} onClose={() => setSelected(null)} onPublished={onReload} canEdit={canEdit} deploys={deploys} />
      )}
    </>
  )
}

/** The tabs whose empty state is the snapshot's "No releases yet" first step. */
export function releasesListTab(tab: ReleasesTabId): boolean {
  return tab === 'drafts' || tab === 'published'
}

/** The page's two views. App videos has its own address and reads none of the release data. */
export function releasesVideosView(params: URLSearchParams): boolean {
  return params.get('view') === 'videos'
}

function ReleasesViews() {
  return (
    <TabbedSubNav
      flush
      ariaLabel="Releases views"
      tabs={[
        { to: '/releases', label: 'Releases', match: (l) => !releasesVideosView(new URLSearchParams(l.search)) },
        { to: '/releases?view=videos', label: 'App videos', match: (l) => releasesVideosView(new URLSearchParams(l.search)) },
      ]}
    />
  )
}

export function ReleasesPage() {
  const [params] = useSearchParams()
  const projectId = useActiveProjectId()
  // Keyed by project: a connect code or an upload never carries over to another app.
  return releasesVideosView(params) ? <AppVideosView key={projectId ?? ''} projectId={projectId} /> : <ReleaseNotesView />
}

function AppVideosView({ projectId }: { projectId: string | null }) {
  const copy = usePageCopy('/releases')
  const { canEditProject, projectRole } = useEntitlements()
  const projectName = useSetupStatus(projectId).activeProject?.project_name ?? null
  const read = usePageData<{ videos: AppVideo[] }>(projectId ? `/v1/admin/projects/${projectId}/videos` : null)
  const lazycow = useConnectLazycow(projectId ?? '', projectName ?? 'App')
  const [, setParams] = useSearchParams()
  // Making a key is for owners and admins; an unknown role is left to the API.
  const canConnect = projectRole === 'owner' || projectRole === 'admin' || (projectRole === null && canEditProject)
  const showAdded = (id: string) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      next.set('video', id)
      return next
    }, { replace: true })
    read.reload()
  }
  usePublishPageContext({
    route: '/releases',
    title: projectName ? `App videos · ${projectName}` : 'App videos',
    about: 'Finished videos of the app, newest first',
  })
  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-app-videos">
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={<ReleasesViews />}
        title={copy?.title ?? 'What went live'}
        projectScope={projectName ?? undefined}
        helpTitle="About App videos"
        helpWhatIsIt="Finished videos of your app. They need no release. Lazycow, a free app that runs on your computer, makes them from your store page."
        helpUseCases={[
          'Watch and download every video of the app in one place',
          'Compare a new take with an earlier one',
        ]}
        helpHowToUse="Connect Lazycow once and its videos arrive here, or add a video file. When a video was made more than once, choose a take beside it: it plays from the same second."
      >
        {projectId && canEditProject ? (
          <>
            {/* The empty view has its own Connect button. */}
            {canConnect && read.data?.videos.length ? (
              <Btn kind="save" glyph="link" size="sm" variant="ghost" onClick={lazycow.connect} loading={lazycow.busy}>Connect Lazycow</Btn>
            ) : null}
            <PhoneLead><AddVideoButton projectId={projectId} appName={projectName ?? ''} onAdded={showAdded} /></PhoneLead>
          </>
        ) : null}
      </PageHeaderBar>
      </div>
      <ReadOnlyLine />
      {projectId ? (
        <AppVideos projectId={projectId} canEdit={canEditProject} read={read} connect={canConnect ? { start: lazycow.connect, busy: lazycow.busy } : null} />
      ) : (
        <NoAppState purpose="see its videos" />
      )}
      {lazycow.dialog}
    </div>
  )
}

function ReleaseNotesView() {
  const copy = usePageCopy('/releases')
  const { canEditProject, projectRole } = useEntitlements()
  const [searchParams, setSearchParams] = useSearchParams()
  const activeProjectId = useActiveProjectId()
  const setup = useSetupStatus(activeProjectId)
  const projectName = setup.activeProject?.project_name ?? null

  const {
    data: statsData,
    loading: statsLoading,
    error: statsError,
    reload: reloadStats,
    lastFetchedAt: statsFetchedAt,
    isValidating: statsValidating,
  } = usePageData<ReleasesStats>('/v1/admin/releases/stats')
  // What is live leads the page: read with the stats, so the page draws once (no layout shift).
  const deploys = useDeployTimeline(Boolean(activeProjectId))
  const stats = statsWithProjectPresence(statsData, EMPTY_RELEASES_STATS)
  // All zeros: the status block is the one empty state with the one Draft button.
  const emptyFirstStep = Boolean(statsData) && releasesFirstStep(stats)
  // Every mode lands on the work tab that matches the posture; the URL wins.
  const postureTab = resolveReleasesLandingTab(stats)
  const askedTab: ReleasesTabId = explicitReleasesTab(searchParams.get('tab')) ?? (postureTab === 'overview' ? 'drafts' : postureTab)
  // A viewer cannot write a draft, so a link to the form opens the drafts.
  const activeTab: ReleasesTabId = askedTab === 'draft' && !canEditProject ? 'drafts' : askedTab

  const listPath = activeProjectId && (activeTab === 'drafts' || activeTab === 'published')
    // With who was told, so each row can say it (credit_summary).
    ? `/v1/admin/releases?limit=100&credits=1`
    : null

  // Drafts and Published filter one list: a tab change between them is not a new read. Keyed on the
  // tab, the list was read twice on every visit (the landing tab moves once the stats arrive).
  const {
    data,
    loading: listLoading,
    error: listError,
    reload: reloadList,
    isValidating: listValidating,
  } = usePageData<Release[]>(listPath, { deps: [activeProjectId] })

  // release_credits has no project_id column: it stays unfiltered (housekeeping P1.10).
  useRealtimeReload(['releases', { table: 'release_credits' }], () => {
    reloadStats()
    reloadList()
  }, { projectId: activeProjectId })

  const allReleases = listRows(data)
  const drafts = allReleases.filter((r) => r.status === 'draft')
  const published = allReleases.filter((r) => r.status === 'published')
  const listReleases = activeTab === 'drafts' ? drafts : published
  // /releases?release=<id> opens that release's drawer (the team's action list links store uploads here).
  const linkedReleaseId = releaseIdParam(searchParams.get('release'))
  const { data: linkedRelease } = usePageData<Release>(linkedReleaseId ? `/v1/admin/releases/${linkedReleaseId}` : null)
  const closeLinkedRelease = useCallback(() => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      next.delete('release')
      return next
    }, { replace: true })
  }, [setSearchParams])

  const setActiveTab = useCallback(
    (tab: ReleasesTabId) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev)
        // Always explicit: with no ?tab= the page shows the posture tab.
        next.set('tab', tab)
        return next
      })
    },
    [setSearchParams],
  )

  const reloadDeploys = deploys.reload
  const reloadAll = useCallback(() => {
    reloadStats()
    reloadList()
    reloadDeploys()
  }, [reloadStats, reloadList, reloadDeploys])

  // The new draft opens where it lives: under Drafts, with its drawer open.
  const showNewDraft = useCallback((releaseId: string | null) => {
    reloadAll()
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      next.set('tab', 'drafts')
      // Without an id, no older release opens in its place.
      if (releaseId) next.set('release', releaseId)
      else next.delete('release')
      return next
    })
  }, [reloadAll, setSearchParams])

  const tabOptions = useMemo(
    () =>
      TABS.filter((t) => canEditProject || t.id !== 'draft').map((t) => ({
        id: t.id,
        label:
          t.id === 'store' || t.id === 'batch'
            ? t.label
            : t.id === 'drafts'
              ? copy?.tabLabels?.drafts ?? t.label
              : t.id === 'published'
                ? copy?.tabLabels?.published ?? t.label
                : copy?.tabLabels?.draft ?? t.label,
        count:
          t.id === 'drafts' && stats.draftCount > 0
            ? stats.draftCount
            : t.id === 'published' && stats.publishedCount > 0
              ? stats.publishedCount
              : undefined,
      })),
    [canEditProject, stats.draftCount, stats.publishedCount, copy?.tabLabels],
  )

  usePublishPageContext({
    route: '/releases',
    title: projectName ? `What went live · ${projectName}` : 'What went live',
    summary: !statsData
      // Not read (yet): nothing is known, and "none" would be a claim.
      ? statsLoading ? 'Loading releases…' : undefined
      : stats.draftCount > 0
        ? `${stats.draftCount} release note${stats.draftCount === 1 ? ' waits' : 's wait'} for you to publish ${stats.draftCount === 1 ? 'it' : 'them'}`
        : stats.publishedCount > 0
          ? `${stats.publishedCount} release note${stats.publishedCount === 1 ? '' : 's'} published`
          : 'No release notes written yet',
    criticalCount: stats.draftCount,
  })

  if ((statsLoading && !statsData) || (deploys.loading && !deploys.data && !deploys.error)) {
    return <PageState><PanelSkeleton label="Loading the releases" inCard={false} /></PageState>
  }

  if (statsError) {
    return (
      <div className={PAGE_CONTENT_STACK}>
        <ReleasesViews />
        <PageLoadError error={statsError} resource="release stats" onRetry={reloadStats} />
      </div>
    )
  }

  // The release notes and the AI draft: beside what is live on a desktop (PageColumns below); the Next to ship
  // and App stores views are wide work of their own and take the full width under it.
  // With none read, the picture is an empty field that says how the first flag gets there; never over a read that failed.
  const seen = deploys.data
  const pictured = Boolean(seen && (seen.deploys.length > 0 || (!seen.live && !seen.noLiveSite && !seen.unread?.length)))
  const notesBeside = activeTab === 'drafts' || activeTab === 'published' || activeTab === 'draft'
  const releaseNotes = (
    <>

    <Card id="release-notes" className="scroll-mt-6">
    <h2 className="section-title">
      Release notes
    </h2>

    <PagePosture
      slots={[
        {
          priority: POSTURE_PRIORITY.status,
          // Empty page: the snapshot below is its one first step (P3). "N fixed
          // bugs ready to ship" is the snapshot's own sentence, and its
          // "Generate draft" was a third button beside "+ Draft" (2026-10-28).
          show:
            stats.topPriority !== 'no_releases' &&
            stats.topPriority !== 'no_fixes' &&
            stats.topPriority !== 'ready_to_draft',
          children: (
            <ReleasesStatusBanner
              stats={stats}
              onTab={setActiveTab}
              onRefresh={reloadAll}
              refreshing={statsValidating}
            />
          ),
        },
        {
          priority: POSTURE_PRIORITY.heroOrSnapshot,
          // With no releases the snapshot is the drafts/published lists' one first step; it is
          // not drawn above the Next to ship, App stores or draft-form tabs, which have their own content.
          // The empty first step renders under the tab bar (below), so Drafts and Published start with the
          // tabs like every other tab (round 3: the layout jumped between tabs).
          show: !emptyFirstStep,
          children: (
            <ReleasesSnapshotStrip
              stats={stats}
              statsFetchedAt={statsFetchedAt}
              statsValidating={statsValidating}
              statLabels={copy?.statLabels}
              mayDraft={canEditProject}
              onDraft={() => setActiveTab('draft')}
            />
          ),
        },
      ]}
    />
    </Card>

    {linkedReleaseId && linkedRelease && linkedRelease.id === linkedReleaseId && (
      <ReleaseDrawer
        release={{ ...linkedRelease, fixed_report_ids: linkedRelease.fixed_report_ids ?? [], credited_reporter_ids: linkedRelease.credited_reporter_ids ?? [] }}
        onClose={closeLinkedRelease}
        openWaitingUpload
        onPublished={reloadAll}
        canEdit={canEditProject}
        deploys={deploys.data?.deploys}
      />
    )}

    <SegmentedControl<ReleasesTabId> appearance="tabs"
    size="sm"
    scrollable
    ariaLabel="Releases sections"
    value={activeTab}
    options={tabOptions}
    onChange={setActiveTab}
  />

    {emptyFirstStep && releasesListTab(activeTab) && (
      <ReleasesSnapshotStrip
        stats={stats}
        statsFetchedAt={statsFetchedAt}
        statsValidating={statsValidating}
        statLabels={copy?.statLabels}
        mayDraft={canEditProject}
        onDraft={() => setActiveTab('draft')}
      />
    )}

    {activeTab === 'draft' && (
      !activeProjectId ? (
        <NoAppState purpose="draft its next release" />
      ) : (
        <DraftForm onCreated={showNewDraft} projectName={projectName} />
      )
    )}

    {(activeTab === 'drafts' || activeTab === 'published') && (
      !activeProjectId ? (
        <NoAppState purpose="see its drafts and published changelogs" />
      ) : (
        <ReleasesList
          status={activeTab === 'drafts' ? 'draft' : 'published'}
          releases={listReleases}
          loading={listLoading}
          error={listError}
          projectName={projectName}
          onReload={reloadAll}
          canEdit={canEditProject}
          hideEmpty={emptyFirstStep}
          deploys={deploys.data?.deploys}
        />
      )
    )}

    {activeTab === 'drafts' && activeProjectId ? <AutoReleaseCard projectId={activeProjectId} canManage={mayManageActiveOrg(projectRole)} /> : null}

    {activeTab === 'batch' ? <ReleaseBatchTab projectId={activeProjectId ?? null} /> : null}

    {activeTab === 'store' && (
      !activeProjectId ? (
        <NoAppState purpose="run its store checks" />
      ) : (
        <>
          <StorePanel projectId={activeProjectId} mayRun={canEditProject} />
          <StoreReviewsPanel projectId={activeProjectId} />
        </>
      )
    )}
    </>
  )

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-releases">
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={<ReleasesViews />}
        title={copy?.title ?? 'What went live'}
        projectScope={stats.projectName ?? projectName ?? undefined}

        helpTitle={copy?.help?.title ?? 'About What went live'}
        helpWhatIsIt={copy?.help?.whatIsIt ?? 'Release drafts scan fixed bug reports from a time window, attribute them to reporters, and write a plain-English changelog using AI.'}
        helpUseCases={copy?.help?.useCases ?? [
          'Auto-generate changelogs linked to the users who reported each fix',
          'Notify credited reporters in the feedback stamp when you publish',
          'Close the feedback loop: users see what their reports fixed',
        ]}
        helpHowToUse={copy?.help?.howToUse ?? 'Summary for posture. Drafts to review pending changelogs. Published for shipped releases. New draft to generate from fixed bugs.'}
      >
        <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={reloadAll} loading={statsValidating || listValidating}>
          Refresh
        </Btn>
        {/* One Draft action per view: the empty snapshot's own button on the lists, none on the draft form itself. */}
        <PhoneLead>
        {canEditProject && activeTab !== 'draft' && !(emptyFirstStep && releasesListTab(activeTab)) && (
          <Btn kind="open" glyph="none" size="sm" variant="primary" className="whitespace-nowrap" onClick={() => setActiveTab('draft')}>
            + Draft
          </Btn>
        )}
        </PhoneLead>
      </PageHeaderBar>
      </div>

      {/* Desktop (2026-12-10, the lead on the owner's delegation): what is live and its deploys in the
          main column; the release notes and the AI draft beside them. The Next to ship and App stores views are
          wide work of their own, so they take the page's full width under what is live. */}
      <ReadOnlyLine />
      {pictured ? <ReleasesGround data={deploys.data!} /> : null}
      <PageColumns asideLabel="Release notes" asideWidth="panel" aside={notesBeside ? <PanelGroup>{releaseNotes}</PanelGroup> : null}>
        {activeProjectId ? <DeployTimeline data={deploys.data} loading={deploys.loading} error={deploys.error} pictured={pictured} /> : null}
        {notesBeside ? null : <PanelGroup>{releaseNotes}</PanelGroup>}
      </PageColumns>

      {stats.projectId ? (
        <ReleasesProvenanceReadout stats={stats} fetchedAt={statsFetchedAt} validating={statsValidating} />
      ) : null}
    </div>
  )
}
