/**
 * FILE: apps/admin/src/components/releases/ReleaseDrawer.tsx
 * PURPOSE: One release as five tabs, each with its own state mark: Notes,
 *          Security, Video, Stores, People. Save and Publish stay in the foot.
 *
 *          Owner, 2026-12-22, on the one long column this was: "make it more
 *          visual and easier to see … reduce verbosity". Every tab stays
 *          mounted, so a half-written line, a pasted commit or a running
 *          upload survives a tab change.
 *
 *          Publish messages people and cannot be undone, so it waits for the
 *          notes to load and to have text. Security, video and stores are
 *          optional and never hold it back.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { apiErrorText } from '../../lib/apiErrorText'
import { runStatusChipTone } from '../../lib/chipTone'
import { pluralizeWithCount } from '../../lib/format'
import {
  groupPeople,
  IDLE_TAB,
  notesTab,
  peopleTab,
  publishBlock,
  releaseHeading,
  type FixedReport,
  type ReleaseCredit,
  type ReleaseTab,
  type TabState,
} from '../../lib/releaseDrawerView'
import { publishReleaseRequest } from '../../lib/releasePublish'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { usePageData } from '../../lib/usePageData'
import { ConfirmDialog } from '../ConfirmDialog'
import { Drawer } from '../Drawer'
import { PageLoadError } from '../PageLoadError'
import { StatusMark } from '../signal/StatusMark'
import { FulfilledTicketsPicker } from '../support/FulfilledTicketsPicker'
import { Badge, Btn, SegmentedControl } from '../ui'
import type { DeployRow } from './DeployTimeline'
import { ReleaseKitBuilder } from './ReleaseKitBuilder'
import { ReleaseNotesTab } from './ReleaseNotesTab'
import { ReleasePeopleTab } from './ReleasePeopleTab'
import { SecurityProofPanel } from './SecurityProofPanel'

export interface Release {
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
  credits?: ReleaseCredit[]
  /** An AI model drafted body_md (EU AI Act Art. 50(2)); stays true after edits. */
  ai_generated?: boolean
  ai_model?: string | null
  /** Set when a person changed body_md; end users then stop seeing "Drafted with AI". */
  body_edited_at?: string | null
  /** The fixes by name (release detail only). */
  fixed_reports?: FixedReport[]
  /** A plain list of the fixes, sent only for a draft with no text. */
  plain_body?: string
}

const STATUS_LABEL: Record<Release['status'], string> = { draft: 'Draft', published: 'Published' }

function ReleaseStatusBadge({ status }: { status: Release['status'] }) {
  return <Badge className={runStatusChipTone(status)}>{STATUS_LABEL[status]}</Badge>
}

const TABS: ReadonlyArray<{ id: ReleaseTab; label: string }> = [
  { id: 'notes', label: 'Notes' },
  { id: 'security', label: 'Security' },
  { id: 'video', label: 'Video' },
  { id: 'stores', label: 'Stores' },
  { id: 'people', label: 'People' },
]

interface Props {
  release: Release
  onClose: () => void
  onPublished: () => void
  canEdit: boolean
  /** The app's recent deploys: a commit to pin with one click. */
  deploys?: readonly DeployRow[]
  /** Opened from a link about a store upload: go to Stores when one waits there. */
  openWaitingUpload?: boolean
}

