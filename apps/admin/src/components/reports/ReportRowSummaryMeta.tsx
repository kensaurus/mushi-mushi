import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Tooltip, Badge, CopyButton } from '../ui'
import { IconBolt } from '../icons'
import { ReportCodeText } from './ReportCodeText'
import { agoWords, type ReportRow } from './types'
import { ReportSourceTag } from './ReportSourceTag'
import { reportSourceKind } from '../../lib/reportSourceKind'
import {
  captureMode,
  showCaptureChip,
  inferReportLayer,
  LAYER_PILL,
  reporterWho,
  resolveReportPath,
  routePathname,
  sentryIssueIdFromPath,
  type ReportLayer,
} from './reportRowAttribution'
import { ebLabel } from '../../lib/experienceBreakdown'
import { BREAKDOWN_MARK, FAMILY_ONLY_HINT, breakdownWords, isFirstRead } from '../../lib/experienceView'
import { consoleDate } from '../../lib/format'
import { Sign } from '../signal/Sign'

/** The page the report came from, as a path ("/api/calendar"), or null. */
function rowPagePath(row: ReportRow): string | null {
  const env = row.environment as { route?: string; url?: string } | null | undefined
  const path = routePathname(env?.route ?? env?.url)
  return path && path.startsWith('/') && path !== '/' ? path : null
}

/**
 * How the experience broke (ADR 0131), as a link to every report like it. ◆ is a checked breakdown; ◇ a
 * first read, dotted and, until first reads agree often enough, only its family; ◌ a check's finding,
 * "Would show as: …" (review r7 S4). Nothing when there is none.
 */
export function BreakdownLink({ row }: { row: ReportRow }) {
  const bd = breakdownWords(breakdownRow(row))
  if (!bd) return null
  const firstRead = isFirstRead(row)
  return (
    <Tooltip portal content={breakdownTooltip(bd)}>
      <Link
        to={`/reports?breakdown=${encodeURIComponent(bd.filter)}`}
        onClick={(e) => e.stopPropagation()}
        className={`inline-flex min-w-0 items-baseline gap-1 text-left hover:text-fg hover:underline ${bd.mark === 'checked' ? 'text-fg-secondary' : 'text-fg-muted'}`}
        data-testid="report-row-breakdown"
        data-mark={bd.mark}
        data-first-read={firstRead || undefined}
        data-family-only={bd.familyOnly || undefined}
        aria-label={bd.mark === 'checked' ? undefined : `${bd.words}: ${BREAKDOWN_MARK[bd.mark].label}`}
      >
        <Sign char={BREAKDOWN_MARK[bd.mark].glyph} className="text-fg-muted" />
        <span className={firstRead ? 'underline decoration-dotted underline-offset-2' : undefined}>{bd.words}</span>
      </Link>
    </Tooltip>
  )
}

/** The list carries custom_metadata.source as metadata_source: a check finding can be named there. */
function breakdownRow(row: ReportRow) {
  return { ...row, custom_metadata: row.metadata_source ? { source: row.metadata_source } : null }
}

/**
 * The "How it broke" column: the plain words alone. Whether anybody checked them is on hover, in words
 * for a screen reader, and drawn in the panel.
 */
export function BreakdownWords({ row }: { row: ReportRow }) {
  const bd = breakdownWords(breakdownRow(row))
  if (!bd) return null
  if (bd.familyOnly && bd.filter === 'O') {
    const why = 'A first read put it under Others, which says too little to show here. Nobody has checked it yet.'
    return <span className="block" title={why} data-testid="report-row-broke" data-mark={bd.mark}>&nbsp;<span className="sr-only">{why}</span></span>
  }
  const words = bd.familyOnly ? bd.words : (ebLabel(row.eb_primary) ?? bd.words)
  const open = bd.mark !== 'checked'
  return (
    <span
      className="block truncate text-sm text-fg-secondary"
      title={open ? `${words}. ${BREAKDOWN_MARK[bd.mark].label}.` : words}
      data-testid="report-row-broke"
      data-mark={bd.mark}
    >
      {words}
      {open ? <span className="sr-only"> ({BREAKDOWN_MARK[bd.mark].label})</span> : null}
    </span>
  )
}

/** The link's hover: what the mark means, and what it opens. */
function breakdownTooltip(bd: NonNullable<ReturnType<typeof breakdownWords>>): string {
  const what = bd.mark === 'checked' ? 'How it broke' : `How it broke (${BREAKDOWN_MARK[bd.mark].label.toLowerCase()})`
  return `${what}.${bd.familyOnly ? ` ${FAMILY_ONLY_HINT}` : ''} Show every report like this.`
}

