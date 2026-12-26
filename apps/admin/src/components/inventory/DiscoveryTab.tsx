/**
 * FILE: apps/admin/src/components/inventory/DiscoveryTab.tsx
 * PURPOSE: Discovery on /inventory: what the SDK saw people open in the app, and the drafts Claude writes
 *          from it. Beside it, the two ways that need no SDK: map the live site, and watch it daily.
 *
 * Data: GET /v1/admin/inventory/:pid/discovery and …/proposals
 * Writes: POST …/propose (one AI run). The draft itself is decided in ProposalReviewModal.
 */

import { useState, type ReactNode } from 'react'
import { PageLoadError } from '../PageLoadError'
import { CiNotChecked } from '../ci/CiNotChecked'
import { CountVisitsOffNotice } from '../CountVisitsOffNotice'
import { IconChevronDown } from '../icons'
import { StatusPill, type RunStatus } from '../signal/StatusMark'
import { Btn, ErrorAlert, PageColumns, PanelGroup, RelativeTime, Section } from '../ui'
import { CodeBlock } from '../ui/CodeBlock'
import { HelpNote } from '../ui/HelpNote'
import { useReadTimedOut } from '../../lib/ciReadTimeout'
import { useCountVisitsOff } from '../../lib/countVisits'
import { useRealtimeReload } from '../../lib/realtime'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { usePageData } from '../../lib/usePageData'
import { discoverySnippet } from './inventoryView'
import { MapLiveCard } from './MapLiveCard'
import { ProposalReviewModal } from './ProposalReviewModal'
import { SiteWatchCard } from './SiteWatchCard'

interface SeenRoute {
  route: string
  latest_title: string | null
  latest_dom_summary: string | null
  observation_count: number
  observed_testids: string[]
  observed_apis: string[]
  distinct_users: number
  last_seen_at: string
}

interface DiscoveryPayload {
  routes: SeenRoute[]
  total_events: number
  ready_to_propose: boolean
}

interface Draft {
  id: string
  status: 'draft' | 'accepted' | 'discarded'
  llm_model: string
  observation_count: number
  created_at: string
  decided_at: string | null
}

interface Props {
  projectId: string
  /** Called after a draft is accepted, so the page reads its map again. */
  onAccepted: () => void
  /** Why nothing can be started here; null when it can. */
  locked?: string | null
}

