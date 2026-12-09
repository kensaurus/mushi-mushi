import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Tooltip, Badge, CopyButton } from '../ui'
import { IconBolt } from '../icons'
import { ReportCodeText } from './ReportCodeText'
import type { ReportRow } from './types'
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
import { CHIP_TONE } from '../../lib/chipTone'
import { ebLabel } from '../../lib/experienceBreakdown'
import { FIRST_READ_LINE, isFirstRead } from '../../lib/experienceView'

/** Derives deterministic tag chips from already-present report fields.
 *  - page: route / URL path where the bug was felt
 *  - screenshot: report has an attached screenshot
 *  - area: AI-generated product-area label (e.g. "Checkout")
 *  No LLM call — purely from existing row data. */
/** The page the report came from, as a path ("/api/calendar"), or null. */
function rowPagePath(row: ReportRow): string | null {
  const route =
    (row.environment as { route?: string } | null | undefined)?.route
    ?? (row.environment as { url?: string } | null | undefined)?.url
  const path = routePathname(route)
  return path && path.startsWith('/') && path !== '/' ? path : null
}

/** `oneLine`: no wrapping, for the table row's second line (ADR 0081: a row is two lines). */
export function ReportTagChips({ row, className = '', oneLine = false }: { row: ReportRow; className?: string; oneLine?: boolean }) {
  // The info line above already shows this path (as the activity link): a
  // second chip put the same path on a third line of every row (2026-11-16).
  const pagePath = resolveReportPath(row).path === rowPagePath(row) ? null : rowPagePath(row)
  // screenshot_url / screenshot_path are not on ReportRow (they live on
  // ReportDetail) but may be present when the row is used in a wider context.
  // Access via unknown to avoid TS index-signature complaint.
  const rowAny = row as unknown as Record<string, unknown>
  const hasScreenshot = Boolean(rowAny['screenshot_url'] || rowAny['screenshot_path'])
  const area = row.area_tag
  // How the experience broke (ADR 0131), in plain words; `none` is no breakdown.
  const broke = row.eb_primary && row.eb_primary !== 'none' ? ebLabel(row.eb_primary) : null
  // Stage 1's first read, not checked yet (P1-B.2): a hollow mark and a dotted underline, as on
  // the bug page, so it never reads as a diagnosis.
  const firstRead = broke ? isFirstRead(row) : false

  const screenshotUrl = (rowAny['screenshot_url'] as string | undefined) ?? null

  if (!pagePath && !hasScreenshot && !area && !broke) return null
  const sentryIssue = sentryIssueIdFromPath(pagePath)

  return (
    <div className={`flex min-w-0 items-center gap-1 ${oneLine ? 'flex-nowrap' : 'flex-wrap'} ${className}`}>
      {sentryIssue && <SentryIssueChip id={sentryIssue} />}
      {pagePath && !sentryIssue && (
        <Tooltip portal content={`Activity for page: ${pagePath}`}>
          <Link
            to={`/activity?route=${encodeURIComponent(pagePath)}`}
            onClick={(e) => e.stopPropagation()}
            className={`inline-flex shrink-0 items-center gap-0.5 rounded-sm ${CHIP_TONE.neutral} px-1 py-px text-2xs font-mono hover:text-brand transition-opacity max-w-40 truncate`}
          >
            📄 {pagePath}
          </Link>
        </Tooltip>
      )}
      {hasScreenshot && screenshotUrl && (
        <Tooltip portal content="Open screenshot">
          <a
            href={screenshotUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className={`inline-flex shrink-0 items-center gap-0.5 rounded-sm ${CHIP_TONE.neutral} px-1 py-px text-2xs hover:text-brand transition-opacity`}
          >
            📷 screenshot
          </a>
        </Tooltip>
      )}
      {hasScreenshot && !screenshotUrl && (
        <Tooltip portal content="Screenshot attached">
          <Badge tone="neutral" className="shrink-0 cursor-help">
            📷 screenshot
          </Badge>
        </Tooltip>
      )}
      {area && (
        <Tooltip portal content={`Filter reports by area: ${area}`}>
          <Link
            to={`/reports?area=${encodeURIComponent(area)}`}
            onClick={(e) => e.stopPropagation()}
            className="inline-flex shrink-0 items-center rounded-sm border border-brand/25 bg-brand-muted/30 px-1 py-0.5 text-2xs font-medium text-brand-foreground hover:bg-brand-muted/50 transition-opacity"
          >
            {area}
          </Link>
        </Tooltip>
      )}
      {broke && (
        <Tooltip portal content={`How it broke${firstRead ? ` (${FIRST_READ_LINE.toLowerCase()})` : ''}. Show every report like this: ${broke}`}>
          <Link
            to={`/reports?breakdown=${encodeURIComponent(row.eb_primary ?? '')}`}
            onClick={(e) => e.stopPropagation()}
            className={`inline-flex shrink-0 items-center gap-1 text-2xs hover:text-fg hover:underline ${firstRead ? 'text-fg-muted' : 'text-fg-secondary'}`}
            data-testid="report-row-breakdown"
            data-first-read={firstRead || undefined}
            aria-label={firstRead ? `${broke}: ${FIRST_READ_LINE}` : undefined}
          >
            <span aria-hidden className="text-fg-muted">{firstRead ? '◇' : '◆'}</span>
            <span className={firstRead ? 'underline decoration-dotted underline-offset-2' : undefined}>{broke}</span>
          </Link>
        </Tooltip>
      )}
    </div>
  )
}

interface Props {
  row: ReportRow
  /** No wrapping: the table row's second line, clipped at the cell's edge (ADR 0081). */
  oneLine?: boolean
}

function LayerPill({ layer }: { layer: ReportLayer }) {
  const cfg = LAYER_PILL[layer]
  return (
    <Tooltip portal content={cfg.tooltip}>
      <Badge
        className={`inline-flex shrink-0 items-center rounded-sm px-1 py-px text-2xs font-semibold cursor-help ${cfg.tone}`}
      >
        {cfg.label}
      </Badge>
    </Tooltip>
  )
}

export function ReportRowLayerPill({ row }: Props) {
  const layer = inferReportLayer(row)
  if (!layer) return null
  return <LayerPill layer={layer} />
}

const META_SEP = (
  <span className="text-fg-faint/60 select-none" aria-hidden="true">
    ·
  </span>
)

export function ReportRowMeta({ row, oneLine = false }: Props) {
  const capture = captureMode(row.proactive_trigger, row)
  const who = reporterWho(row)
  // An anonymous reporter whose key only names the source ("anon·sentry" beside "sentry")
  // says the same thing twice: keep the source chip, carry the reporter in its tooltip.
  // A backlog item has no person behind it: the importer gave each row its own
  // anonymous key, so "anon·7ecd5c" read as a reporter (re-check 2026-12-01 night).
  const kind = reportSourceKind(row)
  const whoRepeatsSource = kind === 'backlog' || (!who.verified && who.label.toLowerCase().includes(capture.label.toLowerCase()))
  const captureTooltip = whoRepeatsSource && kind !== 'backlog' ? `${capture.tooltip} · ${who.tooltip}` : capture.tooltip
  // The source tag before the title already says "Sentry" / "User report" / "Backlog".
  const showCapture = showCaptureChip(capture.label, kind)
  const { path, fullTitle } = resolveReportPath(row)
  const traceShort = row.sentry_trace_id ? `${row.sentry_trace_id.slice(0, 7)}…` : null
  const sdkDetail = row.sdk_package
    ? `${row.sdk_package}${row.sdk_version ? `@${row.sdk_version}` : ''}`
    : null
  const app = row.project_name ? (
    <MetaChip tooltip={`App: ${row.project_name}`}>
      <span className="max-w-36 truncate">{row.project_name}</span>
    </MetaChip>
  ) : null

  const wrap = oneLine ? 'flex-nowrap overflow-hidden' : 'flex-wrap'
  if (!path && !traceShort) {
    return (
      <div className={`flex min-w-0 items-center gap-1 ${wrap}`}>
        {app}
        {showCapture && (
          <MetaChip tone={capture.tone} tooltip={captureTooltip}>
            {capture.label}
          </MetaChip>
        )}
        {!whoRepeatsSource && (
          <MetaChip tooltip={who.tooltip}>
            {who.verified && <span className="text-ok" aria-hidden="true">✓ </span>}
            {who.label}
          </MetaChip>
        )}
      </div>
    )
  }

  return (
    <div className={`flex min-w-0 items-center gap-x-1.5 gap-y-0.5 ${wrap}`}>
      {app}
      {showCapture && (
        <MetaChip tone={capture.tone} tooltip={captureTooltip}>
          {capture.label}
        </MetaChip>
      )}
      {!whoRepeatsSource && (
        <>
          {/* A separator only between two things: with no app or source chip before it,
              a leading "·" read as a stray mark (". | /" on Sentry rows, 2026-12-02). */}
          {app || showCapture ? META_SEP : null}
          <MetaChip tooltip={who.tooltip}>
            {who.verified && <span className="text-ok" aria-hidden="true">✓ </span>}
            <span className="max-w-36 truncate">{who.label}</span>
          </MetaChip>
        </>
      )}
      {path && sentryIssueIdFromPath(path) ? (
        <>
          {app || showCapture || !whoRepeatsSource ? META_SEP : null}
          <SentryIssueChip id={sentryIssueIdFromPath(path)!} />
        </>
      ) : path && (
        <>
          {app || showCapture || !whoRepeatsSource ? META_SEP : null}
          <Tooltip portal content={[fullTitle, sdkDetail].filter(Boolean).join(' · ') || path}>
            {path === rowPagePath(row) ? (
              <Link
                to={`/activity?route=${encodeURIComponent(path)}`}
                onClick={(e) => e.stopPropagation()}
                className="min-w-0 max-w-56 hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center"
              >
                <ReportCodeText title={fullTitle ?? path} className="max-w-full">
                  {path}
                </ReportCodeText>
              </Link>
            ) : (
              <span className="min-w-0 max-w-56 cursor-help">
                <ReportCodeText title={fullTitle ?? path} className="max-w-full">
                  {path}
                </ReportCodeText>
              </span>
            )}
          </Tooltip>
        </>
      )}
      {traceShort && (
        <Tooltip portal content={`Sentry trace: ${row.sentry_trace_id}`}>
          <Badge tone="info" className="shrink-0 font-mono cursor-help" icon={<IconBolt className="size-2.5" />}>
            
            {traceShort}
          </Badge>
        </Tooltip>
      )}
    </div>
  )
}

/** "Sentry issue" with the id behind a copy button, never a raw /issues/<id>/ path. */
function SentryIssueChip({ id }: { id: string }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5 text-2xs text-fg-secondary" data-testid="report-sentry-issue" onClick={(e) => e.stopPropagation()}>
      Sentry issue
      <CopyButton value={id} size="sm" label={`Copy Sentry issue id ${id}`} />
    </span>
  )
}

function MetaChip({
  children,
  tooltip,
  tone = CHIP_TONE.neutral,
}: {
  children: ReactNode
  tooltip: string
  tone?: string
}) {
  return (
    <Tooltip portal content={tooltip}>
      <Badge
        className={`inline-flex max-w-full min-w-0 shrink-0 items-center truncate rounded-sm px-1 py-px text-2xs font-medium cursor-help ${tone}`}
      >
        {children}
      </Badge>
    </Tooltip>
  )
}
