/**
 * FILE: apps/admin/src/components/report-detail/SentryContextPanel.tsx
 * PURPOSE: Side-rail panel for the report detail page that surfaces the
 *          Sentry context the SDK captured at report time, plus a dual
 *          breadcrumb timeline that interleaves Mushi-side breadcrumbs
 *          with Sentry-side breadcrumbs in one chronological stream.
 *
 *          The triage operator's mental model is "what was the user
 *          doing right before this broke?" — one timeline answers that
 *          regardless of which SDK captured each crumb. We colour-code
 *          by source (Mushi = brand, Sentry = sentry-purple) so the
 *          eye still reads the trail as one fabric while showing
 *          provenance. A crumb's JSON block is a keyboard scroll region
 *          only while it overflows, and each one is named with its
 *          place in the timeline so the landmarks are not identical.
 */

import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Section, Badge, Btn, CodeValue } from '../ui'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { formatRelative as formatAgo } from '../ui/metrics'
import { IconBolt, IconExternalLink, IconClock, IconLink, IconAlertTriangle } from '../icons'
import type {
  ReportBreadcrumb,
  ReportSentryBreadcrumb,
  ReportSentryContext,
  ReportSentryLink,
} from './types'
import { sentryLastSeenAt } from './sentryLastEvent'
import { sentryIssueLink } from '../../lib/sentryIssueLink'
import { consoleDate } from '../../lib/format'
import { useMayChangeReport } from '../../lib/reportWrite'

interface Props {
  /** Mushi-side breadcrumbs from `reports.breadcrumbs`. May be null/empty. */
  mushiBreadcrumbs?: ReportBreadcrumb[] | null
  /** Sentry-side breadcrumbs (lives under `custom_metadata.sentry`). */
  sentryContext?: ReportSentryContext | null
  /** Top-level Sentry IDs that always live on dedicated columns. */
  sentryEventId?: string | null
  sentryReplayId?: string | null
  sentryTraceId?: string | null
  sentryRelease?: string | null
  sentryEnvironment?: string | null
  /** Pre-built deeplink to the Sentry issue page; used as the CTA. */
  sentryIssueUrl?: string | null
  /** The Sentry issues this report came from, with their resolve state. */
  sentryLinks?: ReportSentryLink[] | null
  /** Tags surface — also rendered as filter chips. */
  tags?: Record<string, string | number | boolean> | null
  /** With the report's status, a closed report offers to close its Sentry issues here. */
  reportId?: string
  reportStatus?: string | null
  /** Called after Sentry issues were closed, so the page reads the report again. */
  onSentryClosed?: () => void
  /** The page lists missing breadcrumbs on its one "Not captured" line. */
  hideNoBreadcrumbsNote?: boolean
  /**
   * The newest Sentry event Mushi received for this report (sentryLastEventAt), so an old error does not read as live.
   * Shown only when no link carries Sentry's own last seen (`last_seen_at`), which wins.
   */
  lastEventAt?: string | null
  /** Inside the bug page's Evidence fold: no heading of its own, the fold's row is the heading. */
  bare?: boolean
}

/** What closing a report's open Sentry issues does: mirrors sentryCloseKind in api/routes/report-sentry.ts. */
function sentryCloseKind(status: string | null | undefined): 'resolve' | 'archive' | null {
  if (status === 'fixed' || status === 'resolved') return 'resolve'
  if (status === 'dismissed') return 'archive'
  return null
}

/**
 * The report is closed and a linked Sentry issue is still open, so Sentry can be told here: the panel's
 * one action. The bug page opens the Sentry row for it, as for any state that needs you.
 */
export function sentryStillOpen(reportStatus: string | null | undefined, links: ReadonlyArray<ReportSentryLink> | null | undefined): boolean {
  return Boolean(sentryCloseKind(reportStatus)) && (links ?? []).some((l) => !l.resolved_at && !l.archived_at)
}

interface SentryCloseReply {
  kind: 'resolve' | 'archive'
  done: string[]
  failed: Array<{ issueId: string; error: string }>
}

interface UnifiedCrumb {
  source: 'mushi' | 'sentry'
  ts: number
  category?: string
  level?: string
  message?: string
  data?: Record<string, unknown>
}

const LEVEL_TONE: Record<string, string> = {
  error: 'text-danger',
  warning: 'text-warn',
  info: 'text-fg-secondary',
  debug: 'text-fg-muted',
}

