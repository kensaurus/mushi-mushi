/**
 * FILE: apps/admin/src/pages/ContentQualityPage.tsx
 * PURPOSE: /content — the pieces of AI-written content the user's app says need a look: a low score, user
 *          flags, bad stars, many downvotes. A list by kind, beside the one in hand (IssuePane). Noise is
 *          cleared in bulk with ContentBulkDismissBar (ticked rows, or all that the filters match).
 *
 * Data: GET /v1/admin/content-quality (a page of 50), …/stats, …/:id (the one in hand),
 *       POST …/:id/regen, POST …/:id/resolve, POST /v1/admin/projects/:pid/content-quality/dismiss
 * Address: ?issue= the one in hand (/content/:id leads here), ?status= ?reason= ?type= ?source= ?score= ?page=
 */

import { useMemo, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ContentBulkDismissBar, type ContentDismissFilter } from '../components/content-quality/ContentBulkDismiss'
import { contentIngestRequest, contentLead } from '../components/content-quality/contentQualityLead'
import type { ContentQualityStats } from '../components/content-quality/ContentQualityStatsTypes'
import { IssuePane } from '../components/content-quality/IssuePane'
import { NoAppState } from '../components/NoAppState'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { StatusPill } from '../components/signal/StatusMark'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'
import { PaneBody } from '../components/split/PaneBody'
import { PaneGroup } from '../components/split/PaneList'
import { PaneItem } from '../components/split/PaneItem'
import { Btn, EmptyState, ErrorAlert, FilterSelect, Input, SegmentedControl } from '../components/ui'
import { formatRelative } from '../components/ui/metrics'
import { PageFirstStep } from '../components/ui/page-first-step'
import { contentLanguage, contentReading, contentReasonWords, contentState, contentTitle, contentTypeWords, isRegenerating, REASON_LABELS, SCORE_BANDS, type ContentIssue } from '../lib/contentIssues'
import { docsUrl } from '../lib/docsUrl'
import { RESOLVED_EXTERNAL_API_URL } from '../lib/env'
import { pluralizeWithCount } from '../lib/format'
import { PANE_FROM_REM, PANE_PAD, TOP_LINE_CLASS } from '../lib/pageLayout'
import { useToast } from '../lib/toast'
import { useEntitlements } from '../lib/useEntitlements'
import { useFocusRefresh } from '../lib/useFocusRefresh'
import { usePageData } from '../lib/usePageData'
import { usePaneList, withParam } from '../lib/usePaneList'
import { useWideBody } from '../lib/useWideBody'

interface ListResponse {
  items: ContentIssue[]
  total: number
}

const PAGE_SIZE = 50
/** List query value for "rows with no source" (seed and test rows). */
const NO_SOURCE = '__none__'
const NO_ITEMS: ContentIssue[] = []
type Status = 'open' | 'in_review' | 'regenerating' | 'resolved' | 'dismissed' | 'all'
const STATUSES: ReadonlyArray<{ id: Status; label: string }> = [
  { id: 'open', label: 'Open' },
  { id: 'in_review', label: 'In review' },
  { id: 'regenerating', label: 'Regenerating' },
  { id: 'resolved', label: 'Resolved' },
  { id: 'dismissed', label: 'Dismissed' },
  { id: 'all', label: 'All' },
]
/** The filters beside the status, by their name in the address. */
const FILTERS = ['reason', 'type', 'source', 'score'] as const

export function ContentQualityPage() {
  const projectId = useActiveProjectId()
  if (projectId) return <ContentChecks key={projectId} projectId={projectId} />
  return (
    <Frame tabs={null}>
      <div className={PANE_PAD}>
        <NoAppState purpose="check the words on its pages" />
      </div>
    </Frame>
  )
}

