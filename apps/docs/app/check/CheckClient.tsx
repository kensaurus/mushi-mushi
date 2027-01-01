'use client'

/**
 * Client half of /check: the form, the wait, and the report. A report id in
 * the URL (`?id=` or `/check/<uuid>`) skips the form and loads that report,
 * also while the check itself is off. Without one, the form shows only while
 * the server says the check is on (lib/check-offer.ts); otherwise the page says
 * it is paused and leads to the setup.
 */

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { CheckOffer, checkWentOff, useCheckState } from '@/lib/check-offer'
import {
  CHECK_NEXT,
  CHECK_OFF_CODE,
  CHECK_PAGE_URL,
  checkClaim,
  allFindingsPrompt,
  cachedFromSearch,
  cachedNotice,
  findingPrompt,
  checkIdFromLocation,
  checkRows,
  checkTally,
  cleanLine,
  countLine,
  didNotRunWords,
  groupBySeverity,
  hostOf,
  loadCheck,
  pagesRead,
  reportShareUrl,
  srcFromSearch,
  urlFromSearch,
  startCheck,
  type CheckReport,
  type CheckRow,
  type CheckRowStatus,
  type PageRow,
  type Severity,
} from '@/lib/production-check'

/**
 * The report as the API sends it since 2026-11-11 (ADR 0056): a site no page
 * of which could be read is `failed` with `failure: 'unreachable'`, a short
 * `error`, `advice` (what to try) and `summary.unreachable.reason`.
 */
type CheckApiReport = CheckReport & {
  /** `did_not_run`: the checker's own Firecrawl stopped it (out of capacity); nothing was checked. */
  failure?: 'unreachable' | 'error' | 'did_not_run' | null
  advice?: string | null
  summary: CheckReport['summary'] & { imagesChecked?: number; unreachable?: { reason?: string } }
}

/**
 * Could not reach the site. Also true for a report an older API stored as
 * "done" with no page read and no finding: that was never a pass.
 */
function isUnreachable(report: CheckApiReport): boolean {
  if (report.failure === 'unreachable' || report.summary?.unreachable) return true
  return report.status === 'done' && Array.isArray(report.summary?.pages) && report.summary.pages.length === 0 && (report.findings ?? []).length === 0
}

type View =
  | { kind: 'form'; error?: string }
  | { kind: 'loading' }
  | { kind: 'running'; id: string; host: string }
  | { kind: 'report'; report: CheckApiReport }
  | { kind: 'missing'; message: string }

const POLL_MS = 2_500
const GIVE_UP_MS = 120_000

const SEVERITY_TONE: Record<Severity, string> = {
  high: 'border-mushi-danger text-mushi-danger',
  medium: 'border-mushi-warn text-mushi-warn',
  low: 'border-mushi-rule text-mushi-ink-muted',
}

