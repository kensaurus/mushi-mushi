/**
 * FILE: apps/admin/src/components/screens/ScreensSiteCheck.tsx
 * PURPOSE: "Check my website" on Screens: one button captures a public web
 *          app from its address (no script, no terminal), then Claude reviews
 *          each page like an upload. The address is the app's own (Settings →
 *          General). With none stored, the field is filled with the best
 *          address Mushi knows (what the app set up, where its bug reports
 *          come from) and an owner or admin confirms it in place: "Use … as
 *          this app's address" saves it and starts the check (live walk
 *          2026-12-01: 6 of 8 apps were refused with no way to set one).
 *          The server runs the check (batch 4); this view also steps it
 *          (POST …/ux-site-check/:runId/advance) to show live progress, a
 *          harmless speed-up that the check does not need: leave the page
 *          and Overview's "Checking now" line follows it.
 *          Signed-out pages only. The app's own pages by default (its code,
 *          the pages visitors open); public pages (marketing, SEO) only with
 *          "Public pages too" (glot.it 2026-12-09: 20 of 25 tiles were SEO
 *          pages). The progress line says what the check covers.
 *
 *          Owner 2026-12-04: the console moved (ADR 0091) and this card kept
 *          offering the old address. When the saved address is where the app
 *          used to run (`moved`: its SDK went quiet there, another origin is
 *          live), the field holds where it runs now and the button saves it:
 *          "Use … as this app's address". `prefill` (Overview's "Check
 *          <there>") does the same for an address the page was sent with.
 */

import { useEffect, useRef, useState } from 'react'
import { Btn, Card } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { SCREEN_SIZE_OPTIONS } from '../../lib/screens'
import { CHECK_STATE_WORDS } from '../../lib/checkOutcome'
import { HelpNote } from '../ui/HelpNote'

interface SiteCheckInfo {
  /** The stored address, or null. */
  url: string | null
  /** The best known address when none is stored (absent from older servers). */
  suggested?: string | null
  /** Owners and admins may save the address from here. */
  canSave?: boolean
  /** The saved address is where the app used to run; `to` is where its SDK reports from now (absent from older servers). */
  moved?: { from: string; to: string; lastSeenFrom: string; lastSeenTo: string } | null
  firecrawl: boolean
  /** Why the saved Firecrawl cannot take this check's pictures (a self-hosted server), or null (absent from older servers). */
  firecrawlCannot?: string | null
  maxPages: number
  perPageUsd: number
  groupUsd: number
  /** A running website check, else a folder under review (`kind: 'upload_review'`, never driven here). */
  active: { runId: string; status: string; kind?: string } | null
  /** "Check again after each deploy" (ADR 0110 amendment; absent from older servers). */
  afterDeploy?: AfterDeployState
}

interface AfterDeployState {
  on: boolean
  /** The kind the automatic check repeats; null = the newest check is one Mushi cannot take again by itself. */
  kind: 'site' | 'signed_in' | null
  why: string | null
}

/**
 * @internal Exported for tests only. Pure: the toggle's one line and whether
 * it can be changed. It says what repeats, how often and what it may cost.
 */
export function afterDeployLine(s: AfterDeployState, canSave: boolean, cap: string): { text: string; enabled: boolean } {
  if (!canSave) return { text: s.on ? 'On. Only an owner or admin can change it.' : 'Only an owner or admin can turn this on.', enabled: false }
  if (!s.kind && !s.on) return { text: s.why ?? 'Mushi Mushi cannot repeat your last check by itself.', enabled: false }
  // One setting repeats the newest website check, signed out or signed in, and it sits in the
  // signed-out card: say which one repeats, in full (walk r8 #25: "checks its signed-in pages,
  // on your computer" under "Check my website", signed out).
  const what =
    s.kind === 'signed_in'
      ? 'runs your signed-in check again, on your computer (your newest check, not this signed-out one)'
      : 'checks your website again, signed out'
  return { text: `About 10 minutes after each production deploy, at most once a day, Mushi Mushi ${what}. Each check costs at most ${cap}.`, enabled: true }
}

