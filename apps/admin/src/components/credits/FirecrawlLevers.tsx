/**
 * FILE: apps/admin/src/components/credits/FirecrawlLevers.tsx
 * PURPOSE: /credits, Firecrawl half: the balance and when it resets, what the
 *          site watches will use before then, and one row per app to turn its
 *          live-site watch (ADR 0024) on or off or widen it to the most pages
 *          a check allows. The full card, with the broken pages it found,
 *          stays under Inventory → Discovery.
 *
 *          Round-2 review 2026-11-18: eight near-identical blocks became one
 *          status table (app · live watch · audit · last audit · search rank),
 *          worst first, with each app's switches and settings one click away
 *          in its row. "Watch daily" and the audit's "Weekly" are two jobs,
 *          named in their own columns, so they no longer read as a contradiction.
 */

import { useMayChangeApp } from '../../lib/fixGate'
import { Link } from 'react-router-dom'
import { StatusGlyph } from '../signal/StatusGlyph'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Btn, InfoHint, Input, ResultChip, Toggle } from '../ui'
import { StatusPill } from '../signal/StatusMark'
import { appsWorstFirst, auditRunStatus, auditScheduleSummary, watchSummary } from '../../lib/creditsView'
import { ConfirmDialog } from '../ConfirmDialog'
import { apiFetch } from '../../lib/supabase'
import { expiryLabel, firecrawlPace, paceLine, type FirecrawlPace, type WatchCost } from '../../lib/creditPlan'
import { SiteAuditControl, type AuditRow } from './SiteAuditControl'
import { RankChips, SearchRankControl, type RankKeyword } from './SearchRankControl'

/** The most pages one check may read (PUT /v1/admin/projects/:id/site-watch). */
const SITE_WATCH_MAX_PAGES = 100

export interface FirecrawlBalance {
  remaining: number | null
  limit: number | null
  periodEnd: string | null
}

interface WatchRow extends WatchCost {
  base_url: string
}

interface AppWatch {
  projectId: string
  name: string
  watch: WatchRow | null
  suggestedUrl: string | null
  firecrawlReady: boolean
  audit: AuditRow | null
  auditFindings: number
  ranks: RankKeyword[]
  rankTarget: string | null
  error?: string
}

interface Props {
  balance: FirecrawlBalance | null
  /** null while the project list is still loading. */
  projects: Array<{ id: string; name: string }> | null
  now: Date
  /** The countdown card at the top already shows the balance: do not say the number twice. */
  balanceShownAbove?: boolean
  /** The pace once every app is read, so the status line at the top can say a shortfall (scorecard C4). */
  onPace?: (pace: Pick<FirecrawlPace, 'perDay' | 'unused'> | null) => void
}

/** What GET /v1/admin/firecrawl/apps answers for one app. */
type AppAnswer = Omit<AppWatch, 'name' | 'error'> & { failed: string[] }

/** Each app's watch, audit and search ranks, in one request; `only` reads one app again. */
async function readApps(projects: ReadonlyArray<{ id: string; name: string }>, only?: string): Promise<AppWatch[]> {
  const res = await apiFetch<{ apps: AppAnswer[] }>(`/v1/admin/firecrawl/apps${only ? `?project_id=${encodeURIComponent(only)}` : ''}`)
  const byId = new Map((res.ok ? (res.data?.apps ?? []) : []).map((a) => [a.projectId, a]))
  return projects.map((p) => {
    const a = byId.get(p.id)
    if (!a) return { projectId: p.id, name: p.name, watch: null, suggestedUrl: null, firecrawlReady: false, audit: null, auditFindings: 0, ranks: [], rankTarget: null, error: unread(['watch', 'audit', 'ranks']) }
    const { failed, ...row } = a
    return { ...row, name: p.name, ...(failed.length > 0 ? { error: unread(failed) } : {}) }
  })
}

const PART_WORDS: Record<string, string> = { watch: 'site watch', audit: 'audit', ranks: 'search ranks' }

/** A part that was not read is said, so it never looks switched off. */
function unread(parts: readonly string[]): string {
  return `Could not read this app's ${parts.map((p) => PART_WORDS[p] ?? p).join(', ')}. Reload to try again.`
}

/** Columns of the app table (header and rows share them, so they line up). */
const APP_GRID = 'sm:grid sm:grid-cols-[minmax(8rem,1.1fr)_minmax(7rem,0.9fr)_minmax(7rem,0.9fr)_minmax(6rem,auto)_minmax(0,2fr)] sm:items-center sm:gap-x-3'

