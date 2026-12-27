/**
 * FILE: apps/admin/src/components/inventory/MapLiveCard.tsx
 * PURPOSE: Map the app from its live site, with no SDK: a crawl reads the pages and Claude drafts the user
 *          stories. Shows today's budget, the crawl that runs and the last ones. `?map=1` opens the form.
 *
 * Data: GET /v1/admin/inventory/:pid/map-runs, GET /v1/admin/projects/:pid/site-watch (the known address)
 * Writes: POST /v1/admin/inventory/:pid/map-from-live (Firecrawl credits and one AI run)
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { LINK_ACCENT } from '../../lib/chipTone'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { LIVE_RUN_POLL_MS, tabVisible } from '../../lib/useFocusRefresh'
import { usePageData } from '../../lib/usePageData'
import { withParam } from '../../lib/usePaneList'
import { StatusPill, type RunStatus } from '../signal/StatusMark'
import { Btn, ErrorAlert, Section } from '../ui'
import { MapLiveDrawer, type MapLiveValues } from './MapLiveDrawer'

interface MapRun {
  id: string
  status: 'pending' | 'running' | 'completed' | 'failed'
  base_url: string
  pages_crawled: number | null
  proposal_id: string | null
  started_at?: string | null
  error_message: string | null
  crawl_summary?: { refinement_skipped?: unknown } | null
}

interface Quota {
  runsToday: number
  pagesToday: number
  maxRuns: number
  maxPages: number
}

const RUN_STATE: Record<MapRun['status'], { status: RunStatus; word: string }> = {
  pending: { status: 'running', word: 'Starting' },
  running: { status: 'running', word: 'Running' },
  completed: { status: 'passed', word: 'Done' },
  failed: { status: 'failed', word: 'Failed' },
}

/** A crawl of the most pages is done long before this; after it the card says that no answer came. */
const CRAWL_LATE_MS = 20 * 60_000

