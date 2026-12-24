/**
 * FILE: apps/admin/src/components/inventory/ProposalReviewModal.tsx
 * PURPOSE: Read a draft of the app's user stories and decide on it: each story with its pages, its actions
 *          and why Claude wrote it, and the whole file under YAML, which can be edited while it is a draft.
 *          What is accepted is what is saved, so Accept waits while edits are not (they were lost before
 *          2026-12-24).
 *
 * Data: GET /v1/admin/inventory/:pid/proposals/:id
 * Writes: PATCH it with { yaml }; POST …/accept and …/discard
 */

import { useMemo, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { usePageData } from '../../lib/usePageData'
import { ConfirmDialog } from '../ConfirmDialog'
import { IconChevronDown } from '../icons'
import { Modal } from '../Modal'
import { StatusPill } from '../signal/StatusMark'
import { Badge, Btn, ErrorAlert, Loading, RelativeTime, SegmentedControl } from '../ui'
import { YamlIssues, type YamlIssue } from './YamlIssues'

interface ProposalDetail {
  id: string
  status: 'draft' | 'accepted' | 'discarded'
  llm_model: string
  observation_count: number
  inventory_id: string | null
  created_at: string
  decided_at: string | null
  decided_by: string | null
  proposed_yaml: string
  proposed_parsed: ProposedInventory
  rationale_by_story: Record<string, string>
}

interface ProposedInventory {
  schema_version?: string
  app?: { id?: string; name?: string; base_url?: string }
  user_stories?: ProposedStory[]
  pages?: ProposedPage[]
}

interface ProposedStory {
  id: string
  title?: string
  persona?: string
  goal?: string
  description?: string
  pages?: string[]
  tags?: string[]
}

interface ProposedPage {
  id: string
  path: string
  title?: string
  user_story?: string
  elements?: ProposedElement[]
  /** Live-crawl drafts list a page's actions here as `{ id, label }`. */
  actions?: Array<{ id: string; label?: string }>
}

interface ProposedElement {
  id: string
  type?: string
  action?: string
  testid?: string
  user_story?: string
  backend?: Array<{ method?: string; path?: string }>
  verified_by?: Array<{ file?: string; name?: string }>
  crud?: string
}

interface Props {
  projectId: string
  proposalId: string
  onClose: () => void
  onAccepted: () => void
  onDiscarded: () => void
  /** Why nothing can be decided here; null when it can. */
  locked?: string | null
}

type ModalTab = 'stories' | 'yaml'

const STATE = {
  draft: { status: 'waiting', word: 'To review' },
  accepted: { status: 'passed', word: 'Accepted' },
  discarded: { status: 'cancelled', word: 'Discarded' },
} as const

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`

export function ProposalReviewModal({ projectId, proposalId, onClose, onAccepted, onDiscarded, locked = null }: Props) {
  const toast = useToast()
  const path = `/v1/admin/inventory/${projectId}/proposals/${proposalId}`
  const { data, error, reload } = usePageData<ProposalDetail>(path, { deps: [projectId, proposalId] })

  const [tab, setTab] = useState<ModalTab>('stories')
  const [edited, setEdited] = useState<string | null>(null)
  const [busy, setBusy] = useState<'save' | 'accept' | 'discard' | null>(null)
  const [refused, setRefused] = useState<readonly YamlIssue[] | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)

  const parsed = data?.proposed_parsed
  const stories = parsed?.user_stories ?? []
  const pages = useMemo(() => proposedPages(parsed?.pages), [parsed?.pages])
  const actions = pages.flatMap((p) => p.elements ?? [])
  const isDraft = data?.status === 'draft'
  const unsaved = edited !== null && edited !== data?.proposed_yaml

  /** One write of the draft. True: it went through. */
  const send = async (what: 'save' | 'accept' | 'discard', url: string, init: RequestInit, failed: string): Promise<boolean> => {
    setBusy(what)
    setRefused(null)
    const res = await apiFetch(url, init)
    setBusy(null)
    if (res.ok) return true
    if (res.error?.code === 'VALIDATION_FAILED') setRefused((res.error.issues ?? []) as YamlIssue[])
    else toast.push({ tone: 'error', message: failed, description: res.error?.message ?? 'Try again in a moment.' })
    return false
  }
  const save = async () => {
    if (!edited || !(await send('save', path, { method: 'PATCH', body: JSON.stringify({ yaml: edited }) }, 'Your edits were not saved'))) return
    toast.success('Edits saved')
    setEdited(null)
    reload()
  }
  const accept = async () => {
    if (!(await send('accept', `${path}/accept`, { method: 'POST', body: '{}' }, 'The draft was not accepted'))) return
    toast.success('Draft accepted', 'It is now the map of your app.')
    onAccepted()
  }
  const discard = async () => {
    const gone = await send('discard', `${path}/discard`, { method: 'POST', body: '{}' }, 'The draft was not discarded')
    setConfirmDiscard(false)
    if (!gone) return
    toast.success('Draft discarded')
    onDiscarded()
  }

  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      dismissible={busy == null}
      title={parsed?.app?.name ? `Draft for ${parsed.app.name}` : 'Draft of your stories'}
      footer={isDraft ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Btn kind="destructive" size="sm" variant="ghost" onClick={() => setConfirmDiscard(true)} disabled={busy != null || locked !== null} title={locked ?? undefined}>
            Discard
          </Btn>
          {locked || unsaved ? <p className="min-w-0 flex-1 basis-40 text-right text-fg-secondary">{locked ?? 'Save your edits first; then you can accept.'}</p> : <span className="flex-1" />}
          {unsaved ? (
            <Btn kind="save" glyph="edit" size="sm" variant="primary" loading={busy === 'save'} onClick={() => void save()} disabled={busy != null || locked !== null} title={locked ?? undefined}>
              Save edits
            </Btn>
          ) : (
            <Btn kind="save" size="sm" variant="primary" loading={busy === 'accept'} onClick={() => void accept()} disabled={busy != null || locked !== null} title={locked ?? undefined} data-primary data-testid="mushi-proposal-accept">
              Accept & ingest
            </Btn>
          )}
        </div>
      ) : undefined}
    >
      {!data ? (
        error ? <ErrorAlert message={error} onRetry={reload} /> : <Loading text="Loading the draft…" />
      ) : (
        <div className="flex min-w-0 flex-col gap-3 text-sm">
          <div className="flex flex-col gap-1 text-fg-secondary">
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <StatusPill status={STATE[data.status].status} label={STATE[data.status].word} strike={false} />
              <span>Written <RelativeTime value={data.created_at} /> by {data.llm_model} from {count(data.observation_count, 'page')}</span>
              {data.decided_at && !isDraft ? <span>Decided <RelativeTime value={data.decided_at} /></span> : null}
            </p>
            <p className="tabular-nums text-fg" data-testid="proposal-counts">
              {count(stories.length, 'story', 'stories')}, {count(pages.length, 'page')}, {count(actions.length, 'action')}
              {actions.length > 0 ? `, ${actions.filter((el) => el.verified_by?.length).length} with a test` : ''}
            </p>
          </div>
          <SegmentedControl<ModalTab>
            appearance="tabs"
            size="sm"
            ariaLabel="Draft sections"
            value={tab}
            onChange={setTab}
            options={[
              { id: 'stories', label: 'Stories', count: stories.length },
              { id: 'yaml', label: isDraft ? 'Edit as YAML' : 'YAML' },
            ]}
          />
          {error ? <ErrorAlert message={error} onRetry={reload} /> : null}
          {refused ? <YamlIssues title="YAML rejected by validator" issues={refused} /> : null}
          {tab === 'stories' ? (
            <Stories stories={stories} pages={pages} why={data.rationale_by_story ?? {}} />
          ) : (
            <textarea
              // mushi-mushi-allowlist: the file fills the dialog and scrolls in itself, never twice
              className="block min-h-[24rem] w-full resize-y rounded-sm border border-edge bg-surface-raised p-3 font-mono text-xs text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
              aria-label={isDraft ? 'The draft as YAML' : 'The draft as YAML, read only'}
              value={edited ?? data.proposed_yaml}
              onChange={(e) => setEdited(e.target.value)}
              readOnly={!isDraft || locked !== null}
              spellCheck={false}
              data-testid="mushi-proposal-yaml"
            />
          )}
        </div>
      )}
      {confirmDiscard ? (
        <ConfirmDialog confirmKind="destructive"
          title="Discard this draft inventory?"
          body={
            unsaved
              ? 'The draft and your unsaved YAML edits are thrown away. A new draft needs another AI run.'
              : 'The draft is thrown away. A new draft needs another AI run.'
          }
          confirmLabel="Discard draft"
          tone="danger"
          loading={busy === 'discard'}
          onCancel={() => setConfirmDiscard(false)}
          onConfirm={discard}
        />
      ) : null}
    </Modal>
  )
}

/**
 * Pages with their actions under `elements`. Passive-discovery drafts write
 * `elements`; live-crawl drafts (story-mapper) write `actions: [{ id, label }]`,
 * which the modal used to ignore and so showed "0 actions" for a draft with 22.
 * @internal Exported for tests.
 */
export function proposedPages(raw: ProposedPage[] | undefined): ProposedPage[] {
  return (raw ?? []).map((page) =>
    page.elements?.length || !page.actions?.length
      ? page
      : { ...page, elements: page.actions.map((a) => ({ id: a.id, action: a.label ?? a.id })) },
  )
}

function Stories({ stories, pages, why }: { stories: readonly ProposedStory[]; pages: readonly ProposedPage[]; why: Record<string, string> }) {
  const [open, setOpen] = useState<string | null>(null)
  if (stories.length === 0) return <p className="text-fg-secondary">This draft has no stories. The YAML shows what was written.</p>
  // A story names its pages, or a page names its story: drafts use either.
  const pagesOf = (s: ProposedStory) => pages.filter((p) => s.pages?.includes(p.id) || p.user_story === s.id)
  const linked = new Set(stories.flatMap((s) => pagesOf(s).map((p) => p.id)))
  const loose = pages.filter((p) => !linked.has(p.id))
  return (
    <div className="flex flex-col gap-3">
      <ul className="divide-y divide-rule-subtle border-b border-rule-subtle">
        {stories.map((s) => {
          const shown = open === s.id
          const own = pagesOf(s)
          const acts = own.flatMap((p) => p.elements ?? [])
          const untested = acts.filter((el) => !el.verified_by?.length).length
          return (
            <li key={s.id} data-testid="proposal-story">
              <button
                type="button"
                aria-expanded={shown}
                onClick={() => setOpen(shown ? null : s.id)}
                // mushi-mushi-allowlist: the text takes the rest of the row, the mark its own width
                className="grid min-h-11 w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 py-2.5 text-left hover:bg-surface-overlay/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
              >
                <span className="min-w-0">
                  <span className="block font-medium text-fg wrap-break-word">{s.title ?? s.id}</span>
                  {s.goal ? <span className="block text-fg-secondary wrap-break-word">{s.goal}</span> : null}
                  <span className="flex flex-wrap gap-x-3 text-fg-secondary">
                    {s.persona ? <span>For: {s.persona}</span> : null}
                    <span className="tabular-nums">{count(own.length, 'page')}, {count(acts.length, 'action')}{acts.length === 0 ? '' : untested === 0 ? ', all with a test' : `, ${untested} without a test`}</span>
                  </span>
                </span>
                <span className="flex h-5 items-center"><IconChevronDown size={14} className={`text-fg-muted motion-safe:transition-transform ${shown ? 'rotate-180' : ''}`} /></span>
              </button>
              {shown ? (
                <div className="flex flex-col gap-3 pt-1 pb-5">
                  {s.description ? <p className="max-w-reading text-fg">{s.description}</p> : null}
                  <p className="max-w-reading text-fg"><strong className="font-semibold">Why this story:</strong> {why[s.id] ?? 'the draft gives no reason.'}</p>
                  {s.tags && s.tags.length > 0 ? <p className="flex flex-wrap gap-1">{s.tags.map((t) => <Badge key={t}>#{t}</Badge>)}</p> : null}
                  {own.map((p) => <PageActions key={p.id} page={p} />)}
                </div>
              ) : null}
            </li>
          )
        })}
      </ul>
      {loose.length > 0 ? (
        <section aria-label="Pages in no story" className="flex flex-col gap-1">
          <h3 className="font-semibold text-fg">Pages in no story <span className="font-normal tabular-nums text-fg-muted">{loose.length}</span></h3>
          <p className="max-w-reading text-fg-secondary">Claude saw these pages and gave them no story.</p>
          <ul className="flex flex-col gap-0.5">
            {loose.map((p) => <li key={p.id} className="text-fg-secondary"><code className="text-fg wrap-anywhere">{p.path}</code>{p.title ? ` ${p.title}` : ''}</li>)}
          </ul>
        </section>
      ) : null}
    </div>
  )
}

function PageActions({ page }: { page: ProposedPage }) {
  const elements = page.elements ?? []
  return (
    <section aria-label={`Actions on ${page.path}`} className="min-w-0">
      <h4 className="border-b border-rule-subtle pb-1 text-fg-secondary"><code className="font-semibold text-fg wrap-anywhere">{page.path}</code>{page.title ? ` ${page.title}` : ''}</h4>
      {elements.length === 0 ? <p className="py-1.5 text-fg-secondary">No action drafted on this page yet.</p> : (
        <ul className="divide-y divide-rule-subtle">
          {elements.map((el) => (
            <li key={el.id} className="py-1.5">
              <span className="text-fg wrap-break-word">{el.action ?? el.id}</span>
              <span className="flex flex-wrap gap-x-3 text-fg-secondary">
                {el.type ? <span>{el.type}</span> : null}
                {el.testid ? <code className="wrap-anywhere">{el.testid}</code> : null}
                {(el.backend ?? []).map((b) => <code key={`${b.method} ${b.path}`} className="wrap-anywhere">{b.method} {b.path}</code>)}
                <span>{el.verified_by?.length ? `test: ${el.verified_by.map((t) => t.name ?? t.file).join(', ')}` : 'no test'}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