export function CheckClient() {
  const [view, setView] = useState<View>({ kind: 'loading' })
  const [notice, setNotice] = useState<string | null>(null)
  const check = useCheckState()
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const follow = useCallback((id: string, host: string) => {
    const started = Date.now()
    setView({ kind: 'running', id, host })
    const tick = async () => {
      const r = await loadCheck(id)
      if (r.ok && r.data.status !== 'running') {
        setView({ kind: 'report', report: r.data as CheckApiReport })
        return
      }
      if (!r.ok && r.status === 404) {
        setView({ kind: 'missing', message: r.message })
        return
      }
      if (Date.now() - started > GIVE_UP_MS) {
        setView({ kind: 'missing', message: 'The check is taking too long. Reload this page in a minute.' })
        return
      }
      pollTimer.current = setTimeout(tick, POLL_MS)
    }
    void tick()
  }, [])

  useEffect(() => {
    const id = checkIdFromLocation(window.location.pathname, window.location.search)
    if (id) {
      // The landing's address box landed on a report that already existed.
      if (cachedFromSearch(window.location.search)) setNotice(cachedNotice(true, false, false))
      follow(id, '')
    } else setView({ kind: 'form' })
    return () => {
      if (pollTimer.current) clearTimeout(pollTimer.current)
    }
  }, [follow])

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const url = String(form.get('url') ?? '').trim()
    const email = String(form.get('email') ?? '').trim()
    if (!url) return setView({ kind: 'form', error: 'Enter your app’s address, like https://my-app.lovable.app.' })
    setView({ kind: 'loading' })
    const r = await startCheck({ url, email: email || undefined, src: srcFromSearch(window.location.search) })
    if (!r.ok) {
      if (r.code === CHECK_OFF_CODE) checkWentOff()
      return setView({ kind: 'form', error: r.message })
    }
    setNotice(cachedNotice(r.data.cached, Boolean(email), r.data.emailed === true))
    const next = new URL(window.location.href)
    next.searchParams.set('id', r.data.id)
    next.searchParams.delete('cached')
    window.history.replaceState(null, '', next)
    follow(r.data.id, hostOf(url.includes('://') ? url : `https://${url}`))
  }

  return (
    <div className="min-h-screen bg-mushi-paper">
      <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6 sm:py-14">
        {notice && view.kind !== 'form' && (
          <p role="status" className="mb-6 rounded-md border border-mushi-rule bg-mushi-paper-wash px-3 py-2 text-sm text-mushi-ink">
            {notice}
          </p>
        )}
        {view.kind === 'form' && check === 'on' && (
          <CheckForm error={view.error} onSubmit={onSubmit} defaultUrl={urlFromSearch(window.location.search) ?? undefined} />
        )}
        {view.kind === 'form' && check === 'off' && <Paused />}
        {(view.kind === 'loading' || (view.kind === 'form' && check === 'asking')) && <p className="text-sm text-mushi-ink-muted">One moment…</p>}
        {view.kind === 'running' && <Running host={view.host} />}
        {view.kind === 'missing' && <Missing message={view.message} />}
        {view.kind === 'report' && <Report report={view.report} />}
      </div>
    </div>
  )
}

/** The check is off: say so, and lead to what works. @internal Exported for tests. */
export function Paused() {
  return (
    <div className="space-y-4" data-testid="check-paused">
      <h1 className="text-3xl font-bold tracking-tight text-mushi-ink sm:text-4xl">The free check is paused right now</h1>
      <p className="text-base text-mushi-ink">
        The check opens your live site like a first visitor and lists what is broken, such as pages that fail and dead
        links. Reports that were already made still open from their link.
      </p>
      <p className="text-base text-mushi-ink">
        You can still add the report button, so people can tell you themselves. It is free for three apps, with no card.
      </p>
      <Link
        href="/#install"
        data-mushi-cta="check_paused_setup"
        data-mushi-location="check_paused"
        className="inline-block rounded-md bg-mushi-accent-fill px-4 py-3 text-base font-semibold text-white hover:opacity-90"
      >
        Add the report button to your app
      </Link>
      <p className="text-sm">
        <Link href="/demo/diagnosis" className="font-medium text-mushi-vermillion hover:underline">
          Or see a sample diagnosis first →
        </Link>
      </p>
      <p lang="ja" className="text-sm text-mushi-ink-muted">
        無料チェックは、いま休止中です。公開中のサイトを初めての人のように開き、開けないページや切れたリンクを見つけるチェックです。作成済みのレポートは、リンクからそのまま開けます。報告ボタンの追加は
        <Link href="/ja#install" className="font-medium text-mushi-vermillion hover:underline">
          こちら
        </Link>
        から。
      </p>
    </div>
  )
}