/** The page's top line, and what fills the window under it. */
function Frame({ tabs, children }: { tabs: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col" data-testid="mushi-page-content">
      <div className={TOP_LINE_CLASS.panes}>
        <PageHeaderBar
          title="Content checks"
          strip={tabs}
          helpTitle="About Content checks"
          helpWhatIsIt="Your app tells Mushi Mushi when a piece of its AI-written content scores low, is flagged by users, or gets bad ratings. Each one lands here. The score is whatever your app sends: an AI judge's grade or, for some apps, a share of up and down votes."
          helpUseCases={['Find the texts your users complain about', 'Have your app write a better version, kept only if it scores better', 'Clear noise in bulk']}
          helpHowToUse="Pick one in the list to read why it is here. Regenerate & push asks your app for a new version. Resolve it when it is fixed or fine, dismiss it when it needs nothing. To clear many, tick them or set the filters and press Dismiss all: the dialog says how many first."
        />
      </div>
      {children}
    </div>
  )
}

function ContentChecks({ projectId }: { projectId: string }) {
  const toast = useToast()
  const { canEditProject } = useEntitlements()
  const [params, setParams] = useSearchParams()
  const [bodyRef, wide] = useWideBody<HTMLDivElement>(PANE_FROM_REM)
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [showFilters, setShowFilters] = useState(false)

  const status = STATUSES.find((s) => s.id === params.get('status'))?.id ?? 'open'
  const reason = params.get('reason') ?? ''
  const type = params.get('type') ?? ''
  const source = params.get('source') ?? ''
  const score = params.get('score') ?? ''
  const page = Math.max(1, Math.floor(Number(params.get('page')) || 1))
  const picked = params.get('issue')
  const narrowed = FILTERS.filter((f) => params.get(f)).length

  const query = new URLSearchParams({
    project_id: projectId,
    status,
    limit: String(PAGE_SIZE),
    page: String(page - 1),
    ...(reason ? { reason } : {}),
    ...(type ? { content_type: type } : {}),
    ...(source ? { source } : {}),
    ...(score ? { score_band: score } : {}),
  }).toString()
  const { data, error, reload } = usePageData<ListResponse>(`/v1/admin/content-quality?${query}`)
  const { data: stats, reload: reloadStats } = usePageData<ContentQualityStats>(`/v1/admin/content-quality/stats?project_id=${projectId}`)
  // Another filter reads another list: the page stays, and its rows are read again.
  const read = useRef(false)
  if (data) read.current = true
  const items = data?.items ?? NO_ITEMS
  const total = data?.total ?? 0
  const nothingOpen = data !== null && total === 0 && status === 'open' && narrowed === 0 && page === 1
  // Nothing is scanned on a schedule: what is here is what the app sent. So an empty Open list says what
  // was ever sent, and when.
  const { data: history } = usePageData<ListResponse>(nothingOpen ? `/v1/admin/content-quality?project_id=${projectId}&status=all&limit=1&page=0` : null)

  // By kind and language, the biggest group first, so many near-identical rows read as a few groups.
  const needle = search.trim().toLowerCase()
  const groups = useMemo(() => {
    const byKind = new Map<string, ContentIssue[]>()
    for (const item of items) {
      // The list route has no text search, so search looks through the loaded page.
      if (needle && ![item.content_key, item.content_ref, contentTitle(item)].some((t) => t.toLowerCase().includes(needle))) continue
      const language = contentLanguage(item.content_key)
      const kind = `${contentTypeWords(item.content_type)}${language ? `, ${language}` : ''}`
      byKind.set(kind, [...(byKind.get(kind) ?? []), item])
    }
    return [...byKind].sort(([, a], [, b]) => b.length - a.length)
  }, [items, needle])
  const rows = useMemo(() => groups.flatMap(([, list]) => list), [groups])

  // On a phone the piece has the page, so the browser's Back returns to the list.
  const show = (id: string | null) => setParams((now) => withParam(now, 'issue', id), { replace: wide !== false || id === null || picked !== null, preventScrollReset: true })
  const inHand = usePaneList<ContentIssue>({ rows, idOf: (r) => r.id, picked, scopeKey: `${query}:${needle}`, onPick: show, wide, noun: 'content check' })
  // A link can name one that another status, filter or page holds: it opens all the same.
  const elsewhere = data !== null && picked !== null && (inHand.missing || inHand.row === null)
  const shownId = elsewhere ? picked : wide === false && picked === null ? null : inHand.rowId
  const one = usePageData<ContentIssue>(shownId ? `/v1/admin/content-quality/${shownId}` : null)
  const issue = one.data?.id === shownId ? one.data : elsewhere ? null : inHand.row

  const reloadAll = () => {
    reload()
    reloadStats()
    one.reload()
  }
  useFocusRefresh(reloadAll, { intervalMs: issue && isRegenerating(issue) ? 10_000 : 60_000 })

  // Another filter or page starts a fresh selection, so "Dismiss N selected" never acts on rows out of sight.
  const change = (next: Record<string, string | null>) => {
    setSelected(new Set())
    setParams((now) => Object.entries({ page: null, issue: null, ...next }).reduce((p, [key, value]) => withParam(p, key, value || null), now), { replace: true, preventScrollReset: true })
  }

  const lead = stats ? contentLead(stats) : null
  const canTick = canEditProject && (status === 'open' || status === 'in_review')
  const filter: ContentDismissFilter = {
    status: status === 'in_review' ? 'in_review' : 'open',
    ...(reason ? { reason } : {}),
    ...(type ? { content_type: type } : {}),
    ...(source ? { source: source === NO_SOURCE ? null : source } : {}),
    ...(score ? { score_band: score } : {}),
  }
  const [copied, setCopied] = useState(false)
  const copyRequest = async () => {
    try {
      await navigator.clipboard.writeText(contentIngestRequest(RESOLVED_EXTERNAL_API_URL))
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard writes fail on http:// or when permission is denied; the label stays put.
    }
  }

  const count: Partial<Record<Status, number>> = { open: stats?.openCount, in_review: stats?.inReviewCount, regenerating: stats?.regeneratingCount }
  const never = nothingOpen && history?.total === 0
  const tabs = read.current && !never ? (
    <SegmentedControl<Status>
      appearance="tabs"
      size="sm"
      scrollable
      ariaLabel="Which content checks"
      value={status}
      options={STATUSES.filter((s) => s.id !== 'in_review' || s.id === status || (stats?.inReviewCount ?? 0) > 0).map((s) => ({ ...s, count: count[s.id] || undefined }))}
      onChange={(next) => change({ status: next === 'open' ? null : next })}
    />
  ) : null

  const instead = !read.current ? (
    error ? <ErrorAlert message={error} onRetry={reload} /> : <PanelSkeleton rows={4} label="Loading content checks" inCard={false} />
  ) : nothingOpen && picked === null ? (
    never ? (
      <PageFirstStep
        placement="page"
        title="No content checks yet"
        sentence="Your app tells Mushi Mushi when a piece of AI-written content scores low, gets flagged or gets bad ratings. Copy the request, put your project API key in it, and send it from your app."
        action={{ label: copied ? 'Copied' : 'Copy the request', onClick: () => void copyRequest() }}
        learnMore={{ label: 'What to send', href: docsUrl('/admin/content') }}
        data-testid="content-quality-first-step"
      />
    ) : (
      <div className="flex flex-col items-start gap-1" data-testid="content-quality-all-clear">
        <StatusPill status="passed" label="Nothing open" />
        <EmptyState
          title="No open content checks"
          description={history?.items[0] ? `${pluralizeWithCount(history.total, 'piece')} sent so far, the last ${formatRelative(new Date(history.items[0].created_at))}.` : 'Your app sends the pieces that score low or get flagged.'}
          action={<Btn kind="open" size="sm" variant="ghost" onClick={() => change({ status: 'all' })}>Show past checks</Btn>}
        />
      </div>
    )
  ) : null

  // Every kind and source on this page; the list has no answer that names them all.
  const kinds = [...new Set([...items.map((i) => i.content_type), ...(type ? [type] : [])])].sort()
  const sources = [NO_SOURCE, ...[...new Set([...items.map((i) => i.source), source === NO_SOURCE ? null : source].filter((s): s is string => !!s))].sort()]
  const allTicked = rows.length > 0 && rows.every((r) => selected.has(r.id))
  const tick = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })

  const head = (
    <div className="layout-nested flex shrink-0 flex-col bg-surface-raised">
      {lead && status === 'open' ? (
        <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-rule-subtle px-4 py-1.5 text-sm" data-testid="content-quality-status">
          <p className="min-w-0 flex-1 basis-64 text-fg">{lead.sentence}</p>
          {lead.next === 'flags' && reason !== 'user_flag' ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => change({ reason: 'user_flag' })}>
              Show what users flagged
            </Btn>
          ) : null}
        </div>
      ) : null}
      <div role="toolbar" aria-label="Filter content checks" className="flex flex-wrap items-center gap-2 border-b border-rule-subtle px-4 py-2">
        <Input
          type="search"
          placeholder="Search this page"
          aria-label="Search the names on this page"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          containerClassName="min-w-0 flex-1 basis-40"
        />
        {wide ? null : (
          <Btn kind="quiet" size="sm" variant="ghost" aria-expanded={showFilters} onClick={() => setShowFilters((on) => !on)}>
            Filters{narrowed > 0 ? ` (${narrowed})` : ''}
          </Btn>
        )}
        {wide || showFilters ? (
          <>
            <FilterSelect label="reasons" value={reason} options={Object.keys(REASON_LABELS)} optionLabel={(v) => REASON_LABELS[v] ?? v} onChange={(e) => change({ reason: e.currentTarget.value })} />
            <FilterSelect label="types" value={type} options={kinds} optionLabel={contentTypeWords} onChange={(e) => change({ type: e.currentTarget.value })} />
            <FilterSelect label="sources" value={source} options={sources} optionLabel={(v) => (v === NO_SOURCE ? 'No source' : v)} onChange={(e) => change({ source: e.currentTarget.value })} />
            <FilterSelect label="scores" value={score} options={SCORE_BANDS.map((b) => b.value)} optionLabel={(v) => SCORE_BANDS.find((b) => b.value === v)?.label ?? v} onChange={(e) => change({ score: e.currentTarget.value })} />
          </>
        ) : null}
      </div>
      {canTick && rows.length > 0 ? (
        <ContentBulkDismissBar
          projectId={projectId}
          selectedIds={[...selected]}
          allSelected={allTicked}
          onSelectAll={(on) => setSelected(new Set(on ? rows.map((r) => r.id) : []))}
          matchingTotal={total}
          filter={filter}
          onDismissed={({ dismissed, remaining }) => {
            toast.success(`Dismissed ${pluralizeWithCount(dismissed, 'content check')}`, remaining > 0 ? `${remaining.toLocaleString()} still match. Run it again for the rest.` : undefined)
            if (inHand.rowId) inHand.settled(inHand.rowId)
            change({})
            reload()
            reloadStats()
          }}
        />
      ) : null}
      {error ? <div className="border-b border-rule-subtle px-4 py-3"><ErrorAlert message={error} onRetry={reload} /></div> : null}
    </div>
  )

  const list = !data ? (
    error ? null : <div className="px-4 py-3"><PanelSkeleton rows={4} label="Loading content checks" inCard={false} /></div>
  ) : rows.length === 0 ? (
    <p className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm text-fg-secondary" data-testid="content-quality-no-match">
      {needle && items.length > 0 ? 'Nothing on this page has that in its name.' : 'No content checks here.'}
      {needle || narrowed > 0 ? (
        <Btn kind="open" size="sm" variant="ghost" onClick={() => {
          setSearch('')
          change(Object.fromEntries(FILTERS.map((f) => [f, null])))
        }}>
          Clear the filters
        </Btn>
      ) : null}
    </p>
  ) : (
    <>
      {groups.map(([kind, issues]) => (
        <PaneGroup key={kind} title={kind} count={issues.length}>
          <ul aria-label={kind}>
            {issues.map((item) => {
              const state = contentState(item)
              const reading = contentReading(item)
              return (
                <PaneItem
                  key={item.id}
                  id={item.id}
                  name={contentTitle(item)}
                  at={item.created_at}
                  current={wide === true && !elsewhere && inHand.rowId === item.id}
                  to={{ search: withParam(params, 'issue', item.id).toString() }}
                  onPick={() => inHand.pick(item.id)}
                  tick={canTick ? { on: selected.has(item.id), onChange: (on) => tick(item.id, on) } : undefined}
                  data-testid="content-issue-row"
                >
                  {/* On a tab of one state the tab says it. */}
                  {status === 'all' || state.label === 'Regeneration failed' || state.label === 'No answer' ? <StatusPill status={state.status} label={state.label} strike={false} /> : null}
                  <span>{contentReasonWords(item)}</span>
                  {/* The number stands beside it; the bar lets the eye find the worst of fifty. */}
                  {reading != null ? (
                    <span className="ml-auto h-1.5 w-16 shrink-0 self-center overflow-hidden rounded-full bg-surface-overlay" aria-hidden="true" data-testid="content-reading-bar">
                      <span className="block h-full rounded-full bg-fg-secondary" style={{ width: `${Math.round(reading * 100)}%` }} />
                    </span>
                  ) : null}
                </PaneItem>
              )
            })}
          </ul>
        </PaneGroup>
      ))}
      {total > PAGE_SIZE ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 text-sm text-fg-secondary" data-testid="content-quality-pages">
          <span className="tabular-nums">{((page - 1) * PAGE_SIZE + 1).toLocaleString()}–{Math.min(page * PAGE_SIZE, total).toLocaleString()} of {total.toLocaleString()}</span>
          <span className="ml-auto flex gap-2">
            <Btn kind="open" glyph="none" size="sm" variant="ghost" disabled={page === 1} onClick={() => change({ page: page === 2 ? null : String(page - 1) })}>
              Previous
            </Btn>
            <Btn kind="open" glyph="none" size="sm" variant="ghost" disabled={page * PAGE_SIZE >= total} onClick={() => change({ page: String(page + 1) })}>
              Next
            </Btn>
          </span>
        </div>
      ) : null}
    </>
  )

  return (
    <Frame tabs={tabs}>
      <PaneBody
        bodyRef={bodyRef}
        wide={wide}
        instead={instead}
        id="content"
        listName="content check list"
        listRef={inHand.listRef}
        listTestId="content-quality-list"
        head={head}
        list={list}
        label="The selected content check"
        itemId={shownId}
        pane={
          issue ? (
            <IssuePane
              key={issue.id}
              issue={issue}
              gone={inHand.gone && !elsewhere}
              locked={!canEditProject}
              onChanged={reloadAll}
              onSettled={(id) => {
                inHand.settled(id)
                show(null)
                reloadAll()
              }}
            />
          ) : elsewhere ? (
            one.error ? <ErrorAlert title="This content check could not be opened" message={one.error} onRetry={one.reload} /> : <PanelSkeleton rows={3} label="Loading the content check" inCard={false} />
          ) : null
        }
        back={picked ? { label: 'Back to content checks', noun: 'content check', onBack: () => show(null), onPrevious: elsewhere ? undefined : inHand.onPrevious, onNext: elsewhere ? undefined : inHand.onNext } : null}
      />
    </Frame>
  )
}
