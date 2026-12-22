/**
 * FILE: apps/admin/src/pages/ReleasesPage.tsx
 * PURPOSE: Releases, in the order a person checks them:
 *            1. What is live (DeployTimeline): the newest deploy that worked,
 *               fixes merged but not live yet, then each deploy with its
 *               commit, PR, OK or failed, and the fixes it carried (Live or
 *               Confirmed, each opening its report). From stored deploys only.
 *            2. Release notes: their status, the latest notes with how many
 *               reporters were told, then tabs: Drafts | Published | New
 *               draft | Batch | App stores, readout at the foot. A release's
 *               drawer ends with "Ship it": its Security proof and its release
 *               kit, with store uploads as approval requests (Plan 025 P4-P6,
 *               ADR 0074).
 *          App videos (/releases?view=videos) is the page's second view: the
 *          finished videos of the app, no release needed (AppVideos.tsx).
 *          Lead's walk 2026-12-10: the page led with "Your app is at 0.1.787"
 *          (a bug report five days old) and three seven-month-old test notes,
 *          while batch PRs had shipped all week.
 */

import { NoAppState } from '../components/NoAppState'
import { useState, useCallback, useEffect, useMemo } from 'react'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { Link, useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { apiErrorText } from '../lib/apiErrorText'
import { publishReleaseRequest } from '../lib/releasePublish'
import { useEntitlements } from '../lib/useEntitlements'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { usePageData } from '../lib/usePageData'
import { statsWithProjectPresence } from '../lib/projectPresence'
import { useRealtimeReload } from '../lib/realtime'
import { useToast } from '../lib/toast'
import { usePublishPageContext } from '../lib/pageContext'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { NextStep } from '../components/NextStep'
import { useSetupStatus } from '../lib/useSetupStatus'
import { usePageCopy } from '../lib/copy'
import { resolveReleasesLandingTab } from '../lib/releasesView'
import { pluralizeWithCount } from '../lib/format'
import {
  Card,
  Badge,
  Btn,
  Input,
  ErrorAlert,
  ListRow,
  ListRows,
  PageColumns,
  RelativeTime,
  SegmentedControl,
} from '../components/ui'
import { ReleasesStatusBanner } from '../components/releases/ReleasesStatusBanner'
import { ReleasesSnapshotStrip, releasesFirstStep } from '../components/releases/ReleasesSnapshotStrip'
import { ReleasesProvenanceReadout } from '../components/releases/ReleasesProvenanceReadout'
import { AutoReleaseCard } from '../components/releases/AutoReleaseCard'
import { ReleaseBatchTab } from '../components/releases/ReleaseBatchTab'
import { ReleaseTimeline, type TimelineRelease } from '../components/releases/ReleaseTimeline'
import { DeployTimeline, useDeployTimeline } from '../components/releases/DeployTimeline'
import { SecurityProofPanel } from '../components/releases/SecurityProofPanel'
import { AppVideos } from '../components/releases/AppVideos'
import { AddVideoButton, useConnectLazycow } from '../components/releases/AppVideoActions'
import type { AppVideo } from '../lib/appVideos'
import { ReleaseKitBuilder } from '../components/releases/ReleaseKitBuilder'
import {
  SignalChip,
} from '../components/report-detail/ReportSurface'
import {
  EMPTY_RELEASES_STATS,
  type ReleasesStats,
  type ReleasesTabId,
} from '../components/releases/ReleasesStatsTypes'
import { IconReleases } from '../components/icons'
import { Drawer } from '../components/Drawer'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { TabbedSubNav } from '../components/TabbedSubNav'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { FulfilledTicketsPicker } from '../components/support/FulfilledTicketsPicker'
import { LINK_ACCENT, runStatusChipTone } from '../lib/chipTone'
import { StorePanel } from '../components/portfolio/StorePanel'
import { StoreReviewsPanel } from '../components/portfolio/StoreReviewsPanel'
import { PageLoadError } from '../components/PageLoadError'

function listRows<T>(payload: T[] | { data: T[] } | null | undefined): T[] {
  if (!payload) return []
  return Array.isArray(payload) ? payload : (payload.data ?? [])
}

interface Release {
  id: string
  project_id: string
  version: string
  title: string
  body_md: string
  status: 'draft' | 'published'
  published_at: string | null
  fixed_report_ids: string[]
  credited_reporter_ids: string[]
  fulfilled_ticket_ids?: string[]
  created_at: string
  updated_at: string
  credits?: Credit[]
  /** An AI model drafted body_md (EU AI Act Art. 50(2)); stays true after edits. */
  ai_generated?: boolean
  ai_model?: string | null
  /** Set when a person changed body_md; end users then stop seeing "Drafted with AI". */
  body_edited_at?: string | null
}

interface Credit {
  id: string
  end_user_id: string | null
  report_id: string | null
  contribution_type: 'reporter' | 'first_reproducer' | 'top_voter'
  display_name_at_time: string | null
  notified_at: string | null
}

const STATUS_CLS: Record<Release['status'], string> = {
  draft: runStatusChipTone('draft'),
  published: runStatusChipTone('published'),
}

const STATUS_LABEL: Record<Release['status'], string> = {
  draft: 'Draft',
  published: 'Published',
}

function statusBadge(status: Release['status']) {
  return <Badge className={STATUS_CLS[status]}>{STATUS_LABEL[status]}</Badge>
}

// No Overview tab: the banner states the posture and the readout sits at the page foot.
const TABS: Array<{ id: ReleasesTabId; label: string; description: string }> = [
  { id: 'drafts', label: 'Drafts', description: 'Edit changelog Markdown, link feedback tickets, then publish to notify credited reporters.' },
  { id: 'published', label: 'Published', description: 'Shipped changelogs with fix counts, contributor credits, and notification stamps.' },
  { id: 'draft', label: 'Draft', description: 'Generate a new AI changelog from fixed reports in a time window.' },
  { id: 'batch', label: 'Batch', description: 'The merge batch running now or leaving next: its fixes, their review and CI, database migrations, and the deploy after it.' },
  { id: 'store', label: 'App stores', description: 'Store listing checks, the pre-submission checklist, and store reviews filed as reports.' },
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

function DraftForm({ onCreated, projectName, canEdit }: { onCreated: () => void; projectName: string | null; canEdit: boolean }) {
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
      const res = await apiFetch('/v1/admin/releases/draft', {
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
      toast.success('Release draft created')
      setVersion('')
      setTitle('')
      onCreated()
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
      <h2 className="mb-3 text-xs font-semibold text-fg-secondary">Generate draft with AI</h2>
      <div className="flex flex-col gap-4 @2xl:flex-row @2xl:items-end @2xl:justify-between">
        <div className="grid flex-1 grid-cols-1 gap-3 @xl:grid-cols-3">
          <Input label="Version" placeholder="1.2.3" value={version} onChange={(e) => setVersion(e.target.value)} />
          <Input label="Title (optional)" placeholder="Performance update" value={title} onChange={(e) => setTitle(e.target.value)} />
          <Input
            label="Report window (days)"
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
            disabled={!canEdit}
            title={canEdit ? undefined : 'Viewers have read-only access and cannot draft releases.'}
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

function ReleaseDrawer({
  release,
  onClose,
  onPublished,
  canEdit,
}: {
  release: Release
  onClose: () => void
  onPublished: () => void
  canEdit: boolean
}) {
  const [body, setBody] = useState(release.body_md)
  const [fulfilledTicketIds, setFulfilledTicketIds] = useState<string[]>(release.fulfilled_ticket_ids ?? [])
  const [saving, setSaving] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [confirmPublish, setConfirmPublish] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const toast = useToast()

  const { data: detailData } = usePageData<Release>(`/v1/admin/releases/${release.id}`)
  const credits = detailData?.credits ?? []
  const detailRelease = detailData ?? release
  // The list row carries no changelog text, so the editor starts empty; fill
  // it from the detail read unless the user has already typed (saving the
  // empty editor used to overwrite the draft's changelog).
  const [bodyTouched, setBodyTouched] = useState(false)
  const detailBody = detailData?.body_md
  useEffect(() => {
    if (!bodyTouched && typeof detailBody === 'string') setBody(detailBody)
  }, [detailBody, bodyTouched])
  const ticketCount = fulfilledTicketIds.length

  /** Returns null on success, or a plain-English reason. */
  const persistDraft = useCallback(async (patch: { body_md?: string; fulfilled_ticket_ids?: string[] }): Promise<string | null> => {
    try {
      const res = await apiFetch(`/v1/admin/releases/${release.id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      })
      return res.ok ? null : apiErrorText(res.error, 'The draft could not be saved. Try again in a moment.')
    } catch {
      return 'Could not reach the server. Check your connection and try again.'
    }
  }, [release.id])

  const handleSave = useCallback(async () => {
    setSaving(true)
    const problem = await persistDraft({ body_md: body, fulfilled_ticket_ids: fulfilledTicketIds })
    setSaving(false)
    if (problem) toast.error('Draft not saved', problem)
    else toast.success('Draft saved')
  }, [body, fulfilledTicketIds, persistDraft, toast])

  const handleDelete = useCallback(async () => {
    setDeleting(true)
    try {
      const res = await apiFetch(`/v1/admin/releases/${release.id}`, { method: 'DELETE' })
      if (!res.ok) {
        toast.error('Draft not deleted', apiErrorText(res.error, 'Try again in a moment.'))
        return
      }
      toast.success('Draft deleted', 'Auto-release can draft the next build again.')
      setConfirmDelete(false)
      onPublished()
      onClose()
    } catch {
      toast.error('Draft not deleted', 'Check your connection and try again.')
    } finally {
      setDeleting(false)
    }
  }, [release.id, onPublished, onClose, toast])

  const handlePublish = useCallback(async () => {
    setPublishing(true)
    try {
      const saveProblem = await persistDraft({ body_md: body, fulfilled_ticket_ids: fulfilledTicketIds })
      if (saveProblem) {
        toast.error('Not published', `The latest edits could not be saved first. ${saveProblem}`)
        return
      }
      const outcome = await publishReleaseRequest(release.id)
      if (outcome.kind === 'failed') {
        toast.error('Not published', outcome.message)
        return
      }
      setConfirmPublish(false)
      if (outcome.kind === 'published-with-errors') {
        // It is live: close and refresh so the list stops showing a draft.
        toast.push({ tone: 'warning', title: 'Published, with problems', description: outcome.message })
      } else {
        const { told, held, failed, alreadyShipped } = outcome
        const ticketMsg = ticketCount > 0 ? ` · ${ticketCount} feedback ticket${ticketCount === 1 ? '' : 's'} marked shipped` : ''
        const heldMsg = held > 0 ? ` · ${held} waiting in the Outbox` : ''
        const shippedMsg = alreadyShipped > 0
          ? ` · ${alreadyShipped} fix${alreadyShipped === 1 ? '' : 'es'} already shipped in an earlier release (not messaged again)`
          : ''
        toast.success(`Published! ${told} reporter${told === 1 ? '' : 's'} told it shipped${heldMsg}${shippedMsg}${ticketMsg}.`)
        if (failed > 0) toast.error(`${failed} reporter message${failed === 1 ? '' : 's'} could not be delivered`, 'See Notifications for the failed messages.')
      }
      onPublished()
      onClose()
    } finally {
      setPublishing(false)
    }
  }, [release.id, body, fulfilledTicketIds, ticketCount, persistDraft, onPublished, onClose, toast])

  return (
    <Drawer padded open title={`v${release.version} — ${release.title}`} onClose={onClose} width="lg">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          {statusBadge(release.status)}
          <span className="text-xs text-fg-muted">
            {pluralizeWithCount(release.fixed_report_ids.length, 'fix', 'fixes')}
            {' · '}
            {pluralizeWithCount(release.credited_reporter_ids.length, 'contributor', 'contributors')}
            {ticketCount > 0 && (
              <>
                {' · '}
                {pluralizeWithCount(ticketCount, 'feedback ticket', 'feedback tickets')}
              </>
            )}
          </span>
        </div>

        {detailRelease.ai_generated && (
          <p className="text-xs text-fg-secondary" data-ai-generated="true" data-testid="release-ai-drafted">
            {detailRelease.body_edited_at
              ? `Drafted with AI${detailRelease.ai_model ? ` (${detailRelease.ai_model})` : ''}, then edited by a person.`
              : `Drafted with AI${detailRelease.ai_model ? ` (${detailRelease.ai_model})` : ''}. Your users see "Drafted with AI" until you edit the changelog.`}
          </p>
        )}

        {release.fixed_report_ids.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
            <span>Reports it fixes:</span>
            {release.fixed_report_ids.slice(0, 12).map((id) => (
              <Link key={id} to={`/reports/${id}`} className={`${LINK_ACCENT}`}>
                {id.slice(0, 8)}
              </Link>
            ))}
            {release.fixed_report_ids.length > 12 && <span>+{release.fixed_report_ids.length - 12} more</span>}
            <Link to="/fixes" className={LINK_ACCENT}>Open Fixes →</Link>
          </div>
        )}

        {release.status === 'draft' && release.project_id && (
          <FulfilledTicketsPicker
            projectId={release.project_id}
            selectedIds={fulfilledTicketIds}
            onChange={setFulfilledTicketIds}
            disabled={saving || publishing}
          />
        )}

        {release.status === 'published' && (detailRelease.fulfilled_ticket_ids?.length ?? 0) > 0 && (
          <p className="text-xs text-ok">
            {detailRelease.fulfilled_ticket_ids!.length} admin feedback submission
            {detailRelease.fulfilled_ticket_ids!.length === 1 ? '' : 's'} credited in this release.
          </p>
        )}

        {release.status === 'draft' && (
          <div>
            <label className="mb-1 block text-xs font-semibold text-fg-secondary">
              Changelog (Markdown)
            </label>
            <textarea
              value={body}
              onChange={(e) => {
                setBodyTouched(true)
                setBody(e.target.value)
              }}
              className="h-56 w-full resize-y rounded-lg border border-edge-subtle bg-surface px-3 py-2 font-mono text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
            />
          </div>
        )}

        {release.status === 'published' && (
          <div>
            <h3 className="mb-2 text-xs font-semibold text-fg-secondary">Changelog</h3>
            <pre className="mushi-code-block mushi-code-body max-h-56 overflow-y-auto whitespace-pre-wrap rounded-lg border border-code-surface-border p-3 text-sm">
              {detailRelease.body_md}
            </pre>
          </div>
        )}

        {release.project_id && (
          <div className="space-y-3" data-testid="release-ship-it">
            <h3 className="text-xs font-semibold text-fg-secondary">Ship it</h3>
            <SecurityProofPanel projectId={release.project_id} releaseId={release.id} canEdit={canEdit} />
            <ReleaseKitBuilder projectId={release.project_id} releaseId={release.id} canEdit={canEdit} />
          </div>
        )}

        {credits.length > 0 && (
          <div>
            <h3 className="mb-2 text-xs font-semibold text-fg-secondary">
              Reporter credits ({credits.length})
            </h3>
            <div className="divide-y divide-rule-subtle border-y border-rule-subtle">
              {credits.map((credit) => (
                <div key={credit.id} className="flex items-center justify-between py-1.5 text-sm">
                  <span className="font-medium">
                    {credit.display_name_at_time ?? `User-${credit.end_user_id?.slice(-4) ?? 'anon'}`}
                  </span>
                  <div className="flex items-center gap-2">
                    <Badge>{credit.contribution_type}</Badge>
                    {credit.notified_at ? (
                      <span className="text-xs text-ok">notified</span>
                    ) : (
                      <span className="text-xs text-warn">pending</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {release.status === 'draft' && (
          <div className="flex flex-wrap items-center gap-2 pt-2">
            <Btn kind="save" loading={saving} variant="ghost" onClick={handleSave} disabled={!canEdit || publishing}>Save draft</Btn>
            <Btn kind="send"
              loading={publishing}
              variant="primary"
              onClick={() => setConfirmPublish(true)}
              disabled={!canEdit || saving}
              title={canEdit ? undefined : 'Viewers have read-only access and cannot publish.'}
            >
              Publish + notify
            </Btn>
            <Btn kind="destructive"
              variant="danger"
              className="ml-auto"
              onClick={() => setConfirmDelete(true)}
              disabled={!canEdit || saving || publishing}
              title={canEdit ? 'Delete this draft. Nothing is sent to reporters.' : 'Viewers have read-only access and cannot delete drafts.'}
            >
              Delete draft
            </Btn>
          </div>
        )}

        {confirmPublish && (
          <ConfirmDialog confirmKind="send"
            title={`Publish v${release.version}?`}
            body={`This publishes the changelog, marks ${pluralizeWithCount(release.fixed_report_ids.length, 'fix', 'fixes')} as shipped${ticketCount > 0 ? ` and ${pluralizeWithCount(ticketCount, 'feedback ticket', 'feedback tickets')} as shipped` : ''}, and messages ${pluralizeWithCount(release.credited_reporter_ids.length, 'credited reporter', 'credited reporters')}. A published release cannot be unpublished.`}
            confirmLabel="Publish + notify"
            cancelLabel="Not yet"
            loading={publishing}
            onConfirm={() => void handlePublish()}
            onCancel={() => {
              if (!publishing) setConfirmPublish(false)
            }}
          />
        )}

        {confirmDelete && (
          <ConfirmDialog confirmKind="destructive"
            title={`Delete draft v${release.version}?`}
            body="The draft and its changelog text are removed. No reporter is messaged, and auto-release can draft the next build again."
            confirmLabel="Delete draft"
            cancelLabel="Keep draft"
            tone="danger"
            loading={deleting}
            onConfirm={() => void handleDelete()}
            onCancel={() => {
              if (!deleting) setConfirmDelete(false)
            }}
          />
        )}
      </div>
    </Drawer>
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
}) {
  const [selected, setSelected] = useState<Release | null>(null)

  if (error) return <ErrorAlert message={error} />
  if (loading) return <TableSkeleton rows={5} />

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
            meta={statusBadge(r.status)}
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
                <span>
                  {r.published_at ? (
                    <>Published <RelativeTime value={r.published_at} /></>
                  ) : (
                    <>Created <RelativeTime value={r.created_at} /></>
                  )}
                </span>
              </div>
            }
          />
        ))}
      </ListRows>

      {selected && (
        <ReleaseDrawer release={selected} onClose={() => setSelected(null)} onPublished={onReload} canEdit={canEdit} />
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
    summary: 'Finished videos of the app, newest first',
  })
  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-app-videos">
      <PageHeaderBar
        title={copy?.title ?? 'Releases'}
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
            <AddVideoButton projectId={projectId} appName={projectName ?? ''} onAdded={showAdded} />
          </>
        ) : null}
      </PageHeaderBar>
      <ReleasesViews />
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
  const { canEditProject } = useEntitlements()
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
  const activeTab: ReleasesTabId = explicitReleasesTab(searchParams.get('tab')) ?? (postureTab === 'overview' ? 'drafts' : postureTab)

  const listPath = activeProjectId && (activeTab === 'drafts' || activeTab === 'published')
    ? `/v1/admin/releases?limit=100`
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
  const [timelineOpen, setTimelineOpen] = useState<TimelineRelease | null>(null)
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

  const tabOptions = useMemo(
    () =>
      TABS.map((t) => ({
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
    [stats.draftCount, stats.publishedCount, copy?.tabLabels],
  )

  usePublishPageContext({
    route: '/releases',
    title: projectName ? `Releases · ${projectName}` : 'Releases',
    summary: statsLoading
      ? 'Loading releases…'
      : stats.draftCount > 0
        ? `${stats.draftCount} draft${stats.draftCount === 1 ? '' : 's'} pending publish`
        : `${stats.publishedCount} published`,
    criticalCount: stats.draftCount,
  })

  if ((statsLoading && !statsData) || (deploys.loading && !deploys.data && !deploys.error)) {
    return (
      <div className="space-y-4 animate-pulse" aria-hidden role="status" aria-label="Loading releases">
        <div className="h-8 w-48 rounded bg-surface-raised" />
        <div className="h-16 rounded bg-surface-raised/60" />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-20 rounded bg-surface-raised" />
          ))}
        </div>
      </div>
    )
  }

  if (statsError) {
    return (
      <div className={PAGE_CONTENT_STACK}>
        <ReleasesViews />
        <PageLoadError error={statsError} resource="release stats" onRetry={reloadStats} />
      </div>
    )
  }

  // The release notes and the AI draft: beside what is live on a desktop (PageColumns below); the Batch
  // and App stores views are wide work of their own and take the full width under it.
  const notesBeside = activeTab === 'drafts' || activeTab === 'published' || activeTab === 'draft'
  const releaseNotes = (
    <>

    <Card id="release-notes" className="scroll-mt-6">
    <h2 className="text-sm font-semibold text-fg">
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
          // not drawn above the Batch, App stores or draft-form tabs, which have their own content.
          // The empty first step renders under the tab bar (below), so Drafts and Published start with the
          // tabs like every other tab (round 3: the layout jumped between tabs).
          show: !emptyFirstStep,
          children: (
            <ReleasesSnapshotStrip
              stats={stats}
              statsFetchedAt={statsFetchedAt}
              statsValidating={statsValidating}
              statLabels={copy?.statLabels}
              onDraft={() => setActiveTab('draft')}
            />
          ),
        },
      ]}
    />
    </Card>

    {activeProjectId && stats.totalReleases > 0 ? <ReleaseTimeline onOpen={setTimelineOpen} /> : null}
    {linkedReleaseId && linkedRelease && linkedRelease.id === linkedReleaseId && (
      <ReleaseDrawer
        release={{ ...linkedRelease, fixed_report_ids: linkedRelease.fixed_report_ids ?? [], credited_reporter_ids: linkedRelease.credited_reporter_ids ?? [] }}
        onClose={closeLinkedRelease}
        onPublished={reloadAll}
        canEdit={canEditProject}
      />
    )}
    {timelineOpen && (
      <ReleaseDrawer
        release={{ ...timelineOpen, project_id: activeProjectId ?? '', body_md: '', updated_at: timelineOpen.created_at }}
        onClose={() => setTimelineOpen(null)}
        onPublished={reloadAll}
        canEdit={canEditProject}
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
        onDraft={() => setActiveTab('draft')}
      />
    )}

    {activeTab === 'draft' && (
      !activeProjectId ? (
        <NoAppState purpose="draft its next release" />
      ) : (
        <DraftForm onCreated={reloadAll} projectName={projectName} canEdit={canEditProject} />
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
        />
      )
    )}

    {activeTab === 'drafts' && activeProjectId ? <AutoReleaseCard projectId={activeProjectId} /> : null}

    {activeTab === 'batch' ? <ReleaseBatchTab projectId={activeProjectId ?? null} /> : null}

    {activeTab === 'store' && (
      !activeProjectId ? (
        <NoAppState purpose="run its store checks" />
      ) : (
        <>
          <StorePanel projectId={activeProjectId} />
          <StoreReviewsPanel projectId={activeProjectId} />
        </>
      )
    )}
    </>
  )

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-releases">
      <PageHeaderBar
        title={copy?.title ?? 'Releases'}
        projectScope={stats.projectName ?? projectName ?? undefined}

        helpTitle={copy?.help?.title ?? 'About Releases'}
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
        {activeTab !== 'draft' && !(emptyFirstStep && releasesListTab(activeTab)) && (
          <Btn kind="open" glyph="none" size="sm" variant="primary" className="whitespace-nowrap" onClick={() => setActiveTab('draft')}>
            + Draft
          </Btn>
        )}
      </PageHeaderBar>
      <ReleasesViews />

      {/* Desktop (2026-12-10, the lead on the owner's delegation): what is live and its deploys in the
          main column; the release notes and the AI draft beside them. The Batch and App stores views are
          wide work of their own, so they take the page's full width under what is live. */}
      <PageColumns asideLabel="Release notes" asideWidth="panel" aside={notesBeside ? <div className="flex min-w-0 flex-col gap-4">{releaseNotes}</div> : null}>
        {activeProjectId ? <DeployTimeline data={deploys.data} loading={deploys.loading} error={deploys.error} /> : null}
        {notesBeside ? null : releaseNotes}
      </PageColumns>

      {stats.projectId ? (
        <ReleasesProvenanceReadout stats={stats} fetchedAt={statsFetchedAt} validating={statsValidating} />
      ) : null}
    </div>
  )
}