const SOURCE_DOT: Record<UnifiedCrumb['source'], string> = {
  // brand-aligned dot for Mushi-side; deliberately distinct from
  // Sentry's own purple so the operator can read provenance at a
  // glance without reading the source label.
  mushi: 'bg-brand',
  sentry: 'bg-viz-sentry',
}

const SOURCE_LABEL: Record<UnifiedCrumb['source'], string> = {
  mushi: 'Mushi Mushi',
  sentry: 'Sentry',
}

/**
 * Merge Mushi + Sentry breadcrumbs into one chronologically-sorted
 * stream. We tolerate missing timestamps from Sentry (rare but
 * happens on early-init events) by treating them as oldest — better
 * than dropping them silently.
 */
function unifyTimelines(
  mushi: ReportBreadcrumb[] | undefined | null,
  sentry: ReportSentryBreadcrumb[] | undefined | null,
): UnifiedCrumb[] {
  const out: UnifiedCrumb[] = []
  for (const c of mushi ?? []) {
    out.push({
      source: 'mushi',
      ts: c.timestamp,
      category: c.category,
      level: c.level,
      message: c.message,
      data: c.data,
    })
  }
  for (const c of sentry ?? []) {
    // Sentry stores timestamps in seconds (epoch). Mushi stores ms.
    // We coerce to ms here so the merge is comparable.
    const raw = typeof c.timestamp === 'number' ? c.timestamp : 0
    const tsMs = raw < 1e12 ? raw * 1000 : raw
    out.push({
      source: 'sentry',
      ts: tsMs,
      category: c.category,
      level: c.level,
      message: c.message,
      data: c.data,
    })
  }
  return out.sort((a, b) => a.ts - b.ts)
}

function safeStringify(o: unknown): string {
  try {
    return JSON.stringify(o, null, 2)
  } catch {
    return String(o)
  }
}

/** Same overflow check as CodePanel: a box that can scroll, not one merely styled overflow:auto. */
function contentOverflows(el: HTMLElement): boolean {
  return el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1
}

function breadcrumbDataLabel(index: number, message?: string): string {
  const base = `Breadcrumb ${index + 1} data`
  const trimmed = message?.trim()
  return trimmed ? `${base}: ${trimmed}` : base
}

function BreadcrumbDataPre({
  data,
  index,
  message,
}: {
  data: Record<string, unknown>
  index: number
  message?: string
}) {
  const text = safeStringify(data)
  const ref = useRef<HTMLPreElement>(null)
  const [overflows, setOverflows] = useState(false)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setOverflows(contentOverflows(el))
    measure()
    const details = el.closest('details')
    details?.addEventListener('toggle', measure)
    if (typeof ResizeObserver === 'undefined') {
      return () => details?.removeEventListener('toggle', measure)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => {
      details?.removeEventListener('toggle', measure)
      observer.disconnect()
    }
  }, [text])

  return (
    <pre
      ref={ref}
      tabIndex={overflows ? 0 : undefined}
      role={overflows ? 'region' : undefined}
      aria-label={overflows ? breadcrumbDataLabel(index, message) : undefined}
      className="mushi-code-block mushi-code-body mt-1 text-2xs font-mono rounded-sm p-1.5 overflow-x-auto whitespace-pre-wrap break-words focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/40"
    >
      {text}
    </pre>
  )
}

function formatRelative(ms: number, anchor: number): string {
  if (!ms || !anchor) return ''
  const delta = ms - anchor
  const abs = Math.abs(delta)
  if (abs < 1000) return `${delta >= 0 ? '+' : '−'}${abs}ms`
  if (abs < 60_000) return `${delta >= 0 ? '+' : '−'}${(abs / 1000).toFixed(1)}s`
  if (abs < 3600_000) return `${delta >= 0 ? '+' : '−'}${Math.round(abs / 60_000)}m`
  return `${delta >= 0 ? '+' : '−'}${Math.round(abs / 3600_000)}h`
}

type ShowsInput = Pick<
  Props,
  'mushiBreadcrumbs' | 'sentryContext' | 'sentryEventId' | 'sentryReplayId' | 'sentryTraceId' | 'sentryRelease' | 'sentryEnvironment' | 'sentryIssueUrl' | 'sentryLinks' | 'tags' | 'lastEventAt'
>

/**
 * Whether the panel has anything to show. The bug page asks this before it draws the panel's
 * Evidence row, so a folded row never opens onto nothing.
 */
