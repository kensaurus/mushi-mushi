/**
 * FILE: apps/admin/src/components/inventory/SiteWatchCard.tsx
 * PURPOSE: "Watch your live site" (ADR 0024; a marked page list, not a
 *          crawl, ADR 0059). Turns a daily Firecrawl check of the app's live
 *          pages on or off. A page that errors, 404s, fails to load or turns blank becomes a bug
 *          report before a user finds it. Billed to the project's Firecrawl
 *          key; lists the pages that are broken right now.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn, Section } from '../ui'
import { ConfirmDialog } from '../ConfirmDialog'
import { RunLine } from '../signal/RunLine'
import { StatusPill, type RunStatus } from '../signal/StatusMark'
import { apiFetch } from '../../lib/supabase'
import { LINK_ACCENT } from '../../lib/chipTone'
import { useToast } from '../../lib/toast'
import { useFollowRun } from '../../lib/useFollowRun'
import { usePageData } from '../../lib/usePageData'
import { useReadTimedOut } from '../../lib/ciReadTimeout'
import { CiNotChecked } from '../ci/CiNotChecked'
import { relativeTime } from '../../lib/setupGuideSteps'
import { SITE_WATCH_ANCHOR } from '../../lib/homeConnectHref'
import { checkOutcomeLine, type CheckRun } from '../../lib/checkOutcome'
import { HelpNote } from '../ui/HelpNote'
import { creditRange, SiteWatchDrawer } from './SiteWatchDrawer'

interface SiteWatch {
  id: string
  base_url: string
  page_limit: number
  status: 'active' | 'paused' | 'error'
  last_checked_at: string | null
  last_summary: { totalPages?: number; actualCredits?: number | null; blocked?: number | null } | null
  last_error: string | null
  /** The last check as passed, failed or did not run (server check-outcome.ts); absent from an older server. */
  last_run?: CheckRun
  estimated_credits_per_month: number | null
}

interface OpenPage {
  id: string
  url: string
  problem: 'http_error' | 'load_error' | 'judged_broken'
  status_code: number | null
  detail: string | null
  last_seen_at: string
  report_id: string | null
}

interface SiteWatchResponse {
  watch: SiteWatch | null
  openPages: OpenPage[]
  suggestedUrl: string | null
  firecrawlReady: boolean
}

/** The watch's state, drawn and named. */
function watchState(watch: SiteWatch | null, loading: boolean, unread: boolean): { status: RunStatus; label: string } {
  // A read that failed or never answered is "not checked", never an endless "loading" (round 3).
  if (unread) return { status: 'idle', label: 'Not checked' }
  if (loading) return { status: 'idle', label: 'Loading' }
  if (!watch) return { status: 'idle', label: 'Off' }
  if (watch.status === 'error') return { status: 'failed', label: 'Needs attention' }
  if (watch.status === 'paused') return { status: 'paused', label: 'Paused' }
  // Switched on is not "fine": a check that failed or never ran is no green mark.
  if (watch.last_run?.state === 'failed') return { status: 'waiting', label: 'On, but the last check failed' }
  if (watch.last_run?.state === 'did_not_run') return { status: 'idle', label: 'On, but the last check did not run' }
  return { status: 'passed', label: 'On, checks once a day' }
}

function pathOf(url: string): string {
  try {
    const u = new URL(url)
    return `${u.pathname}${u.search}` || '/'
  } catch {
    return url
  }
}

/**
 * Pages the site's bot protection stopped: not checked, so said, never folded into "Nothing broken"
 * (report 7ad68429, r8 walk (b)). Empty when none.
 * @internal Exported for tests.
 */
export function siteWatchBlockedLine(blocked: number | null | undefined): string {
  const n = Math.max(0, Number(blocked ?? 0) || 0)
  if (n === 0) return ''
  return `${n} ${n === 1 ? 'page was' : 'pages were'} not checked: the site's bot protection stopped the check.`
}

/**
 * What the newest check that did run found. While the check after it failed or did not run, nothing here
 * is about now, so it says "then" (2027-01-02: 21 days old, and "Nothing broken right now").
 */
function lastGoodCheckLine(ago: string, pages: number, broken: number, blocked: string, stale: boolean): string {
  const found = `${broken > 0 ? broken : 'nothing'} broken ${stale ? 'then' : 'right now'}.`
  return `${stale ? 'Last good check' : 'Last check'} ${ago}: ${pages} pages, ${found}${blocked ? ` ${blocked}` : ''}`
}