function CheckForm({ error, onSubmit, defaultUrl }: { error?: string; onSubmit: (e: FormEvent<HTMLFormElement>) => void; defaultUrl?: string }) {
  return (
    <div className="space-y-6">
      <header className="space-y-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-mushi-vermillion">Free Production Check</p>
        <h1 className="text-3xl font-bold tracking-tight text-mushi-ink sm:text-4xl">Is your live app broken for new visitors?</h1>
        <p className="text-base text-mushi-ink-muted">
          Paste your address. In about 30 seconds Mushi Mushi opens your home page and three pages it links to, the way a
          first visitor sees them, and tells you in plain English what to fix: pages that error or show nothing, dead
          links and images, a title still saying “Lovable App” or “Vite + React”, then security headers.
        </p>
      </header>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <div className="space-y-1">
          <label htmlFor="check-url" className="block text-sm font-medium text-mushi-ink">
            Your live app
          </label>
          <input
            id="check-url"
            name="url"
            type="text"
            inputMode="url"
            autoComplete="url"
            placeholder="https://your-app.com"
            defaultValue={defaultUrl}
            required
            className="w-full rounded-md border border-mushi-rule bg-mushi-paper-wash px-3 py-2 text-base text-mushi-ink"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="check-email" className="block text-sm font-medium text-mushi-ink">
            Email the report to me <span className="font-normal text-mushi-ink-muted">(optional)</span>
          </label>
          <input
            id="check-email"
            name="email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            className="w-full rounded-md border border-mushi-rule bg-mushi-paper-wash px-3 py-2 text-base text-mushi-ink"
          />
          <p className="text-xs text-mushi-ink-muted">One email with the report link. Then we delete the address. No list.</p>
        </div>
        {error && (
          <p role="alert" className="text-sm text-mushi-danger">
            {error}
          </p>
        )}
        <button
          type="submit"
          data-mushi-cta="production_check_run"
          data-mushi-location="check_form"
          className="rounded-md bg-mushi-accent-fill px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
        >
          Check my app
        </button>
      </form>
      <p className="text-xs text-mushi-ink-muted">
        Public pages only: it never signs in, sends a form, or touches anything behind a login. One check per site a day.
        The report link works for 90 days.
      </p>
    </div>
  )
}

function Running({ host }: { host: string }) {
  return (
    <div className="space-y-3" aria-live="polite">
      <h1 className="text-2xl font-bold tracking-tight text-mushi-ink">Checking {host || 'your app'}…</h1>
      <p className="text-sm text-mushi-ink-muted">
        Reading your pages, following your links and looking at the headers your server sends. This takes up to 30 seconds.
      </p>
    </div>
  )
}

function Missing({ message }: { message: string }) {
  return (
    <div className="space-y-3">
      <h1 className="text-2xl font-bold tracking-tight text-mushi-ink">No report here</h1>
      <p className="text-sm text-mushi-ink-muted">{message}</p>
      <CheckOffer>
        <a href={CHECK_PAGE_URL} className="inline-block text-sm font-medium text-mushi-vermillion hover:underline">
          Run a new check →
        </a>
      </CheckOffer>
    </div>
  )
}

function Unreachable({ report, host }: { report: CheckApiReport; host: string }) {
  return (
    <div className="space-y-4" role="alert">
      <p className="text-xs font-semibold uppercase tracking-wide text-mushi-danger">Production Check failed</p>
      <h1 className="text-2xl font-bold tracking-tight text-mushi-ink sm:text-3xl">We could not reach {host}</h1>
      <p className="text-base text-mushi-ink">
        This is not a pass. Mushi Mushi tried to open your site the way a first-time visitor would, and no page loaded, so
        nothing on it could be checked.
      </p>
      <p className="rounded-md border border-mushi-danger bg-mushi-paper-wash px-3 py-2 text-sm text-mushi-ink">
        {report.error ?? 'Nothing answered at this address.'}
      </p>
      <p className="text-sm text-mushi-ink">
        <span className="font-medium">What to try: </span>
        {report.advice ?? 'Open the address yourself in a private window. If it works for you, check again in a few minutes.'}
      </p>
      <CheckOffer>
        <a
          href={`${CHECK_PAGE_URL}?url=${encodeURIComponent(report.url)}`}
          data-mushi-cta="production_check_retry"
          data-mushi-location="check_unreachable"
          className="inline-block rounded-md bg-mushi-accent-fill px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
        >
          Check again
        </a>
      </CheckOffer>
    </div>
  )
}