export function sentryContextShows(p: ShowsInput): boolean {
  const ctx = p.sentryContext
  const ids = [
    p.sentryEventId ?? ctx?.eventId,
    p.sentryReplayId ?? ctx?.replayId,
    p.sentryTraceId ?? ctx?.traceId,
    p.sentryRelease ?? ctx?.release,
    p.sentryEnvironment ?? ctx?.environment,
    ctx?.transactionName,
  ]
  const links = p.sentryLinks ?? []
  // A report imported from Sentry often carries only the issue link: it still
  // needs this card, for the link and for "resolves when the fix merges".
  return (
    ids.some(Boolean) ||
    unifyTimelines(p.mushiBreadcrumbs, ctx?.breadcrumbs).length > 0 ||
    Boolean(p.tags && Object.keys(p.tags).length > 0) ||
    Boolean(sentryIssueLink(p.sentryIssueUrl, links, ctx?.issueUrl)) ||
    links.length > 0 ||
    Boolean(p.lastEventAt) ||
    Boolean(sentryLastSeenAt(links))
  )
}

export function SentryContextPanel({
  mushiBreadcrumbs,
  sentryContext,
  sentryEventId,
  sentryReplayId,
  sentryTraceId,
  sentryRelease,
  sentryEnvironment,
  sentryIssueUrl,
  sentryLinks,
  tags,
  reportId,
  reportStatus,
  onSentryClosed,
  hideNoBreadcrumbsNote = false,
  lastEventAt = null,
  bare = false,
}: Props) {
  const toast = useToast()
  const [closing, setClosing] = useState(false)
  const unified = useMemo(
    () => unifyTimelines(mushiBreadcrumbs, sentryContext?.breadcrumbs),
    [mushiBreadcrumbs, sentryContext?.breadcrumbs],
  )

  const lastTs = unified.length > 0 ? unified[unified.length - 1].ts : 0

  const eventId = sentryEventId ?? sentryContext?.eventId ?? null
  const replayId = sentryReplayId ?? sentryContext?.replayId ?? null
  const traceId = sentryTraceId ?? sentryContext?.traceId ?? null
  const spanId = sentryContext?.spanId ?? null
  const release = sentryRelease ?? sentryContext?.release ?? null
  const environment = sentryEnvironment ?? sentryContext?.environment ?? null
  const transactionName = sentryContext?.transactionName ?? null
  const sentryUser = sentryContext?.user ?? null
  const links = sentryLinks ?? []
  // Sentry's own last seen when stored on a link; else what Mushi Mushi received.
  const seenInSentryAt = sentryLastSeenAt(links)
  const closeKind = sentryCloseKind(reportStatus)
  const mayChange = useMayChangeReport()
  const canClose = mayChange && Boolean(reportId) && sentryStillOpen(reportStatus, links)

  async function closeInSentry() {
    if (!reportId) return
    setClosing(true)
    try {
      const res = await apiFetch<SentryCloseReply>(`/v1/admin/reports/${reportId}/sentry/close`, { method: 'POST' })
      if (!res.ok) {
        toast.error('Sentry was not changed', res.error?.message ?? 'Retry in a moment.')
        return
      }
      const done = res.data?.done.length ?? 0
      const failed = res.data?.failed.length ?? 0
      if (failed > 0) toast.error(`${failed} Sentry issue${failed === 1 ? '' : 's'} not changed`, res.data?.failed[0]?.error ?? 'Check the Sentry token.')
      else if (done > 0) toast.success(res.data?.kind === 'archive' ? 'Archived in Sentry' : 'Resolved in Sentry', 'Sentry reopens it if the error comes back.')
      onSentryClosed?.()
    } finally {
      setClosing(false)
    }
  }
  const issueUrl = sentryIssueLink(sentryIssueUrl, links, sentryContext?.issueUrl)

  const hasSentry =
    Boolean(eventId || replayId || traceId || release || environment || transactionName)

  const hasTags = tags && Object.keys(tags).length > 0
  const tagEntries = useMemo(
    () => (tags ? Object.entries(tags).slice(0, 24) : []),
    [tags],
  )

  if (!sentryContextShows({ mushiBreadcrumbs, sentryContext, sentryEventId, sentryReplayId, sentryTraceId, sentryRelease, sentryEnvironment, sentryIssueUrl, sentryLinks, tags, lastEventAt })) {
    // Don't render an empty card — the report didn't carry any
    // observability extras. The detail page already has enough chrome.
    return null
  }

  const openInSentry = issueUrl ? (
    <a
      href={issueUrl}
      target="_blank"
      rel="noreferrer noopener"
      className="inline-flex items-center gap-1 text-2xs text-fg-secondary hover:text-fg"
      title="Open this trace in Sentry"
    >
      Open in Sentry
      <IconExternalLink className="size-3" />
    </a>
  ) : undefined

  const body = (
    <>
      {seenInSentryAt ? (
        <p
          className="mb-2 flex flex-wrap items-center gap-1.5 text-xs text-fg-muted"
          data-testid="sentry-last-event"
          title={`${consoleDate(seenInSentryAt, { time: true })}. Sentry's own last event for this issue, as of the last time Mushi Mushi heard from Sentry about it.`}
        >
          <IconClock className="size-3 shrink-0" aria-hidden="true" />
          <span>Last seen in Sentry:</span>
          <span className="font-medium text-fg-secondary">{formatAgo(seenInSentryAt)}</span>
        </p>
      ) : lastEventAt && (
        <p
          className="mb-2 flex flex-wrap items-center gap-1.5 text-xs text-fg-muted"
          data-testid="sentry-last-event"
          title={`${consoleDate(lastEventAt, { time: true })}. Mushi Mushi records the event it filed this from, and a later one only when it reopens a fixed report; Sentry may have seen newer events.`}
        >
          <IconClock className="size-3 shrink-0" aria-hidden="true" />
          <span>Last Sentry event Mushi Mushi received:</span>
          <span className="font-medium text-fg-secondary">{formatAgo(lastEventAt)}</span>
        </p>
      )}
      {links.length > 0 && (
        <ul className="mb-3 space-y-1 text-2xs" aria-label="Sentry issues">
          {links.map((link) => (
            <li key={link.external_id} className="flex flex-wrap items-center gap-1.5 min-w-0">
              <span className="text-fg-muted shrink-0">Sentry issue</span>
              {link.external_url ? (
                <a
                  href={link.external_url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="text-fg-secondary hover:text-fg hover:underline"
                >
                  {link.external_id}
                </a>
              ) : (
                <span className="text-fg-secondary">{link.external_id}</span>
              )}
              {link.resolved_at ? (
                <Badge tone="ok" title={consoleDate(link.resolved_at, { time: true })}>
                  Resolved in Sentry {formatAgo(link.resolved_at)}
                </Badge>
              ) : link.archived_at ? (
                <Badge tone="neutral" title={consoleDate(link.archived_at, { time: true })}>
                  Archived in Sentry {formatAgo(link.archived_at)}
                </Badge>
              ) : closeKind ? (
                <Badge tone="warn">Still open in Sentry</Badge>
              ) : (
                <Badge tone="neutral">Resolves in Sentry when the fix merges</Badge>
              )}
            </li>
          ))}
        </ul>
      )}
      {canClose && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-2xs text-fg-muted">
          <Btn kind="send" size="sm" variant="primary" loading={closing} onClick={() => void closeInSentry()} data-testid="sentry-close">
            {closeKind === 'archive' ? 'Archive in Sentry' : 'Resolve in Sentry'}
          </Btn>
          <span>
            {closeKind === 'archive'
              ? 'This report is closed, so Sentry can stop listing it. Sentry brings it back if it escalates.'
              : 'This report is fixed, so Sentry can stop listing it. Sentry reopens it if the error comes back.'}
          </span>
        </div>
      )}

      {hasSentry && (
        <div className="mb-3 grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-2 text-2xs">
          {eventId && (
            <IdRow label="Event id" value={eventId} mono />
          )}
          {replayId && (
            <IdRow label="Replay id" value={replayId} mono />
          )}
          {traceId && (
            <IdRow label="Trace id" value={traceId} mono />
          )}
          {spanId && (
            <IdRow label="Span id" value={spanId} mono />
          )}
          {transactionName && (
            <IdRow label="Transaction" value={transactionName} mono={false} />
          )}
          {release && (
            <IdRow label="Release" value={release} mono />
          )}
          {environment && (
            <div className="flex items-center gap-1.5">
              <span className="text-fg-muted">Env</span>
              <Badge>
                {environment}
              </Badge>
            </div>
          )}
          {sentryUser?.id && (
            <IdRow
              label="Sentry user"
              value={sentryUser.email ?? sentryUser.username ?? sentryUser.id}
              mono={false}
            />
          )}
        </div>
      )}

      {hasTags && (
        <div className="mb-3">
          <h3 className="text-sm font-semibold text-fg mb-1">
            Tags
          </h3>
          <div className="flex flex-wrap gap-1">
            {tagEntries.map(([k, v]) => (
              <Badge
                key={k}
                title={`Filter all reports where ${k} = ${String(v)}`}
              >
                <span className="text-fg-muted">{k}</span>
                <span className="mx-0.5 text-fg-faint">:</span>
                <span>{String(v)}</span>
              </Badge>
            ))}
          </div>
        </div>
      )}

      {unified.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-1">
            <h3 className="text-sm font-semibold text-fg flex items-center gap-1.5">
              <IconClock className="size-3" /> Breadcrumb timeline
            </h3>
            <div className="flex items-center gap-3 text-2xs text-fg-faint">
              <span className="inline-flex items-center gap-1">
                <span className={`size-2 rounded-full ${SOURCE_DOT.mushi}`} aria-hidden />
                Mushi Mushi
              </span>
              <span className="inline-flex items-center gap-1">
                <span className={`size-2 rounded-full ${SOURCE_DOT.sentry}`} aria-hidden />
                Sentry
              </span>
            </div>
          </div>
          <ol
            tabIndex={0}
            aria-label="Breadcrumbs"
            // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
            className="relative ml-1 border-l border-edge-subtle space-y-2 pl-3 max-h-[28rem] overflow-y-auto pr-1 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/40"
          >
            {unified.map((c, i) => (
              <li key={i} className="relative">
                <span
                  aria-hidden
                  className={`absolute -left-[14px] top-1.5 size-2 rounded-full ${SOURCE_DOT[c.source]} ring-2 ring-surface`}
                />
                <div className="flex flex-wrap items-baseline gap-1.5">
                  {/* mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas) */}
                  <span className="text-2xs text-fg-faint min-w-[3rem]">
                    {formatRelative(c.ts, lastTs)}
                  </span>
                  <span className="text-2xs text-fg-muted">
                    {SOURCE_LABEL[c.source]}
                  </span>
                  {c.category && (
                    <Badge>
                      {c.category}
                    </Badge>
                  )}
                  {c.level && c.level !== 'info' && (
                    <span
                      className={`inline-flex items-center gap-1 text-2xs ${LEVEL_TONE[c.level] ?? 'text-fg-muted'}`}
                    >
                      {c.level === 'error' || c.level === 'warning' ? (
                        <IconAlertTriangle className="size-3" />
                      ) : null}
                      {c.level}
                    </span>
                  )}
                </div>
                {c.message && (
                  <p className="mt-0.5 text-xs text-fg leading-snug whitespace-pre-wrap break-words">
                    {c.message}
                  </p>
                )}
                {c.data && Object.keys(c.data).length > 0 && (
                  <details className="mt-1 group">
                    <summary className="text-2xs text-fg-muted hover:text-fg cursor-pointer select-none inline-flex items-center gap-1">
                      <span className="opacity-60 group-open:opacity-100">›</span>
                      data
                    </summary>
                    <BreadcrumbDataPre data={c.data} index={i} message={c.message} />
                  </details>
                )}
              </li>
            ))}
          </ol>
        </div>
      )}

      {!unified.length && !hasTags && hasSentry && !hideNoBreadcrumbsNote && (
        <p className="text-xs text-fg-faint italic mt-1">
          No breadcrumbs were captured for this report — Sentry IDs only.
        </p>
      )}

      {issueUrl && (
        // One text run beside the icon: as an inline-flex row each text node
        // became its own squeezed column at 390px (sweep 2026-11-18).
        <p className="mt-3 flex items-start gap-1 text-xs text-fg-muted" data-testid="sentry-backlink-note">
          <IconLink className="size-3 mt-0.5 shrink-0" />
          <span className="min-w-0">
            Bidirectional link: this report's id is also tagged on the Sentry scope as{' '}
            <code className="rounded-sm bg-surface-overlay px-1 py-0.5 font-mono">mushi.report_id</code>, so later Sentry events link back to this report.
          </span>
        </p>
      )}
    </>
  )

  // In the bug page's Evidence fold the row is the heading: the link to Sentry leads the body.
  if (bare) {
    return (
      <div data-testid="sentry-context">
        {openInSentry ? <p className="mb-2">{openInSentry}</p> : null}
        {body}
      </div>
    )
  }

  return (
    <Section title="Sentry context" icon={<IconBolt />} action={openInSentry}>
      {body}
    </Section>
  )
}

function IdRow({
  label,
  value,
  mono,
}: {
  label: string
  value: string
  mono: boolean
}) {
  return (
    <div className="flex items-center gap-1.5 min-w-0">
      <span className="text-fg-muted shrink-0">{label}</span>
      <CodeValue
        value={value}
        inline
        tone="id"
        className={`min-w-0 ${mono ? '' : 'font-sans'}`}
      />
    </div>
  )
}