const NEEDED = { routes: 3, events: 10 }
const FIRST = 40
const DAY_MS = 86_400_000
/** The first section of a column: the panel's edge is its rule. Under the aside (a phone) it keeps its own. */
const TOP = 'border-t-0 pt-0'
const UNDER_ASIDE = '@4xl:border-t-0 @4xl:pt-0'

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`

export function DiscoveryTab({ projectId, onAccepted, locked = null }: Props) {
  const toast = useToast()
  const discovery = usePageData<DiscoveryPayload>(`/v1/admin/inventory/${projectId}/discovery`, { deps: [projectId] })
  const proposals = usePageData<{ proposals: Draft[] }>(`/v1/admin/inventory/${projectId}/proposals`, { deps: [projectId] })
  const { visitsOff } = useCountVisitsOff(projectId)
  const [generating, setGenerating] = useState(false)
  const [openDraft, setOpenDraft] = useState<string | null>(null)

  useRealtimeReload(['inventory_proposals', 'discovery_events'], () => {
    proposals.reload()
    discovery.reload()
  }, { debounceMs: 800, enabled: true, projectId })

  const generate = async () => {
    setGenerating(true)
    try {
      const res = await apiFetch<{ proposalId: string; routeCount: number; storyCount: number }>(
        `/v1/admin/inventory/${projectId}/propose`,
        { method: 'POST', body: '{}' },
      )
      if (res.ok && res.data) {
        toast.success('Draft ready', `Claude wrote ${plural(res.data.storyCount, 'story', 'stories')} from ${plural(res.data.routeCount, 'page')}.`)
        proposals.reload()
        setOpenDraft(res.data.proposalId)
      } else {
        toast.push({ tone: 'error', message: 'The draft was not written', description: res.error?.message ?? 'Try again in a moment.' })
      }
    } finally {
      setGenerating(false)
    }
  }

  const data = discovery.data
  // Never an endless "Reading…": after 10 s, "not checked" with Retry.
  const firstRead = useReadTimedOut(discovery.loading && !data && !discovery.error)
  const drafts = proposals.data?.proposals ?? []
  const waiting = drafts.find((p) => p.status === 'draft')
  const routes = data?.routes ?? []
  const events = data?.total_events ?? 0
  // Zero events: discoverInventory is off, or nobody opened a page since it was turned on.
  const zero = data != null && events === 0

  return (
    <PanelGroup data-testid="mushi-discovery-tab">
      {/* "Count visits" off: the server stores no page it finds, whatever the SDK is set to. */}
      {visitsOff && data ? <CountVisitsOffNotice projectId={projectId} hasOlder={!zero} /> : null}
      <PageColumns
        // With nothing seen yet, the way that needs no SDK comes first on a phone.
        asideFirst={zero}
        asideLabel="Without the SDK"
        aside={
          <>
            <MapLiveCard
              projectId={projectId}
              locked={locked}
              first={zero && !waiting}
              className={zero ? TOP : UNDER_ASIDE}
              onDraft={(id) => {
                setOpenDraft(id)
                proposals.reload()
              }}
            />
            <SiteWatchCard projectId={projectId} locked={locked} />
          </>
        }
      >
        {discovery.error ? (
          <PageLoadError error={discovery.error} onRetry={discovery.reload} resource="discovery data" />
        ) : !data ? (
          firstRead.timedOut ? (
            <CiNotChecked
              what="Discovery"
              testId="discovery-not-checked"
              onRetry={() => {
                firstRead.restart()
                discovery.reload()
              }}
            />
          ) : (
            <p role="status" className="text-sm text-fg-muted">Reading what the SDK has seen…</p>
          )
        ) : (
          <>
            {!(zero && visitsOff) || waiting ? (
              <NextStep
                routes={routes}
                events={events}
                ready={data.ready_to_propose}
                waiting={waiting}
                generating={generating}
                locked={locked}
                projectId={projectId}
                onGenerate={() => void generate()}
                onOpen={setOpenDraft}
              />
            ) : null}
            {proposals.error && !proposals.data ? <ErrorAlert message={proposals.error} onRetry={proposals.reload} /> : null}
            {drafts.length > 0 ? <Drafts drafts={drafts} onOpen={setOpenDraft} /> : null}
            {routes.length > 0 ? <SeenPages routes={routes} /> : null}
          </>
        )}
      </PageColumns>
      {openDraft ? (
        <ProposalReviewModal
          projectId={projectId}
          proposalId={openDraft}
          locked={locked}
          onClose={() => setOpenDraft(null)}
          onAccepted={() => {
            setOpenDraft(null)
            proposals.reload()
            onAccepted()
          }}
          onDiscarded={() => {
            setOpenDraft(null)
            proposals.reload()
          }}
        />
      ) : null}
    </PanelGroup>
  )
}

/** Where the drafting stands, and the one thing to do about it. */
function NextStep({ routes, events, ready, waiting, generating, locked, projectId, onGenerate, onOpen }: {
  routes: readonly SeenRoute[]
  events: number
  ready: boolean
  waiting?: Draft
  generating: boolean
  locked: string | null
  projectId: string
  onGenerate: () => void
  onOpen: (id: string) => void
}) {
  const newest = routes.reduce<string | null>((max, r) => (max === null || r.last_seen_at > max ? r.last_seen_at : max), null)
  const quiet = newest !== null && Date.now() - new Date(newest).getTime() > DAY_MS
  const seen = events > 0 ? (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-fg-secondary" data-testid="discovery-seen">
      <span className="tabular-nums">{plural(events, 'page view')} on {plural(routes.length, 'page')} in 30 days</span>
      {newest ? <StatusPill status={quiet ? 'waiting' : 'passed'} label={<>Last one <RelativeTime value={newest} /></>} /> : null}
    </p>
  ) : null

  if (events === 0 && !waiting) {
    return (
      <Section title="Learn from real visits" className={UNDER_ASIDE}>
        <div className="flex flex-col gap-3 text-sm">
          <p className="font-medium text-fg" data-testid="discovery-zero">No page views seen yet: discoverInventory is off</p>
          <HelpNote label="How to turn it on">
            Your SDK can be connected and still send nothing here: discovery is its own switch. Turn on <code>discoverInventory</code> in the{' '}
            <code>mushi-mushi</code> setup you already have. Each page view then sends its route, title, data-testids and API calls; after{' '}
            {NEEDED.routes} pages and {NEEDED.events} views Claude can draft your stories.
          </HelpNote>
          <CodeBlock title="View the setup code" language="typescript" code={discoverySnippet(projectId)} data-testid="discovery-snippet" />
        </div>
      </Section>
    )
  }

  const act = (label: ReactNode, first: boolean) => locked ? null : (
    <Btn kind="run" size="sm" variant={first ? 'primary' : 'ghost'} loading={generating} disabled={generating} title="One AI run. Nothing changes until you accept the draft." onClick={onGenerate} data-testid="mushi-discovery-generate">
      {label}
    </Btn>
  )
  return (
    <Section className={waiting && events === 0 ? UNDER_ASIDE : TOP} title={waiting ? (locked ? 'A draft waits for an answer' : 'Your draft is ready to review') : ready ? (locked ? 'Enough visits for a draft' : 'Ready to draft your stories') : 'A few more visits first'}>
      <div className="flex flex-col gap-3 text-sm">
        {seen}
        <p className="max-w-reading text-fg-secondary">
          {waiting ? (
            <>Written <RelativeTime value={waiting.created_at} />. Nothing changes until {locked ? 'somebody accepts' : 'you accept'} it.</>
          ) : ready ? (
            locked ? 'Claude can now read these pages and draft the user stories.' : 'Claude reads these pages and drafts your user stories. You review the draft before it counts.'
          ) : (
            `A draft needs ${NEEDED.routes} pages and ${NEEDED.events} views. Open your app and click through it.`
          )}
        </p>
        {waiting || ready ? (
          <div className="flex flex-wrap items-center gap-2">
            {waiting ? <Btn kind="open" size="sm" variant="primary" onClick={() => onOpen(waiting.id)}>{locked ? 'Read the draft' : 'Review the draft'}</Btn> : null}
            {ready ? act(generating ? 'Writing the draft…' : waiting ? 'Draft again' : 'Draft my stories', !waiting) : null}
          </div>
        ) : null}
      </div>
    </Section>
  )
}

const DRAFT_STATE: Record<Draft['status'], { status: RunStatus; word: string }> = {
  draft: { status: 'waiting', word: 'To review' },
  accepted: { status: 'passed', word: 'Accepted' },
  discarded: { status: 'cancelled', word: 'Discarded' },
}

const ROW = 'grid min-h-11 w-full items-start gap-x-3 py-2 text-left hover:bg-surface-overlay/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60'

function Drafts({ drafts, onOpen }: { drafts: readonly Draft[]; onOpen: (id: string) => void }) {
  return (
    <Section title="Drafts">
      <ul className="divide-y divide-rule-subtle text-sm">
        {drafts.map((d) => {
          const s = DRAFT_STATE[d.status]
          return (
            <li key={d.id}>
              <button type="button" onClick={() => onOpen(d.id)}
                // mushi-mushi-allowlist: the first column is one width, so every name starts at the same x
                className={`${ROW} grid-cols-[7.5rem_minmax(0,1fr)_auto]`} data-testid="discovery-draft">
                <span className="flex h-5 items-center"><StatusPill status={s.status} label={s.word} strike={false} /></span>
                <span className="min-w-0">
                  <span className="block text-fg">Written <RelativeTime value={d.created_at} /></span>
                  <span className="block text-fg-secondary wrap-anywhere">
                    {plural(d.observation_count, 'page')} · {d.llm_model}
                    {d.decided_at && d.status !== 'draft' ? <> · decided <RelativeTime value={d.decided_at} /></> : null}
                  </span>
                </span>
                <span aria-hidden="true" className="text-fg-muted">›</span>
              </button>
            </li>
          )
        })}
      </ul>
    </Section>
  )
}

function SeenPages({ routes }: { routes: readonly SeenRoute[] }) {
  const [all, setAll] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const sorted = [...routes].sort((a, b) => b.observation_count - a.observation_count)
  const shown = all ? sorted : sorted.slice(0, FIRST)
  return (
    <Section title="Pages the SDK has seen">
      <ul className="divide-y divide-rule-subtle text-sm" data-testid="discovery-pages">
        {shown.map((r) => {
          const expanded = open === r.route
          const title = r.latest_title ?? r.latest_dom_summary
          return (
            <li key={r.route}>
              <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : r.route)}
                // mushi-mushi-allowlist: the name takes the rest of the row, the numbers their own width
                className={`${ROW} grid-cols-[minmax(0,1fr)_auto_auto]`}>
                <span className="min-w-0">
                  <code className="block text-fg wrap-anywhere">{r.route}</code>
                  {title ? <span className="block truncate text-fg-secondary">{title}</span> : null}
                </span>
                <span className="text-right whitespace-nowrap tabular-nums text-fg">
                  {plural(r.observation_count, 'view')}
                  <span className="block text-fg-secondary">{plural(r.distinct_users, 'person', 'people')}</span>
                </span>
                <span className="flex h-5 items-center"><IconChevronDown size={14} className={`text-fg-muted motion-safe:transition-transform ${expanded ? 'rotate-180' : ''}`} /></span>
              </button>
              {expanded ? (
                <dl
                  // mushi-mushi-allowlist: label column / value column, so the values start at one x
                  className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1.5 pt-1 pb-4">
                  <dt className="text-fg-secondary">Test ids</dt>
                  <dd className="text-fg"><Names of={r.observed_testids} none="No data-testid seen on this page yet." /></dd>
                  <dt className="text-fg-secondary">API calls</dt>
                  <dd className="text-fg"><Names of={r.observed_apis} none="No call to your own API seen on this page yet." /></dd>
                </dl>
              ) : null}
            </li>
          )
        })}
      </ul>
      {shown.length < sorted.length ? (
        <Btn kind="open" glyph="down" size="sm" variant="ghost" onClick={() => setAll(true)}>
          Show {sorted.length - FIRST} more
        </Btn>
      ) : null}
    </Section>
  )
}

function Names({ of, none }: { of: readonly string[]; none: string }) {
  if (of.length === 0) return <span className="text-fg-secondary">{none}</span>
  return <span className="flex flex-wrap gap-x-3 gap-y-0.5">{of.map((n) => <code key={n} className="wrap-anywhere">{n}</code>)}</span>
}