/** Copies `text`; the label flips to "Copied" for two seconds. Falls back to a prompt box. */
function CopyButton({ text, label, ctaId, className }: { text: string; label: string; ctaId: string; className: string }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      window.prompt('Copy this text', text)
    }
  }
  return (
    <button type="button" onClick={copy} data-mushi-cta={ctaId} data-mushi-location="check_report" className={className}>
      <span aria-live="polite">{copied ? 'Copied' : label}</span>
    </button>
  )
}

const COPY_PRIMARY = 'min-h-11 rounded-md bg-mushi-accent-fill px-4 py-2 text-sm font-semibold text-white hover:opacity-90'
const COPY_QUIET = 'min-h-11 rounded-md border border-mushi-rule bg-mushi-paper px-3 py-2 text-sm font-semibold text-mushi-ink hover:bg-mushi-paper-wash'

function Report({ report }: { report: CheckApiReport }) {
  const [copied, setCopied] = useState(false)
  const host = hostOf(report.url)
  const checkedOn = new Date(report.finished_at ?? report.created_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
  const findings = report.findings ?? []
  const groups = groupBySeverity(findings)
  const allPrompt = allFindingsPrompt(report.url, findings)
  const pages = report.summary?.pages ?? []
  const clean = findings.length === 0
  const rows = checkRows(report.summary, findings)
  const read = pagesRead(report.summary)
  const unreadCount = read.pages.filter((p) => p.state === 'not_read').length
  // Only a finished report can open a new account (failed and unreachable ones return above).
  const claim = report.status === 'done' ? checkClaim(report.id) : null

  async function share() {
    try {
      await navigator.clipboard.writeText(reportShareUrl(report.id))
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      window.prompt('Copy this link', reportShareUrl(report.id))
    }
  }

  if (isUnreachable(report)) return <Unreachable report={report} host={host} />

  if (report.failure === 'did_not_run') {
    const words = didNotRunWords(host, report.error)
    return (
      <div className="space-y-3" role="status" data-testid="check-did-not-run">
        <h1 className="text-2xl font-bold tracking-tight text-mushi-ink">{words.heading}</h1>
        <p className="text-sm text-mushi-ink-muted">{words.line}</p>
        <CheckOffer>
          <a href={`${CHECK_PAGE_URL}?url=${encodeURIComponent(report.url)}`} className="inline-block text-sm font-medium text-mushi-vermillion hover:underline">
            Check again →
          </a>
        </CheckOffer>
      </div>
    )
  }

  if (report.status === 'failed') {
    return (
      <div className="space-y-3">
        <h1 className="text-2xl font-bold tracking-tight text-mushi-ink">The check of {host} did not finish</h1>
        <p className="text-sm text-mushi-ink-muted">{report.error ?? 'Try again in a few minutes.'}</p>
        <CheckOffer>
          <a href={CHECK_PAGE_URL} className="inline-block text-sm font-medium text-mushi-vermillion hover:underline">
            Run a new check →
          </a>
        </CheckOffer>
      </div>
    )
  }

  return (
    <div className="space-y-8">
      <header className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-mushi-vermillion">Production Check</p>
        <h1 className="text-3xl font-bold tracking-tight text-mushi-ink">{host}</h1>
        <p className="text-base text-mushi-ink">{clean ? `${cleanLine(report.summary)}.` : `${countLine(findings)}.`}</p>
        {clean ? (
          <p className="text-sm text-mushi-ink-muted">
            {checkTally(rows)}.{unreadCount ? ` Could not read ${unreadCount === 1 ? '1 page' : `${unreadCount} pages`}: named below.` : ''}
          </p>
        ) : null}
        <p className="text-xs text-mushi-ink-muted">
          Checked {checkedOn}: {pages.length ? `${pages.length} ${pages.length === 1 ? 'page' : 'pages'}` : 'the home page'}
          {report.summary?.linksChecked ? `, ${report.summary.linksChecked} links` : ''}
          {report.summary?.imagesChecked ? `, ${report.summary.imagesChecked} images` : ''}. Public pages only.
          {!clean && report.summary?.incomplete?.length ? ` Could not check: ${report.summary.incomplete.join(', ')}.` : ''}
        </p>
        <button type="button" onClick={share} className="text-sm font-medium text-mushi-vermillion underline underline-offset-2">
          {copied ? 'Link copied' : 'Share this report'}
        </button>
      </header>

      {clean ? (
        <section className="space-y-4" aria-labelledby="check-what-heading">
          <h2 id="check-what-heading" className="text-lg font-semibold text-mushi-ink">
            What was checked
          </h2>
          <WhatWasChecked rows={rows} pages={read.pages} unfinished={read.unfinished} />
        </section>
      ) : null}

      {allPrompt ? (
        <section className="space-y-2 rounded-md border border-mushi-rule bg-mushi-paper-wash p-4" aria-label="Fix everything with your AI builder">
          <p className="text-sm text-mushi-ink">
            <span className="font-medium">No coding needed. </span>
            Each problem below comes with a short prompt. Paste it into Lovable, Bolt or your AI editor and it makes the
            fix.
          </p>
          <CopyButton text={allPrompt} label={findings.length === 1 ? 'Copy the prompt' : 'Copy all as one prompt'} ctaId="check_copy_all_prompts" className={COPY_PRIMARY} />
        </section>
      ) : null}

      {groups.map((g) => (
        <section key={g.severity} className="space-y-3">
          <h2 className={`border-l-4 pl-3 text-lg font-semibold ${SEVERITY_TONE[g.severity]}`}>
            {g.label} ({g.items.length})
          </h2>
          <ul className="space-y-4">
            {g.items.map((f) => (
              <li key={f.rule} className="rounded-md border border-mushi-rule bg-mushi-paper-wash p-4">
                <h3 className="font-semibold text-mushi-ink">{f.title}</h3>
                {f.where?.length ? (
                  <ul className="mt-2 flex flex-wrap gap-2">
                    {f.where.map((w) => (
                      <li key={w}>
                        <code className="text-xs">{w}</code>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <p className="mt-2 text-sm text-mushi-ink">
                  <span className="font-medium">Why it matters: </span>
                  {f.why}
                </p>
                <div className="mt-3 space-y-2">
                  <p className="text-sm font-medium text-mushi-ink">Paste this into Lovable, Bolt or your AI editor</p>
                  <p className="whitespace-pre-wrap rounded-md border border-mushi-rule bg-mushi-paper px-3 py-2 text-sm text-mushi-ink">
                    {findingPrompt(f)}
                  </p>
                  <CopyButton text={findingPrompt(f)} label="Copy" ctaId="check_copy_prompt" className={COPY_QUIET} />
                </div>
                {/* Reports stored before prompts existed show the fix text above already. */}
                {f.prompt?.trim() ? (
                  <details className="mt-3 text-sm text-mushi-ink">
                    <summary className="cursor-pointer py-1 font-medium text-mushi-ink-muted">If you use a code editor</summary>
                    <p className="mt-1">{f.fix}</p>
                  </details>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ))}

      {!clean ? (
        <details className="rounded-md border border-mushi-rule p-4">
          <summary className="cursor-pointer py-1 text-base font-semibold text-mushi-ink">
            What was checked <span className="text-sm font-normal text-mushi-ink-muted">({checkTally(rows)})</span>
          </summary>
          <div className="mt-4">
            <WhatWasChecked rows={rows} pages={read.pages} unfinished={read.unfinished} />
          </div>
        </details>
      ) : null}

      <section className="space-y-3 rounded-md border border-mushi-rule p-5">
        <h2 className="text-lg font-semibold text-mushi-ink">{CHECK_NEXT.heading}</h2>
        <p className="text-sm text-mushi-ink-muted">{CHECK_NEXT.body}</p>
        {claim ? (
          <div className="space-y-2">
            <a
              href={claim.href}
              data-mushi-cta={claim.ctaId}
              data-mushi-location="check_report"
              className="inline-block rounded-md bg-mushi-accent-fill px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
            >
              {claim.label}
            </a>
            <p className="text-xs text-mushi-ink-muted">{claim.privacy}</p>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <Link
            href={CHECK_NEXT.primary.href}
            data-mushi-cta={CHECK_NEXT.primary.ctaId}
            data-mushi-location="check_report"
            className={
              claim
                ? 'text-sm font-medium text-mushi-vermillion underline underline-offset-2'
                : 'inline-block rounded-md bg-mushi-accent-fill px-4 py-2 text-sm font-semibold text-white hover:opacity-90'
            }
          >
            {CHECK_NEXT.primary.label}
          </Link>
          <Link
            href={CHECK_NEXT.secondary.href}
            data-mushi-cta={CHECK_NEXT.secondary.ctaId}
            data-mushi-location="check_report"
            className="text-sm font-medium text-mushi-vermillion underline underline-offset-2"
          >
            {CHECK_NEXT.secondary.label}
          </Link>
        </div>
      </section>
    </div>
  )
}

const ROW_MARK: Record<CheckRowStatus, { glyph: string; word: string; tone: string }> = {
  passed: { glyph: '✓', word: 'Passed', tone: 'text-mushi-positive' },
  failed: { glyph: '✗', word: 'Problem found', tone: 'text-mushi-danger' },
  not_checked: { glyph: '–', word: 'Not checked', tone: 'text-mushi-ink-muted' },
}

const PAGE_MARK: Record<PageRow['state'], CheckRowStatus> = { opened: 'passed', error: 'failed', not_read: 'not_checked' }

/** A tick, cross or dash (shape, not only colour) with its word for screen readers. */
function Mark({ status }: { status: CheckRowStatus }) {
  const m = ROW_MARK[status]
  return (
    <>
      <span aria-hidden="true" className={`w-4 shrink-0 text-center font-bold leading-5 ${m.tone}`}>
        {m.glyph}
      </span>
      <span className="sr-only">{m.word}: </span>
    </>
  )
}

/** Every check with its result, then every page read or not read. */
function WhatWasChecked({ rows, pages, unfinished }: { rows: CheckRow[]; pages: PageRow[]; unfinished: string[] }) {
  return (
    <div className="space-y-6">
      <ul className="divide-y divide-mushi-rule rounded-md border border-mushi-rule bg-mushi-paper-wash">
        {rows.map((r) => (
          <li key={r.id} className="flex gap-3 px-3 py-2 text-sm leading-5">
            <Mark status={r.status} />
            <div className="min-w-0">
              <p className="font-medium text-mushi-ink">{r.label}</p>
              <p className="break-words text-mushi-ink-muted">{r.detail}</p>
            </div>
          </li>
        ))}
      </ul>
      <div className="space-y-2">
        <h3 className="text-base font-semibold text-mushi-ink">Pages read</h3>
        <ul className="divide-y divide-mushi-rule rounded-md border border-mushi-rule bg-mushi-paper-wash">
          {pages.map((p, i) => (
            <li key={`${p.path}-${i}`} className="flex gap-3 px-3 py-2 text-sm leading-5">
              <Mark status={PAGE_MARK[p.state]} />
              <p className="min-w-0 break-words text-mushi-ink">
                {p.state === 'not_read' ? <span className="font-medium">Could not read: </span> : null}
                <code className="break-all text-xs">{p.path}</code>
                <span className="text-mushi-ink-muted"> — {p.detail}</span>
              </p>
            </li>
          ))}
        </ul>
        {unfinished.length ? (
          <p className="text-xs text-mushi-ink-muted">Did not finish in time: {unfinished.join(', ')}.</p>
        ) : null}
      </div>
    </div>
  )
}