function AfterDeployToggle({ projectId, state, canSave, cap, onChanged }: { projectId: string; state: AfterDeployState; canSave: boolean; cap: string; onChanged: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const line = afterDeployLine(state, canSave, cap)
  const flip = async (on: boolean) => {
    setBusy(true)
    setError(null)
    const r = await apiFetchMutate<AfterDeployState>(`/v1/admin/projects/${projectId}/ux-site-check/after-deploy`, { method: 'POST', body: JSON.stringify({ on }) })
    setBusy(false)
    if (!r.ok) return setError(r.error?.message ?? 'The setting was not saved.')
    onChanged()
  }
  return (
    <div className="flex flex-col gap-1" data-testid="screens-after-deploy">
      <label className={`flex items-center gap-2 text-sm font-medium ${line.enabled ? 'text-fg' : 'text-fg-secondary'}`}>
        <input type="checkbox" className="size-4" checked={state.on} disabled={!line.enabled || busy} onChange={(e) => void flip(e.target.checked)} />
        Check again after each deploy
      </label>
      <p className="max-w-reading pl-6 text-xs text-fg-muted">{line.text}</p>
      {error ? <p className="pl-6 text-xs text-danger" role="alert">{error}</p> : null}
    </div>
  )
}

interface Advance {
  status: 'running' | 'done' | 'failed' | 'stopped'
  total: number
  captured: number
  scored: number
  failed: Array<{ page: string; why: string }>
  step: 'probe' | 'capture' | 'score' | 'group' | 'done'
  /** What the check covers ("Your app, signed out"); absent from older servers. */
  scopeLabel?: string | null
  /** Why a check Firecrawl stopped (no credits, a refused key) did not run; null or absent otherwise. */
  didNotRun?: string | null
}

const VIEWPORTS = SCREEN_SIZE_OPTIONS

/** "22 Oct" in the viewer's time zone. */
function shortDay(iso: string): string {
  const t = new Date(iso)
  return Number.isNaN(t.getTime()) ? 'an earlier day' : t.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

/** Pure: the progress line ("Taking pictures · 6 of 25"). @internal Exported for tests. */
export function siteCheckLine(a: Advance | null): string {
  if (!a) return 'Finding your pages'
  const scope = a.scopeLabel ? `${a.scopeLabel} · ` : ''
  return `${scope}${stepLine(a)}`
}

function stepLine(a: Advance): string {
  if (a.step === 'probe') return 'Opening a page your site does not have, to know its not-found page'
  if (a.step === 'capture') return `Taking pictures · ${a.captured} of ${a.total}`
  if (a.step === 'score') return `Claude is reviewing each page · ${a.scored} of ${a.total - a.failed.length}`
  // R12 (owner's re-check 2026-12-01): the last minute says what it is doing.
  if (a.step === 'group') return 'Writing the summary…'
  return 'Done'
}

type SiteViewport = (typeof VIEWPORTS)[number]['id']

/**
 * Pure: what the card says when a check ends without its screens. One Firecrawl stopped (out of
 * credits, a refused key) did not run, and says why: never "failed" (completion review 2026-12-14,
 * North Star G5). @internal Exported for tests.
 */
export function siteCheckEndLine(a: Pick<Advance, 'didNotRun'>): { didNotRun: boolean; text: string } {
  const why = a.didNotRun?.trim()
  if (why) return { didNotRun: true, text: `${CHECK_STATE_WORDS.did_not_run}: ${why}` }
  return { didNotRun: false, text: 'The check did not finish. Its reason is shown above.' }
}

/** "Try again" on a failed site check: run it again with its address and size. */
export interface SiteRetry {
  url: string
  viewport: SiteViewport
  /** A new value starts the check again. */
  at: number
}

/**
 * Pure: what the main button does. With no address stored, an owner or admin
 * saves the one in the field as the app's address and checks it at once.
 * @internal Exported for tests.
 */
export function siteCheckAction(info: Pick<SiteCheckInfo, 'url' | 'canSave' | 'moved'> | null, typed: string): { label: string; save: boolean } {
  const t = typed.trim()
  if (!info?.url && info?.canSave && t) return { label: `Use ${t} as this app's address`, save: true }
  // The saved address is where the app used to run: checking where it runs now saves that first.
  if (info?.url && info.moved && info.canSave && t && hostOf(t) === hostOf(info.moved.to)) return { label: `Use ${t} as this app's address`, save: true }
  return { label: 'Check my site', save: false }
}

/** Pure: an address's host, without "www.", or null. */
function hostOf(u: string): string | null {
  try {
    return new URL(u.trim()).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return null
  }
}

/**
 * Pure: what the field starts with: the address the page was sent with, else
 * where the app runs now when the saved address is where it used to, else the
 * saved address, else the best one Mushi knows. @internal Exported for tests.
 */
export function siteCheckPrefill(info: Pick<SiteCheckInfo, 'url' | 'suggested' | 'moved'> | null, prefill?: string | null): string | null {
  if (prefill && /^https:\/\//i.test(prefill)) return prefill
  if (info?.moved?.to) return info.moved.to
  return info?.url ?? info?.suggested ?? null
}

/**
 * Pure: why "Check my site" cannot run yet, said beside the button (2026-12-01:
 * the button sat disabled with an empty field and no reason while the app's
 * address was still loading or had failed to load). Null when it can run.
 * @internal Exported for tests.
 */
export function siteCheckBlocker(
  q: { loading: boolean; error: string | null; info: (Pick<SiteCheckInfo, 'firecrawl'> & Partial<Pick<SiteCheckInfo, 'firecrawlCannot'>>) | null },
  typed: string,
  busy: boolean,
): { reason: string; retry: boolean } | null {
  if (busy) return null
  if (!q.info) {
    if (q.loading) return { reason: "Looking up your app's address…", retry: false }
    return { reason: `Mushi Mushi could not load your app's address${q.error ? `: ${q.error.replace(/\s*\([A-Z_]+\)$/, '')}` : '.'}`, retry: true }
  }
  if (q.info.firecrawl === false) return { reason: 'Needs a web research key first: add one in Settings, AI keys.', retry: false }
  if (q.info.firecrawlCannot) return { reason: q.info.firecrawlCannot, retry: false }
  if (!typed.trim()) return { reason: "Enter your site's address to check it.", retry: false }
  return null
}

/** Pure: the most a check may cost, before its pages are known. @internal Exported for tests. */
export function siteCheckCap(info: Pick<SiteCheckInfo, 'maxPages' | 'perPageUsd' | 'groupUsd'>): string {
  return `$${(info.maxPages * info.perPageUsd + info.groupUsd).toFixed(2)}`
}

export function ScreensSiteCheck({
  projectId,
  onDone,
  onFailed,
  primary = true,
  retry = null,
  prefill = null,
}: {
  projectId: string
  onDone: (runId: string) => void
  onFailed: () => void
  /** The view's one dark button; false when another button on the view leads. */
  primary?: boolean
  retry?: SiteRetry | null
  /** An address to check instead of the saved one (Overview's "Check <where the app runs now>"). */
  prefill?: string | null
}) {
  const info = usePageData<SiteCheckInfo>(`/v1/admin/projects/${projectId}/ux-site-check`, { timeoutMs: 20_000 })
  const [url, setUrl] = useState('')
  const [viewport, setViewport] = useState<SiteViewport>('phone')
  // The app's own pages by default; the site map's public pages only when asked.
  const [publicPages, setPublicPages] = useState(false)
  const [runId, setRunId] = useState<string | null>(null)
  const [progress, setProgress] = useState<Advance | null>(null)
  const [error, setError] = useState<string | null>(null)
  // A check Firecrawl stopped: "Did not run: <reason>", said as a status, not an error.
  const [notRun, setNotRun] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // A finished check waits for a click (R12): the page never swaps under the reader.
  const [ready, setReady] = useState<string | null>(null)
  const stop = useRef(false)

  // Prefill once: the stored address, else the best one Mushi knows.
  const prefilled = useRef(false)
  useEffect(() => {
    const known = info.data ? siteCheckPrefill(info.data, prefill) : null
    if (known && !prefilled.current && !url) {
      prefilled.current = true
      setUrl(known)
    }
  }, [info.data, prefill, url])
  useEffect(() => () => {
    stop.current = true
  }, [])

  const drive = async (id: string) => {
    setBusy(true)
    setRunId(id)
    stop.current = false
    let quiet = 0
    while (!stop.current) {
      const r = await apiFetchMutate<Advance>(`/v1/admin/projects/${projectId}/ux-site-check/${id}/advance`, { method: 'POST', body: '{}' })
      if (!r.ok || !r.data) {
        // A dropped call is retried a few times before the page says so.
        if (++quiet >= 3) {
          setError(r.error?.message ?? 'The check stopped answering. Open Screens again to pick it up.')
          setBusy(false)
          return
        }
        await new Promise((res) => setTimeout(res, 3000))
        continue
      }
      quiet = 0
      setProgress(r.data)
      if (r.data.status === 'done') {
        setBusy(false)
        setReady(id)
        return
      }
      if (r.data.status !== 'running') {
        const end = siteCheckEndLine(r.data)
        if (end.didNotRun) setNotRun(end.text)
        else setError(end.text)
        setBusy(false)
        onFailed()
        return
      }
      await new Promise((res) => setTimeout(res, 1500))
    }
  }

  // A check left running (the page was closed) picks up where it stopped: once, when it is first seen.
  const active = info.data?.active?.kind === 'upload_review' ? null : (info.data?.active ?? null)
  useEffect(() => {
    if (active && !runId) void drive(active.runId)
  }, [active?.runId])

  const start = async (target = url, size = viewport) => {
    setError(null)
    setNotRun(null)
    setReady(null)
    setProgress(null)
    setBusy(true)
    const { save } = siteCheckAction(info.data, target)
    const r = await apiFetchMutate<{ runId: string; pages: number }>(`/v1/admin/projects/${projectId}/ux-site-check`, {
      method: 'POST',
      body: JSON.stringify({ url: target.trim(), viewport: size, ...(save ? { save: true } : {}), ...(publicPages ? { publicPages: true } : {}) }),
    })
    if (save && r.ok) info.reload()
    if (!r.ok || !r.data?.runId) {
      setError(r.error?.message ?? 'The check could not start.')
      setBusy(false)
      return
    }
    await drive(r.data.runId)
  }

  // "Try again" on a failed site check runs it again with its own address and size.
  const lastRetry = useRef<number | null>(null)
  useEffect(() => {
    if (!retry || retry.at === lastRetry.current || busy) return
    lastRetry.current = retry.at
    setUrl(retry.url)
    setViewport(retry.viewport)
    void start(retry.url, retry.viewport)
  }, [retry?.at])

  const d = info.data
  const action = siteCheckAction(d, url)
  const pct = progress && progress.total ? Math.round(((progress.captured + progress.scored) / (2 * progress.total)) * 90 + (progress.step === 'group' ? 5 : 0)) : 0

  const blocker = siteCheckBlocker({ loading: info.loading, error: info.error, info: d }, url, busy)

  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-5" data-testid="screens-site-check">
      <div>
        <h3 className="text-base font-semibold text-fg">Check my website</h3>
        <HelpNote className="mt-0.5">Mushi Mushi opens your app's own pages signed out, takes each picture and has Claude review it. A page that needs a sign-in says so.</HelpNote>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1.5 text-sm font-medium text-fg sm:col-span-2">
          {/* The checks address (server check-address.ts), not Home's live site: the label says where it is kept (r8 walk #22). */}
          Your app's web address (Settings › General)
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            disabled={busy || (!d && info.loading)}
            type="url"
            placeholder={!d && info.loading ? "Looking up your app's address…" : 'https://your.app'}
            className="min-h-10 rounded-md border border-edge bg-surface-raised px-3 py-2 text-sm font-normal text-fg placeholder:text-fg-muted disabled:opacity-60"
            data-testid="screens-site-check-url"
          />
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium text-fg">
          Screen size
          <select value={viewport} onChange={(e) => setViewport(e.target.value as typeof viewport)} disabled={busy} className="min-h-10 rounded-md border border-edge bg-surface-raised px-3 py-2 text-sm font-normal text-fg">
            {VIEWPORTS.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
          </select>
        </label>
      </div>
      <label className="flex items-start gap-2 text-sm text-fg">
        <input type="checkbox" className="mt-0.5 size-4" checked={publicPages} disabled={busy} onChange={(e) => setPublicPages(e.target.checked)} data-testid="screens-site-check-public" />
        <span>
          <span className="font-medium">Public pages too</span>
          <span className="block text-xs text-fg-muted">Also check the pages your site map lists, such as marketing and blog pages. Pages like each other count once.</span>
        </span>
      </label>
      {ready ? (
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-fg" role="status" data-testid="screens-site-check-ready">
          <span className="font-medium">New check ready:</span>
          <Btn kind="open" size="sm" variant="primary" onClick={() => onDone(ready)} data-testid="screens-site-check-open">
            Open
          </Btn>
        </p>
      ) : busy || progress ? (
        <div role="status" className="flex flex-col gap-1.5">
          <div className="h-2 overflow-hidden rounded-full bg-surface-overlay">
            <div className="h-full bg-brand transition-[width]" style={{ width: `${pct}%` }} />
          </div>
          <p className="text-sm text-fg-secondary">{siteCheckLine(progress)}{progress?.failed.length ? ` · ${progress.failed.length} not taken (${progress.failed[0]!.why})` : ''}</p>
          <p className="text-xs text-fg-muted">You can leave this page: the check carries on, and Overview shows how far it got.</p>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Btn kind="run"
          variant={primary ? 'primary' : 'ghost'}
          onClick={() => void start()}
          loading={busy}
          disabled={busy || !!blocker}
          aria-describedby="screens-site-check-why"
          data-testid="screens-site-check-start"
        >
          {action.label}
        </Btn>
        <span id="screens-site-check-why" className={`text-sm ${blocker && !blocker.retry ? 'text-fg-secondary' : blocker ? 'text-fg' : 'text-fg-muted'}`} data-testid="screens-site-check-why" role={blocker?.retry ? 'alert' : undefined}>
          {blocker ? blocker.reason : d ? `Costs at most ${siteCheckCap(d)} from your AI budget (up to ${d.maxPages} pages).` : null}
        </span>
        {blocker?.retry ? (
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={() => info.reload()} data-testid="screens-site-check-retry">
            Try again
          </Btn>
        ) : null}
      </div>
      {d?.moved && d.url ? (
        <HelpNote data-testid="screens-site-check-moved">
          The saved address, {d.moved.from.replace(/^https?:\/\//i, '')}, is where your app used to run: Mushi last heard from it there on {shortDay(d.moved.lastSeenFrom)}. It runs at{' '}
          {d.moved.to.replace(/^https?:\/\//i, '')} now. {d.canSave ? 'The button saves the new address in Settings, General, then checks it.' : 'An owner or admin can change it in Settings, General.'}
        </HelpNote>
      ) : null}
      {d && !d.url ? (
        <p className="max-w-reading text-xs text-fg-muted" data-testid="screens-site-check-address">
          {d.suggested && url.trim() === d.suggested ? 'This app has no address saved yet. This is where its pages and bug reports come from. ' : 'This app has no address saved yet. '}
          {d.canSave ? 'The button saves it in Settings, General, then checks it.' : 'An owner or admin can save it in Settings, General.'}
        </p>
      ) : null}
      {d?.afterDeploy && d.url ? <AfterDeployToggle projectId={projectId} state={d.afterDeploy} canSave={!!d.canSave} cap={siteCheckCap(d)} onChanged={() => info.reload()} /> : null}
      {notRun ? <p className="text-sm text-fg" role="status" data-testid="screens-site-check-not-run">{notRun}</p> : null}
      {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
    </Card>
  )
}