export function ReleaseDrawer({ release, onClose, onPublished, canEdit, deploys, openWaitingUpload = false }: Props) {
  const [tab, setTab] = useState<ReleaseTab>('notes')
  const [security, setSecurity] = useState<TabState>(IDLE_TAB)
  const [video, setVideo] = useState<TabState>(IDLE_TAB)
  const [stores, setStores] = useState<TabState>(IDLE_TAB)
  const [body, setBody] = useState(release.body_md)
  const [fulfilledTicketIds, setFulfilledTicketIds] = useState<string[]>(release.fulfilled_ticket_ids ?? [])
  const [saving, setSaving] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [confirmPublish, setConfirmPublish] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const toast = useToast()

  const { data: detail, error: detailError, reload: reloadDetail } = usePageData<Release>(`/v1/admin/releases/${release.id}`)
  // The list row carries no text, so the editor starts empty; the detail read fills it unless the
  // person already typed. Until it lands nothing can be saved or published: an early click used to
  // write the empty editor over the notes.
  const [bodyTouched, setBodyTouched] = useState(false)
  const detailBody = detail?.body_md
  const loading = detailBody === undefined
  useEffect(() => {
    if (!bodyTouched && typeof detailBody === 'string') setBody(detailBody)
  }, [detailBody, bodyTouched])

  const draft = release.status === 'draft'
  const shown = detail ?? release
  const people = groupPeople(detail?.credits ?? [])
  const fixCount = release.fixed_report_ids.length
  const peopleCount = release.credited_reporter_ids.length
  const ticketCount = fulfilledTicketIds.length
  const heading = releaseHeading(release.version, release.title)
  const block = publishBlock({ canEdit, loading, body })

  const states: Record<ReleaseTab, TabState> = {
    notes: notesTab({ loading, published: !draft, body }),
    security,
    video,
    stores,
    people: peopleTab(people, !draft),
  }

  const jumped = useRef(false)
  useEffect(() => {
    if (!openWaitingUpload || jumped.current || stores.status !== 'waiting') return
    jumped.current = true
    setTab('stores')
  }, [openWaitingUpload, stores.status])

  /** Returns null on success, or a plain-English reason. */
  const persistDraft = useCallback(async (patch: { body_md?: string; fulfilled_ticket_ids?: string[] }): Promise<string | null> => {
    try {
      const res = await apiFetch(`/v1/admin/releases/${release.id}`, { method: 'PATCH', body: JSON.stringify(patch) })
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
      if (outcome.kind === 'unknown') {
        toast.push({ tone: 'warning', title: 'No answer came back', description: outcome.message })
      } else if (outcome.kind === 'published-with-errors') {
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

  const footer = draft && canEdit ? (
    <div className="flex flex-wrap items-center gap-2">
      <Btn kind="send" loading={publishing} variant="primary" onClick={() => setConfirmPublish(true)} disabled={block !== null || saving} title={block ?? undefined}>
        {peopleCount > 0 ? `Publish and tell ${pluralizeWithCount(peopleCount, 'person', 'people')}` : 'Publish'}
      </Btn>
      <Btn kind="save" loading={saving} variant="ghost" onClick={() => void handleSave()} disabled={loading || publishing}>Save draft</Btn>
      {block && !loading && (
        <button type="button" onClick={() => setTab('notes')} className="inline-flex min-h-6 items-center gap-1.5 rounded-sm text-xs sm:order-first sm:basis-full font-semibold text-fg-secondary hover:underline focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none" data-testid="publish-block">
          <StatusMark status="waiting" size={10} />
          {block}
        </button>
      )}
      <Btn kind="destructive" variant="ghost" size="sm" className="ml-auto" onClick={() => setConfirmDelete(true)} disabled={saving || publishing} title="Nothing is sent to reporters">
        Delete
      </Btn>
    </div>
  ) : undefined

  return (
    <Drawer padded
      open
      ariaLabel={`Release ${heading.version}`}
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-base font-semibold">{heading.version}</span>
          {heading.title && <span className="min-w-0 truncate font-normal text-fg-secondary">{heading.title}</span>}
          <ReleaseStatusBadge status={release.status} />
        </span>
      }
      onClose={onClose}
      width="xl"
      footer={footer}
    >
      <div className="space-y-4" data-testid="release-drawer">
        <SegmentedControl<ReleaseTab>
          appearance="tabs"
          ariaLabel={`Release ${heading.version}`}
          value={tab}
          onChange={setTab}
          options={TABS.map((t) => ({
            id: t.id,
            label: t.label,
            hint: `${t.label}: ${states[t.id].word}`,
            mark: <StatusMark key={states[t.id].status} status={states[t.id].status} size={11} label={states[t.id].word} className="ci-pop" />,
          }))}
        />

        {detailError && <PageLoadError error={detailError} resource="release" onRetry={reloadDetail} />}

        <div hidden={tab !== 'notes'}>
          {/* A failed read shows the error above and no editor: text typed over notes nobody has read would replace them. */}
          {!(detailError && loading) && <div className="ci-rise">
            <ReleaseNotesTab
              releaseId={release.id}
              draft={draft}
              loading={loading}
              body={draft ? body : shown.body_md}
              onBody={(next) => {
                setBodyTouched(true)
                setBody(next)
              }}
              plainBody={detail?.plain_body ?? null}
              fixCount={fixCount}
              fixes={detail?.fixed_reports ?? []}
              peopleCount={peopleCount}
              onPeople={() => setTab('people')}
              // No saved text means no AI wrote any: a list started from the fixes is not "Drafted with AI".
              ai={shown.ai_generated && shown.body_md.trim() ? { model: shown.ai_model ?? null, edited: Boolean(shown.body_edited_at) } : null}
              canEdit={canEdit}
            />
          </div>}
        </div>

        {release.project_id && (
          <>
            <div hidden={tab !== 'security'}>
              <div className="ci-rise">
                <SecurityProofPanel projectId={release.project_id} releaseId={release.id} canEdit={canEdit} deploys={deploys} onState={setSecurity} />
              </div>
            </div>
            <div hidden={tab !== 'video' && tab !== 'stores'}>
              <ReleaseKitBuilder
                projectId={release.project_id}
                releaseId={release.id}
                canEdit={canEdit}
                view={tab === 'stores' ? 'stores' : 'video'}
                onVideo={() => setTab('video')}
                onVideoState={setVideo}
                onStoresState={setStores}
              />
            </div>
          </>
        )}

        <div hidden={tab !== 'people'}>
          <div className="space-y-4">
            <ReleasePeopleTab people={people} published={!draft} />
            {draft && release.project_id && (
              <FulfilledTicketsPicker projectId={release.project_id} selectedIds={fulfilledTicketIds} onChange={setFulfilledTicketIds} disabled={!canEdit || saving || publishing} hideWhenEmpty />
            )}
            {!draft && (shown.fulfilled_ticket_ids?.length ?? 0) > 0 && (
              <p className="text-xs text-ok-foreground">{pluralizeWithCount(shown.fulfilled_ticket_ids!.length, 'feedback ticket', 'feedback tickets')} credited too.</p>
            )}
          </div>
        </div>

        {confirmPublish && (
          <ConfirmDialog confirmKind="send"
            title={`Publish ${heading.version}?`}
            body={`This publishes the notes, marks ${pluralizeWithCount(fixCount, 'fix', 'fixes')} as shipped${ticketCount > 0 ? ` and ${pluralizeWithCount(ticketCount, 'feedback ticket', 'feedback tickets')} as shipped` : ''}, and messages ${pluralizeWithCount(peopleCount, 'credited reporter', 'credited reporters')}. A published release cannot be unpublished.`}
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
            title={`Delete draft ${heading.version}?`}
            body="The draft and its notes are removed. No reporter is messaged, and auto-release can draft the next build again."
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