export function FirecrawlLevers({ balance, projects, now, balanceShownAbove = false, onPace }: Props) {
  const [apps, setApps] = useState<AppWatch[] | null>(null)
  const mayChange = useMayChangeApp()
  /** The newest read per app: an older answer never replaces a newer one. */
  const reads = useRef(new Map<string, number>())
  const [busy, setBusy] = useState<string | null>(null)
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [confirmOff, setConfirmOff] = useState<AppWatch | null>(null)
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null)
  const ids = projects?.map((p) => p.id).join(',') ?? null

  useEffect(() => {
    if (projects == null) return
    let live = true
    const turn = projects.map((p) => {
      const n = (reads.current.get(p.id) ?? 0) + 1
      reads.current.set(p.id, n)
      return n
    })
    void readApps(projects).then((rows) => {
      // A row re-read after a change meanwhile keeps its newer answer.
      if (live) setApps((prev) => rows.map((row, i) => (reads.current.get(row.projectId) === turn[i] ? row : (prev?.find((a) => a.projectId === row.projectId) ?? row))))
    })
    return () => {
      live = false
    }
    // `ids` stands for the project list (a new array each render).
  }, [ids])

  /** After a change to one app only its row is read again. */
  const refreshApp = useCallback(async (app: Pick<AppWatch, 'projectId' | 'name'>, quiet = false) => {
    const turn = (reads.current.get(app.projectId) ?? 0) + 1
    reads.current.set(app.projectId, turn)
    const [row] = await readApps([{ id: app.projectId, name: app.name }], app.projectId)
    if (!row || reads.current.get(app.projectId) !== turn) return
    // While a run is followed, one failed read keeps the row; the next one is 10 s away.
    if (quiet && row.error) return
    setApps((prev) => prev?.map((a) => (a.projectId === row.projectId ? row : a)) ?? prev)
  }, [])

  async function put(app: AppWatch, baseUrl: string, pageLimit: number, done: string) {
    setBusy(app.projectId)
    const res = await apiFetch(`/v1/admin/projects/${app.projectId}/site-watch`, {
      method: 'PUT',
      body: JSON.stringify({ baseUrl, pageLimit }),
    })
    setBusy(null)
    setNotice(res.ok ? { ok: true, message: done } : { ok: false, message: res.error?.message ?? 'Not saved. Retry in a moment.' })
    if (res.ok) void refreshApp(app)
  }

  async function turnOff(app: AppWatch) {
    setConfirmOff(null)
    setBusy(app.projectId)
    const res = await apiFetch(`/v1/admin/projects/${app.projectId}/site-watch`, { method: 'DELETE' })
    setBusy(null)
    setNotice(res.ok ? { ok: true, message: `Stopped watching ${app.name}.` } : { ok: false, message: res.error?.message ?? 'Not stopped. Retry in a moment.' })
    if (res.ok) void refreshApp(app)
  }

  const watches = (apps ?? []).map((a) => a.watch).filter((w): w is WatchRow => w != null)
  const audits = (apps ?? []).map((a) => a.audit).filter((x): x is AuditRow => x != null)
  const rankKeywords = (apps ?? []).reduce((n, a) => n + a.ranks.length, 0)
  const pace = firecrawlPace({ remaining: balance?.remaining ?? null, periodEnd: balance?.periodEnd ?? null, watches, audits, rankKeywords, now })
  const resets = expiryLabel(balance?.periodEnd, now, 'resets')
  const paceRead = apps != null
  useEffect(() => {
    onPace?.(paceRead ? { perDay: pace.perDay, unused: pace.unused } : null)
  }, [onPace, paceRead, pace.perDay, pace.unused])

  /** No watch, no audit, no keywords and no address to suggest: nothing to show but an empty field. */
  const notSetUp = (a: AppWatch): boolean => !a.error && !a.watch && !a.audit && a.ranks.length === 0 && !a.suggestedUrl

  const appBlock = (a: AppWatch, inTable = false) => {
    const w = a.watch
    const canEdit = mayChange(a.projectId)
    const url = urls[a.projectId] ?? w?.base_url ?? a.suggestedUrl ?? ''
    return (
      <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {inTable ? (
                    <p className="text-xs font-semibold text-fg-secondary">Live watch: errors, 404s and blank screens, every day</p>
                  ) : (
                    <p className="text-sm text-fg">{a.name}</p>
                  )}
                  <Toggle
                    label="Watch the live site daily"
                    checked={w != null}
                    disabled={!canEdit || busy === a.projectId || !a.firecrawlReady || (!w && !/^https:\/\//i.test(url))}
                    onChange={(v) => (v ? void put(a, url, 25, `Watching ${a.name}.`) : setConfirmOff(a))}
                  />
                </div>
                {w ? (
                  <p className="flex flex-wrap items-center gap-x-2 text-xs text-fg-secondary">
                    <span>{w.base_url}</span>
                    <span>· up to {w.page_limit} pages a day</span>
                    {w.estimated_credits_per_month != null && <span>· about {w.estimated_credits_per_month.toLocaleString()} credits a month</span>}
                    {canEdit && w.page_limit < SITE_WATCH_MAX_PAGES && (
                      <Btn kind="save" size="sm" variant="ghost" type="button" loading={busy === a.projectId} onClick={() => void put(a, w.base_url, SITE_WATCH_MAX_PAGES, `${a.name}: watching up to ${SITE_WATCH_MAX_PAGES} pages.`)}>
                        Watch up to {SITE_WATCH_MAX_PAGES} pages
                      </Btn>
                    )}
                  </p>
                ) : !a.firecrawlReady ? (
                  // text walls round 3: the setup step is one visible line again (regression from #1498).
                  <p className="text-xs text-fg-secondary" data-testid="firecrawl-no-key">
                    This app has no Firecrawl key it can use. Add or share one in{' '}
                    <Link className="text-link underline underline-offset-2" to="/settings?tab=byok#key-firecrawl">Settings → AI keys</Link>.
                  </p>
                ) : !canEdit ? null : (
                  <div className="max-w-md">
                    <Input
                      label="Live site address"
                      type="url"
                      placeholder="https://your-app.example"
                      value={url}
                      onChange={(e) => setUrls({ ...urls, [a.projectId]: e.target.value })}
                    />
                  </div>
                )}
                {a.error && <p className="text-xs text-warn">{a.error}</p>}
                <SiteAuditControl
                  canEdit={canEdit}
                  projectId={a.projectId}
                  name={a.name}
                  audit={a.audit}
                  openFindings={a.auditFindings}
                  url={url}
                  firecrawlReady={a.firecrawlReady}
                  refresh={() => void refreshApp(a, true)}
                  onChanged={(m) => {
                    setNotice(m)
                    if (m.ok) void refreshApp(a)
                  }}
                />
                <SearchRankControl
                  canEdit={canEdit}
                  projectId={a.projectId}
                  name={a.name}
                  keywords={a.ranks}
                  target={a.rankTarget}
                  firecrawlReady={a.firecrawlReady}
                  showChips={!inTable}
                  refresh={() => void refreshApp(a, true)}
                  onChanged={(m) => {
                    setNotice(m)
                    if (m.ok) void refreshApp(a)
                  }}
                />
      </>
    )
  }

  return (
    <div className="space-y-3">
      {balance && balanceShownAbove ? (
        // The countdown card above has the balance; here only what it means for the reset.
        resets ? <p className="text-sm text-fg">{`${resets.charAt(0).toUpperCase()}${resets.slice(1)}; unused credits do not roll over.`}</p> : null
      ) : balance ? (
        <p className="text-sm text-fg">
          <span className="tabular-nums">{balance.remaining?.toLocaleString() ?? '?'}</span>
          {balance.limit != null && <span className="text-fg-muted"> of {balance.limit.toLocaleString()}</span>} credits left
          {resets && <span className="text-fg-muted"> · {resets}; unused credits do not roll over</span>}
        </p>
      ) : (
        <p className="text-sm text-fg-muted">
          No Firecrawl key yet.{' '}
          <Link className="text-link underline underline-offset-2" to="/settings?tab=byok#key-firecrawl">Add one in Settings → AI keys</Link>.
        </p>
      )}
      {apps && <p className="text-xs text-fg-secondary tabular-nums">{paceLine(pace, balance?.periodEnd ?? null)}</p>}

      {!apps && <p className="text-xs text-fg-muted">Reading each app&apos;s site watch…</p>}
      {apps && apps.some((a) => !notSetUp(a)) && (
        <div
          className={`hidden border-b border-edge-subtle pb-1 text-2xs font-medium text-fg-muted ${APP_GRID}`}
          aria-hidden="true"
          data-testid="firecrawl-table-head"
        >
          <span>App</span>
          <span>Live watch</span>
          <span>Audit</span>
          <span>Last audit</span>
          <span>Search rank</span>
        </div>
      )}
      {apps && (
        <ul className="divide-y divide-edge-subtle" aria-label="Site watch per app">
          {/* Worst first: an app with failing rules leads; each row opens its switches and settings. */}
          {appsWorstFirst(apps.filter((a) => !notSetUp(a))).map((a) => (
            <li key={a.projectId} className="py-1" data-testid={`firecrawl-app-${a.projectId}`}>
              <AppRow app={a} now={now}>
                {appBlock(a, true)}
              </AppRow>
            </li>
          ))}
          {/* Apps with no address and nothing on: one "Add address" row, not a block each. */}
          {apps.some(notSetUp) && (
            <li className="py-2" data-testid="firecrawl-not-set-up">
              <details className="group">
                <summary className="flex cursor-pointer select-none flex-wrap items-center gap-x-1.5 text-xs text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50">
                  <StatusGlyph tone="off" />
                  <span className="font-semibold">
                    {apps.filter(notSetUp).length} {apps.filter(notSetUp).length === 1 ? 'app has' : 'apps have'} no live site address
                  </span>
                  <span className="min-w-0 truncate text-fg-secondary">({apps.filter(notSetUp).map((a) => a.name).join(', ')})</span>
                  <span className="font-medium text-fg underline underline-offset-2">Add address</span>
                </summary>
                <div className="mt-2 divide-y divide-edge-subtle">
                  {apps.filter(notSetUp).map((a) => (
                    <div key={a.projectId} className="space-y-1.5 py-2">
                      {appBlock(a)}
                    </div>
                  ))}
                </div>
              </details>
            </li>
          )}
        </ul>
      )}
      <p className="flex items-center gap-1 text-xs text-fg-muted">
        How the watch and the audit file reports
        <InfoHint content="The watch checks pages daily for errors, 404s and blank screens; a broken page becomes a bug report after a second check confirms it. The audit reads every page on a schedule and files one report per failing rule; its reports are on Reports. Spend-down can send both to Cursor. Broken pages per app: Inventory → Discovery." />
      </p>
      {notice && <ResultChip tone={notice.ok ? 'success' : 'error'}>{notice.message}</ResultChip>}
      {confirmOff && (
        <ConfirmDialog confirmKind="destructive"
          title={`Stop watching ${confirmOff.name}?`}
          body="The daily check stops and its Firecrawl monitor is deleted. Reports it already filed stay."
          confirmLabel="Stop watching"
          tone="danger"
          onConfirm={() => turnOff(confirmOff)}
          onCancel={() => setConfirmOff(null)}
        />
      )}
    </div>
  )
}

/**
 * One app as a table row: the states as words and pills, the ranks as chips.
 * Clicking the row opens its switches and settings below it (a <details>, so
 * keyboard and screen readers get it for free).
 */
function AppRow({ app, now, children }: { app: AppWatch; now: Date; children: ReactNode }) {
  const watch = watchSummary(app.watch)
  const schedule = auditScheduleSummary(app.audit)
  const last = auditRunStatus(app.audit, app.auditFindings, now.getTime())
  return (
    <details className="group">
      <summary
        className={`flex cursor-pointer list-none flex-col gap-1 rounded-sm py-1.5 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 [&::-webkit-details-marker]:hidden ${APP_GRID}`}
        data-testid="firecrawl-app-row"
      >
        <span className="flex min-w-0 items-center justify-between gap-2 sm:block">
          <span className="block min-w-0">
            <span className="flex items-center gap-1 text-sm font-medium text-fg">
              <span aria-hidden="true" className="text-fg-muted transition-transform group-open:rotate-90">›</span>
              {app.name}
            </span>
            {app.watch || app.audit ? (
              <span className="block truncate pl-3 text-2xs text-fg-muted" title={app.watch?.base_url ?? app.audit?.base_url}>
                {(app.watch?.base_url ?? app.audit?.base_url ?? '').replace(/^https:\/\//, '')}
              </span>
            ) : null}
          </span>
          {/* Phone: the last audit sits beside the name (the columns stack below). */}
          <span className="sm:hidden">
            <StatusPill status={last.status} label={last.label} />
          </span>
        </span>
        <span className="pl-3 text-xs text-fg-secondary sm:pl-0">
          <span className="text-fg-muted sm:hidden">Live watch: </span>
          {watch ?? <span className="text-fg-muted">Off</span>}
        </span>
        <span className="pl-3 text-xs text-fg-secondary sm:pl-0">
          <span className="text-fg-muted sm:hidden">Audit: </span>
          {schedule ?? <span className="text-fg-muted">Off</span>}
        </span>
        <span className="hidden sm:block" data-testid="firecrawl-last-audit">
          <StatusPill status={last.status} label={last.label} />
        </span>
        <span className="min-w-0 pl-3 sm:pl-0">
          {app.ranks.length > 0 ? (
            <RankChips name={app.name} keywords={app.ranks} inline />
          ) : (
            <span className="text-xs text-fg-muted">No keywords</span>
          )}
        </span>
      </summary>
      <div className="mb-2 ml-3 mt-1 space-y-2 border-l border-edge-subtle pl-3">{children}</div>
    </details>
  )
}