function LayerPill({ layer }: { layer: ReportLayer }) {
  const cfg = LAYER_PILL[layer]
  return (
    <Tooltip portal content={cfg.tooltip}>
      <Badge className={`cursor-help ${cfg.tone}`}>{cfg.label}</Badge>
    </Tooltip>
  )
}

/** Where in the app it happened: the area, the page or code path, the layer and the Sentry trace. Null when nothing says. */
export function reportWhere(row: ReportRow): ReactNode | null {
  const { path, fullTitle } = resolveReportPath(row)
  const page = rowPagePath(row)
  const layer = inferReportLayer(row)
  const sentryIssue = sentryIssueIdFromPath(path) ?? sentryIssueIdFromPath(page)
  const sdk = row.sdk_package ? `${row.sdk_package}${row.sdk_version ? `@${row.sdk_version}` : ''}` : null
  if (!path && !page && !layer && !row.area_tag && !row.sentry_trace_id) return null
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      {row.area_tag ? (
        <Tooltip portal content={`Show every report in ${row.area_tag}`}>
          <Link to={`/reports?area=${encodeURIComponent(row.area_tag)}`} className="text-fg hover:underline">{row.area_tag}</Link>
        </Tooltip>
      ) : null}
      {sentryIssue ? <SentryIssueChip id={sentryIssue} /> : null}
      {page && !sentryIssue ? (
        <Tooltip portal content={`Activity on ${page}`} className="min-w-0 max-w-full">
          <Link to={`/activity?route=${encodeURIComponent(page)}`} className="min-w-0 max-w-full hover:underline">
            <ReportCodeText title={page} className="max-w-full">{page}</ReportCodeText>
          </Link>
        </Tooltip>
      ) : null}
      {path && path !== page && !sentryIssueIdFromPath(path) ? (
        <Tooltip portal content={[fullTitle, sdk].filter(Boolean).join(' · ') || path} className="min-w-0 max-w-full">
          <span className="min-w-0 max-w-full cursor-help">
            <ReportCodeText title={fullTitle ?? path} className="max-w-full">{path}</ReportCodeText>
          </span>
        </Tooltip>
      ) : null}
      {layer ? <LayerPill layer={layer} /> : null}
      {row.sentry_trace_id ? (
        <Tooltip portal content={`Sentry trace: ${row.sentry_trace_id}`}>
          <Badge tone="info" className="cursor-help" icon={<IconBolt className="size-2.5" />}>{`${row.sentry_trace_id.slice(0, 7)}…`}</Badge>
        </Tooltip>
      ) : null}
    </span>
  )
}

/** Who filed it, and how it was captured when that adds something. */
export function FiledBy({ row }: { row: ReportRow }) {
  const capture = captureMode(row.proactive_trigger, row)
  const who = reporterWho(row)
  const kind = reportSourceKind(row)
  // "anon·sentry" beside "sentry", or a backlog row's made-up key, says nothing: the source tag does.
  const whoRepeatsSource = kind === 'backlog' || (!who.verified && who.label.toLowerCase().includes(capture.label.toLowerCase()))
  const shot = row as unknown as { screenshot_url?: string | null; screenshot_path?: string | null }
  return (
    <>
      {/* An audit files through the same door as a person: "User report" over a finding read in code was false. */}
      {kind === 'user' && row.known_by === 'inferred' ? 'An audit' : <ReportSourceTag report={row} className="align-text-bottom" />}
      {showCaptureChip(capture.label, kind) ? <> · <span className="cursor-help" title={capture.tooltip}>{capture.label}</span></> : null}
      {whoRepeatsSource ? null : (
        <>
          {' · '}
          <span className="wrap-break-word cursor-help" title={who.tooltip}>
            {who.verified ? <Sign char="✓" className="mr-1 text-ok" /> : null}
            {who.label}
          </span>
        </>
      )}
      {' · '}
      <span className="whitespace-nowrap" title={consoleDate(row.created_at, { time: true })}>{agoWords(row.created_at)}</span>
      {shot.screenshot_url || shot.screenshot_path ? ' · with a screenshot' : null}
    </>
  )
}

/** "Sentry issue" with the id behind a copy button, never a raw /issues/<id>/ path. */
function SentryIssueChip({ id }: { id: string }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5 text-fg-secondary" data-testid="report-sentry-issue" onClick={(e) => e.stopPropagation()}>
      Sentry issue
      <CopyButton value={id} size="sm" label={`Copy Sentry issue id ${id}`} />
    </span>
  )
}