export function MapLiveCard({ projectId, locked, first, className, onDraft }: {
  projectId: string
  /** Why it cannot be started here; null when it can. */
  locked: string | null
  /** It is the next step of the page. */
  first: boolean
  className?: string
  onDraft: (proposalId: string) => void
}) {
  const toast = useToast()
  const [params, setParams] = useSearchParams()
  // "Map my live site" on the empty User stories page opens this form at once.
  const [form, setForm] = useState(() => params.get('map') === '1' && locked === null)
  /** The crawl started here: its draft opens when it is done. */
  const [mine, setMine] = useState<string | null>(null)
  // The address the site watch uses, or the one Mushi Mushi knows from the app, so nobody types it again.
  const site = usePageData<{ watch: { base_url?: string | null } | null; suggestedUrl: string | null }>(`/v1/admin/projects/${projectId}/site-watch`, { deps: [projectId] })
  const { data, error, reload } = usePageData<{ runs: MapRun[]; quota?: Quota }>(`/v1/admin/inventory/${projectId}/map-runs`, { deps: [projectId] })
  const runs = data?.runs ?? []
  const latest = runs[0]
  const active = latest && (latest.status === 'pending' || latest.status === 'running') ? latest : null
  const late = Boolean(active?.started_at) && Date.now() - Date.parse(active!.started_at!) > CRAWL_LATE_MS
  const quota = data?.quota
  const spent = quota ? quota.runsToday >= quota.maxRuns || quota.pagesToday >= quota.maxPages : false

  const polling = active !== null || mine !== null
  const again = useRef(reload)
  again.current = reload
  useEffect(() => {
    if (!polling) return
    const timer = setInterval(() => {
      if (tabVisible()) again.current()
    }, LIVE_RUN_POLL_MS)
    return () => clearInterval(timer)
  }, [polling])

  const watched = mine ? runs.find((r) => r.id === mine) : undefined
  useEffect(() => {
    if (!watched || watched.status === 'pending' || watched.status === 'running') return
    setMine(null)
    if (watched.status === 'completed' && watched.proposal_id) onDraft(watched.proposal_id)
    if (watched.status === 'failed') toast.push({ tone: 'error', message: 'The crawl failed', description: watched.error_message ?? 'No reason was given.' })
  }, [watched, onDraft, toast])

  const close = useCallback(() => {
    setForm(false)
    // Without this, a reload opened the form again.
    setParams((now) => withParam(now, 'map', null), { replace: true, preventScrollReset: true })
  }, [setParams])

  const start = async ({ baseUrl, maxPages, refine }: MapLiveValues) => {
    const res = await apiFetch<{ runId: string }>(`/v1/admin/inventory/${projectId}/map-from-live`, {
      method: 'POST',
      body: JSON.stringify({ base_url: baseUrl, max_pages: maxPages, provider: 'firecrawl', cursor_cloud_refine: refine }),
    })
    reload()
    if (res.ok && res.data) {
      setMine(res.data.runId)
      close()
      toast.success('Crawl started', 'The draft opens here when it is written.')
      return
    }
    if (res.error?.code === 'QUOTA_EXCEEDED') {
      toast.push({ tone: 'warn', message: 'Today’s crawl budget is used up', description: res.error.message ?? 'It starts again at 00:00 UTC.' })
      return
    }
    toast.push({ tone: 'error', message: 'The crawl did not start', description: res.error?.message ?? 'Try again in a moment.' })
  }

  return (
    <div data-testid="mushi-live-crawl-card">
      <Section id="map-live" title="Map from live app" className={className}>
        <div className="flex flex-col gap-3 text-sm">
          <p className="max-w-reading text-fg-secondary">A crawl reads your live pages and Claude drafts your user stories. No SDK needed.</p>
          {active ? (
            <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <StatusPill status="running" label={active.status === 'running' && active.pages_crawled != null ? `${active.pages_crawled} pages read` : 'Starting the crawl'} />
              <span className="min-w-0 text-fg-secondary wrap-anywhere">{active.base_url}</span>
              {late ? <span className="w-full max-w-reading text-fg" data-testid="map-live-late">No answer for over 20 minutes. It may still come. If not, check that your site is up.</span> : null}
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              {locked ? null : <Btn kind="run" size="sm" variant={first ? 'primary' : 'ghost'} disabled={spent} title={spent ? 'Today’s crawl budget is used up' : undefined} onClick={() => setForm(true)}>
                Map my live site
              </Btn>}
              {quota ? <span className="tabular-nums text-fg-secondary" data-testid="map-live-quota">Today: {quota.pagesToday} of {quota.maxPages} pages, {quota.runsToday} of {quota.maxRuns} crawls</span> : null}
            </div>
          )}
          {spent ? (
            <p className="max-w-reading text-fg" data-testid="map-live-spent">
              Today’s crawl budget is used up. It starts again at 00:00 UTC{locked ? null : <>, or <Link to="/settings?tab=general" className={LINK_ACCENT}>raise the limit</Link></>}.
            </p>
          ) : null}
          {error && !data ? <ErrorAlert message={error} onRetry={reload} /> : null}
          {runs.length > 0 && !(active && runs.length === 1) ? (
            <div className="flex flex-col gap-1">
              <h4 className="font-semibold text-fg">Last crawls</h4>
              <ul className="divide-y divide-rule-subtle">
                {runs.filter((r) => r !== active).slice(0, 5).map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                    <StatusPill status={RUN_STATE[r.status].status} label={RUN_STATE[r.status].word} />
                    <span className="min-w-0 flex-1 text-fg wrap-anywhere">
                      {r.base_url}
                      {r.status === 'failed' && r.error_message ? <span className="block text-fg-secondary">{r.error_message}</span> : null}
                      {typeof r.crawl_summary?.refinement_skipped === 'string' ? <span className="block text-fg-secondary">Not refined by Cursor: {r.crawl_summary.refinement_skipped}</span> : null}
                    </span>
                    {r.status === 'completed' && r.proposal_id ? <Btn kind="open" size="sm" variant="ghost" onClick={() => onDraft(r.proposal_id!)}>Open draft</Btn> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </Section>
      {form ? (
        <MapLiveDrawer
          knownUrl={site.data?.watch?.base_url ?? site.data?.suggestedUrl ?? ''}
          pagesLeft={quota ? Math.max(0, quota.maxPages - quota.pagesToday) : null}
          spent={spent}
          onStart={start}
          onClose={close}
        />
      ) : null}
    </div>
  )
}
