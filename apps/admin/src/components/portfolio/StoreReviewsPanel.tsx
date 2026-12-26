/**
 * StoreReviewsPanel — store reviews as reports for one app (gap #23). Off by
 * default. When on, Mushi reads App Store and Google Play reviews through
 * this app's store connections every 6 hours and files each new review at or
 * under the star threshold (default 1–2 stars) as a report, once.
 *
 * Data: GET  /v1/admin/projects/:id/store/reviews
 *       PUT  /v1/admin/projects/:id/store/reviews/settings (owners and admins)
 *       POST /v1/admin/projects/:id/store/reviews/pull (1 per 10 min, not viewers)
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Btn, Callout, Section } from '../ui'
import { TimedLoading } from './TimedLoading'
import { PageLoadError } from '../PageLoadError'
import { usePageData } from '../../lib/usePageData'
import { apiFetchMutate } from '../../lib/supabase'
import { pullBlocker, pullSummary, ratingLabel, storeLabel, type StoreIntakeResult } from './storeReviewsView'
import { HelpNote } from '../ui/HelpNote'
import { consoleDate } from '../../lib/format'

interface StoreReviewsData {
  settings: { enabled: boolean; maxRating: number; lastPulledAt: string | null; lastStatus: string | null; lastError: string | null }
  sources: Array<{ store: string; appId: string; connected: boolean }>
  recent: Array<{ store: string; reviewId: string; rating: number | null; reportId: string | null; reviewCreatedAt: string | null; seenAt: string }>
  /** Owners and admins switch the intake and set the threshold. */
  canManage: boolean
  /** Everyone but viewers can pull now. */
  canPull: boolean
}

const SELECT = 'rounded-sm border border-edge bg-surface-root px-2 py-1 text-xs'

export function StoreReviewsPanel({ projectId }: { projectId: string }) {
  const path = `/v1/admin/projects/${projectId}/store/reviews`
  const { data, loading, error, reload } = usePageData<StoreReviewsData>(path)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ tone: 'info' | 'danger'; text: string } | null>(null)

  const save = async (patch: { enabled: boolean; maxRating?: number }) => {
    setBusy(true)
    setNotice(null)
    try {
      const res = await apiFetchMutate(`${path}/settings`, { method: 'PUT', body: JSON.stringify(patch) })
      if (!res.ok) setNotice({ tone: 'danger', text: res.error?.message ?? 'The setting could not be saved.' })
    } finally {
      setBusy(false)
      reload()
    }
  }

  const pull = async () => {
    setBusy(true)
    setNotice(null)
    try {
      const res = await apiFetchMutate<StoreIntakeResult>(`${path}/pull`, { method: 'POST', body: '{}' })
      if (!res.ok || !res.data) setNotice({ tone: 'danger', text: res.error?.message ?? 'The reviews could not be pulled.' })
      else setNotice({ tone: res.data.status === 'ok' ? 'info' : 'danger', text: pullSummary(res.data) })
    } finally {
      setBusy(false)
      reload()
    }
  }

  const s = data?.settings
  const blocker = pullBlocker(data)
  return (
    <Section
      title="Store reviews as reports"
      action={data?.canPull === false ? undefined : (
        // The reason sits beside the button, one line, whenever it is disabled for one.
        <span className="flex flex-wrap items-center justify-end gap-2">
          {blocker && (
            <span className="text-2xs text-fg-secondary" id={`store-pull-blocker-${projectId}`} data-testid="store-pull-blocker">
              {blocker}
            </span>
          )}
          <Btn kind="bring" glyph="tray"
            size="sm"
            variant="ghost"
            onClick={pull}
            loading={busy}
            disabled={busy || blocker != null}
            title={blocker ?? undefined}
            aria-describedby={blocker ? `store-pull-blocker-${projectId}` : undefined}
          >
            Pull now
          </Btn>
        </span>
      )}
    >
      <HelpNote className="mb-3">
        Low-star App Store and Google Play reviews land in your reports queue, each once, with a diagnosis like any other report. Read-only toward the stores; reviewer names are never stored.
      </HelpNote>
      {notice && (
        <Callout tone={notice.tone}>
          <span role="status">{notice.text}</span>
        </Callout>
      )}
      {error && <PageLoadError error={error} resource="store reviews" endpoint={path} onRetry={reload} />}
      <TimedLoading waiting={loading && !data && !error} text="Reading the store review settings…" what="Store reviews" onRetry={reload} testId="portfolio-store-reviews-not-checked" />
      {data && s && data.sources.length === 0 && (
        // The blocker first and alone: the controls do nothing until a store is bound (round 3:
        // a checkbox and "Only reviews of 1–2 stars" came first, the reason at the bottom).
        // text walls round 3: the setup step is one visible line again (regression from #1498).
        <p className="text-xs text-fg-secondary" data-testid="store-reviews-blocker" title="No App Store Connect or Google Play source is bound to this app.">
          No store source is bound: connect one under{' '}
          <Link to="/portfolio?tab=spend#portfolio-connectors" className="font-medium text-accent-foreground hover:text-accent underline underline-offset-2">
            Apps → Spend → Connected sources
          </Link>{' '}
          then bind its Apple id or Android package.
        </p>
      )}
      {data && s && data.sources.length > 0 && (
        <div className="flex flex-col gap-3 text-sm">
          <fieldset className="flex flex-col gap-2" disabled={busy || !data.canManage}>
            <legend className="sr-only">Store reviews as reports</legend>
            {!data.canManage && <p className="text-xs text-fg-muted">Owners and admins only.</p>}
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={s.enabled} onChange={(e) => save({ enabled: e.target.checked })} />
              <span>File new store reviews as reports</span>
            </label>
            <label className="flex flex-wrap items-center gap-2">
              <span className="text-fg-muted">Only reviews of</span>
              <select className={SELECT} value={s.maxRating} onChange={(e) => save({ enabled: s.enabled, maxRating: Number(e.target.value) })}>
                {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{ratingLabel(n)}</option>)}
              </select>
            </label>
          </fieldset>
          <ul className="flex flex-wrap gap-1.5">
            {data.sources.map((src) => (
              <li key={`${src.store}:${src.appId}`}>
                <Badge tone={src.connected ? 'ok' : 'warn'} title={src.connected ? 'Key stored' : 'The key could not be read'}>
                  {storeLabel(src.store)} {src.appId}
                </Badge>
              </li>
            ))}
          </ul>
          <p className="text-xs text-fg-muted">
            {s.lastPulledAt ? `Last pulled ${consoleDate(s.lastPulledAt, { time: true })} (${s.lastStatus ?? 'unknown'}).` : 'Not pulled yet.'}
            {s.lastError ? ` ${s.lastError}` : ''}
          </p>
          {data.recent.length > 0 && (
            <ul className="flex flex-col divide-y divide-edge-subtle text-xs">
              {data.recent.map((r) => (
                <li key={`${r.store}:${r.reviewId}`} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                  <span className="text-fg-secondary">
                    {storeLabel(r.store)} · {r.rating === null ? 'no rating' : `${r.rating}★`}
                    {r.reviewCreatedAt ? ` · ${r.reviewCreatedAt.slice(0, 10)}` : ''}
                  </span>
                  {r.reportId ? (
                    <Link to={`/reports/${r.reportId}`} className="text-accent-foreground hover:text-accent underline underline-offset-2">Open report</Link>
                  ) : (
                    <span className="text-fg-faint">Seen, not filed</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Section>
  )
}