/** A check reads at most 100 pages. */
const CHECK_LIMIT_MS = 10 * 60_000

export function SiteWatchCard({ projectId, locked = null }: { projectId: string; /** Why nothing can be changed here; null when it can. */ locked?: string | null }) {
  const toast = useToast()
  const state = usePageData<SiteWatchResponse>(`/v1/admin/projects/${projectId}/site-watch`, { deps: [projectId] })
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState<null | 'save' | 'run' | 'off'>(null)
  const [confirmOff, setConfirmOff] = useState(false)

  const data = state.data
  const watch = data?.watch ?? null
  const waiting = state.loading && !data && !state.error
  const wait = useReadTimedOut(waiting)
  const unread = !data && (!!state.error || wait.timedOut)
  const checkedAt = data ? (watch?.last_checked_at ?? null) : undefined
  const check = useFollowRun({ mark: checkedAt, read: state.reload, limitMs: CHECK_LIMIT_MS })
  async function save(values: { baseUrl: string; pageLimit: number }) {
    setBusy('save')
    const res = await apiFetch<{ estimatedCreditsPerMonth: number | null }>(`/v1/admin/projects/${projectId}/site-watch`, {
      method: 'PUT',
      body: JSON.stringify(values),
    })
    setBusy(null)
    if (!res.ok) {
      toast.error('The watch was not saved', res.error?.message ?? 'Retry in a moment.')
      return
    }
    toast.success(
      watch ? 'Watch updated' : 'Watching your live site',
      'The next daily check runs at 01:30 UTC. Press "Check now" to run one sooner.',
    )
    setEditing(false)
    state.reload()
  }

  async function runNow() {
    setBusy('run')
    const res = await apiFetch(`/v1/admin/projects/${projectId}/site-watch/run`, { method: 'POST' })
    setBusy(null)
    if (!res.ok) {
      toast.error('The check did not start', res.error?.message ?? 'Retry in a moment.')
      return
    }
    check.start(checkedAt)
  }

  async function turnOff() {
    setBusy('off')
    const res = await apiFetch(`/v1/admin/projects/${projectId}/site-watch`, { method: 'DELETE' })
    setBusy(null)
    setConfirmOff(false)
    if (!res.ok) {
      toast.error('The watch was not turned off', res.error?.message ?? 'Retry in a moment.')
      return
    }
    toast.success('Watch turned off', 'Firecrawl no longer checks this site. Existing reports stay.')
    state.reload()
  }

  const lastChecked = relativeTime(watch?.last_checked_at)
  const summary = watch?.last_summary
  // Count from the open list, not the last check: a page fixed or skipped
  // since then would otherwise still show as broken.
  const openCount = data?.openPages.length ?? 0

  const stale = watch?.last_run ? watch.last_run.state !== 'passed' : Boolean(watch?.last_error)
  /** The line under it says what is wrong; a key or credits are put right in Settings. */
  const keyTrouble = Boolean(watch?.last_run && stale && (data?.firecrawlReady === false || /\b(key|credits)\b/i.test(watch.last_run.reason ?? '')))

  const now = watchState(watch, waiting, unread)

  return (
    <div data-testid="mushi-site-watch-card">
      <Section id={SITE_WATCH_ANCHOR} title="Watch your live site">
        <div className="flex flex-col gap-3 text-sm">
          <StatusPill status={now.status} label={now.label} />
          {unread ? (
            <CiNotChecked
              what="Site watch"
              testId="site-watch-not-checked"
              onRetry={() => {
                wait.restart()
                state.reload()
              }}
            />
          ) : null}
          <HelpNote label="What it checks">
            Firecrawl checks your live pages once a day. A page that errors, 404s, fails to load or turns blank becomes a
            bug report before a user finds it.
          </HelpNote>
          {state.error ? <p role="alert" className="text-danger">The watch could not be read: {state.errorMessage ?? state.error}</p> : null}
          {data && !data.firecrawlReady && !keyTrouble ? (
            <p className="max-w-reading text-fg">
              Needs a Firecrawl key{locked ? null : <>: <Link to="/settings?tab=byok" className={LINK_ACCENT}>add one in Settings, AI keys</Link></>}. One shared with all your apps works too.
            </p>
          ) : null}
          {watch ? (
            <div className="flex max-w-reading flex-col gap-1 text-fg-secondary">
              <p>
                Watching <span className="text-fg wrap-anywhere">{watch.base_url}</span>, up to {watch.page_limit} pages a day:{' '}
                {watch.estimated_credits_per_month
                  ? `up to ${watch.estimated_credits_per_month.toLocaleString()}`
                  : creditRange(watch.page_limit)}{' '}
                Firecrawl credits a month
              </p>
              <p>
                {lastChecked
                  ? lastGoodCheckLine(lastChecked, summary?.totalPages ?? 0, openCount, siteWatchBlockedLine(summary?.blocked), stale)
                  : 'No check read yet. The next daily check runs at 01:30 UTC' + (locked ? '.' : ', or press Check now.')}
              </p>
              {/* Did not run is not failed (G5, review 2026-12-14 M3): out of credits reads grey, with its reason. */}
              {watch.last_run ? (
                watch.last_run.state === 'passed' ? null : (
                  <p className={watch.last_run.state === 'failed' ? 'text-warn-foreground' : 'text-fg-secondary'} data-testid="site-watch-last-run" data-state={watch.last_run.state}>
                    {checkOutcomeLine(watch.last_run)}
                    {keyTrouble && !locked ? <> <Link to="/settings?tab=byok" className={LINK_ACCENT}>Open AI keys</Link></> : null}
                  </p>
                )
              ) : (
                watch.last_error && <p className="text-warn-foreground">{watch.last_error}</p>
              )}
            </div>
          ) : null}
          {data && !locked && (data.firecrawlReady || watch) ? (
            <div className="flex flex-wrap items-center gap-2">
              {watch && data.firecrawlReady ? (
                <>
                  <Btn kind="run" size="sm" variant="ghost" loading={busy === 'run'} disabled={busy === 'run' || check.state === 'running'} onClick={() => void runNow()}>
                    Check now
                  </Btn>
                  <Btn kind="open" size="sm" variant="ghost" onClick={() => setEditing(true)}>
                    Change
                  </Btn>
                </>
              ) : null}
              {watch ? (
                <Btn kind="destructive" glyph="stop" size="sm" variant="ghost" onClick={() => setConfirmOff(true)}>
                  Turn off
                </Btn>
              ) : (
                <Btn kind="open" size="sm" variant="ghost" onClick={() => setEditing(true)}>
                  Turn on
                </Btn>
              )}
            </div>
          ) : null}
          <RunLine
            testId="site-watch-run"
            state={check.state}
            running="Checking your live pages now. This takes one to three minutes."
            ended={{ status: 'idle', text: 'This check has ended. Its result is above.' }}
            late="No result from this check yet. The daily check still runs at 01:30 UTC."
          />
          {data && data.openPages.length > 0 ? (
            <div className="flex flex-col gap-1">
              <h4 className="font-semibold text-fg">Broken right now</h4>
              <ul className="divide-y divide-rule-subtle">
                {data.openPages.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2">
                    <span className="min-w-0 flex-1 basis-48">
                      <a href={p.url} target="_blank" rel="noopener noreferrer" className="text-fg wrap-anywhere hover:underline">{pathOf(p.url)}</a>
                      <span className="block text-fg-secondary">{p.detail ?? p.problem.replace(/_/g, ' ')}</span>
                    </span>
                    {p.report_id ? <Link to={`/reports/${p.report_id}`} className={LINK_ACCENT}>Open bug</Link> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </Section>
      {editing ? (
        <SiteWatchDrawer
          on={watch !== null}
          url={watch?.base_url ?? data?.suggestedUrl ?? ''}
          pages={watch?.page_limit ?? 25}
          saving={busy === 'save'}
          onSave={(values) => void save(values)}
          onClose={() => setEditing(false)}
        />
      ) : null}
      {confirmOff && (
        <ConfirmDialog confirmKind="destructive"
          title="Turn off the live-site watch?"
          body="Firecrawl stops checking this site, and Mushi Mushi stops filing broken pages. Reports already filed stay. You can turn it on again any time."
          confirmLabel="Turn off"
          cancelLabel="Keep watching"
          tone="danger"
          loading={busy === 'off'}
          onConfirm={() => void turnOff()}
          onCancel={() => {
            if (busy !== 'off') setConfirmOff(false)
          }}
        />
      )}
    </div>
  )
}
