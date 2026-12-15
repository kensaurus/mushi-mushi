import { Badge, RelativeTime } from '../ui'
import { ReportSourceTag } from '../reports/ReportSourceTag'
import { REPORT_SOURCE_META, reportSourceKind, reportSourceLabel } from '../../lib/reportSourceKind'
import { DEPLOY_LIVE_TONE, deployLiveLabel, deployLiveTitle } from './deployLive'
import { MetaChip } from './ReportSurface'
import { DeleteReportMenu } from './DeleteReportMenu'
import { reportHasReporter } from './reporterPresence'
import { StatusPill } from '../signal/StatusMark'
import { reportRunStatus } from '../reports/reportRunStatus'
import { statusLabel, severityGlowClass } from '../../lib/tokens'
import { useReportPresence } from '../../lib/reportPresence'
import { reportHeading } from '../../lib/clipText'
import { reporterLabel } from '../../lib/reporterLabel'
import { reporterReportsHref } from '../../lib/reportsListFilters'
import { isLocalDevUrl, LOCAL_DEV_TOOLTIP } from '../../lib/reportOrigin'
import { routePathname } from '../reports/reportRowAttribution'
import type { ReportDeployLive, ReportDetail } from './types'

export function ReportDetailHeader({
  report,
  reporterShort,
  showInternals = false,
  stateInHeader = false,
  onChanged,
}: {
  report: ReportDetail
  reporterShort: string
  /** Operator accounts: keep the reporter's short id beside the label. */
  showInternals?: boolean
  /**
   * The bug's one status sits in the bar above (BugStateBar, ADR 0075 §4), so
   * this card drops its status pill and deploy chip: "Fixing" here beside
   * "Fix failed" there would be the contradiction the bar removed.
   */
  stateInHeader?: boolean
  /** Read the report again after it was closed from the ⋯ menu. */
  onChanged?: () => void
}) {
  // Friendly display title: prefer the Stage-2 generated `title` (non-engineer
  // headline), fall back to technical summary, then raw description. Never
  // cut mid-word; the full text is on hover and behind "Show full".
  const heading = reportHeading(report)
  // Provenance: page route where the bug was felt, path only (no query/fragment)
  const pageRoute = routePathname(
    (report.environment as { route?: string } | null)?.route
      ?? (report.environment as { url?: string } | null)?.url,
  )
  const glow = severityGlowClass(report.severity)
  // Walk r8 #39: the owner (an operator) read "Signed-in user b850e61a" and "Session: ms_mxcwc".
  // Ids are not words: the chips say who and what in plain words for everyone, and an operator
  // finds the ids on hover.
  const reporter = reporterLabel(report, reporterShort)
  const reporterTitle = reporter.title ?? (showInternals && reporterShort ? `Reporter token ${reporterShort}` : null)
  // Where it came from. An alarm, a setup task or a check has no person
  // behind it: the Reporter chip says what filed it (owner's walkthrough,
  // 2026-11-17: a CloudWatch alarm read "Reporter: A user").
  const sourceRow = { source: report.source ?? null, metadata_source: (report.custom_metadata as { source?: string } | null)?.source ?? null, environment: report.environment }
  const sourceKind = reportSourceKind(sourceRow)
  const filedBy = sourceKind === 'user' ? null : REPORT_SOURCE_META[sourceKind]
  return (
    <div
      // mushi-mushi-allowlist: hand-rolled surface (cn/template; not Card tile)
      className={`mb-3 rounded-md border border-edge-subtle bg-surface-raised p-3 ${glow} ${glow ? 'motion-safe:transition-[transform,opacity]' : ''}`}
    >
      {/* No crumb in the card: the console's own crumb already reads
          "Bugs › …", and a second "Reports › …" named the page twice, with
          a different word (R2 sweep 2026-11-18). */}
      <div className="flex items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <ReportSourceTag report={sourceRow} reporterKind={(report as { reporter_kind?: string | null }).reporter_kind ?? null} />
          {stateInHeader ? null : <StatusPill status={reportRunStatus(report.status)} label={statusLabel(report.status)} />}
          {/* Source and status only: severity and category are set in the
              triage bar and read in the classification card. "Medium" and
              "Bug" were on the page five times each (round-3 sweep 2026-11-19). */}
          {report.deploy_live && !stateInHeader && <DeployLiveBadge deployLive={report.deploy_live} />}
          {/* "◆ Sentry" already leads the row; "via Sentry" said it again. */}
          {(report.custom_metadata as { source?: string } | null)?.source === 'sentry_webhook' && sourceKind !== 'sentry' && (
            <Badge title="Ingested from a Sentry webhook — errors and user feedback routed into Mushi Mushi">
              via Sentry
            </Badge>
          )}
          {isLocalDevUrl(report.environment?.url) && (
            <Badge title={LOCAL_DEV_TOOLTIP}>
              Local dev
            </Badge>
          )}
        </div>
        {/* The headline, as page text (no cut-off box, R2 sweep 2026-11-18).
            The short summary, not the full text: a clipped summary fell back
            to the raw Sentry dump, 3 lines at 1440 and 6 at 390, repeated word
            for word in User report > Description (round-3 sweep 2026-11-19).
            The full text is on hover and in Description. */}
        <h2
          className="mt-2 max-w-4xl text-lg font-semibold leading-snug text-balance text-fg wrap-break-word"
          title={heading.full !== heading.text ? heading.full : undefined}
          data-testid="report-detail-title"
        >
          {heading.text}
          {/* The tracker id that led the title, small and after it (N11, 2026-12-01). */}
          {heading.trackerId ? (
            <span className="ml-2 whitespace-nowrap text-xs font-normal text-fg-muted" data-testid="title-tracker-id">
              {heading.trackerId}
            </span>
          ) : null}
        </h2>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
          <MetaChip label="Reported">
            <RelativeTime value={report.created_at} />
          </MetaChip>
          <MetaChip
            label="Project"
            to={`/projects?project=${encodeURIComponent(report.project_id)}`}
            title={report.project_name ? `${report.project_name} (${report.project_id})` : report.project_id}
          >
            {report.project_name ? (
              <span>{report.project_name}</span>
            ) : (
              <span className="font-mono">{report.project_id.slice(0, 8)}</span>
            )}
          </MetaChip>
          <MetaChip
            label="Reporter"
            title={
              report.end_user_id
                ? 'All reports from this user (across sessions and devices)'
                : 'All reports from this reporter token (one browser/device)'
            }
            // Identified users filter by the durable end_users FK (stable
            // across devices); anonymous reporters fall back to the
            // per-device token hash.
            // No reporter (integration / Sentry import): no link. It used
            // to open /reports?reporter=null, an empty list.
            to={filedBy ? undefined : (reporterReportsHref(report) ?? undefined)}
          >
            <span className="max-w-48 truncate" title={filedBy?.hint ?? reporterTitle ?? undefined}>
              {filedBy ? `No user · ${reportSourceLabel(sourceRow)}` : reporter.text}
            </span>
            {/* Real spaces as well as the flex gap: copied text and screen
                readers read "Signed-in user b850e61a · view all", not
                "userb850e61a·" (report 1a629775). Whitespace between flex
                items takes no room, so the layout is unchanged. */}
            {reporter.shortId && !filedBy ? <>{' '}<span className="font-mono text-3xs text-fg-faint">{reporter.shortId}</span></> : null}
            {(report.reporter_identity?.jwt_verified_at || report.reporter_jwt_verified) && (
              <span
                className="text-3xs text-ok font-semibold"
                title="Identity verified via signed JWT"
              >
                ✓ verified
              </span>
            )}
            {reporterReportsHref(report) && !filedBy ? <>{' '}<span className="text-fg-faint">· view all</span></> : null}
          </MetaChip>
          {report.session_id && (
            <MetaChip
              label="Session"
              title={`All reports from session ${report.session_id}`}
              to={`/reports?session=${encodeURIComponent(report.session_id)}`}
            >
              {/* A session id ("ms_mxcwc") is not a word a person reads (walk r8 #39): the
                  chip says what the link does; the id is in its title. */}
              <span>all reports from this visit</span>
            </MetaChip>
          )}
          {pageRoute && (
            <MetaChip
              label="Page"
              title={`Activity for page: ${pageRoute}`}
              to={`/activity?route=${encodeURIComponent(pageRoute)}`}
            >
              <span className="font-mono max-w-56 truncate">{pageRoute}</span>
            </MetaChip>
          )}
          {report.area_tag && (
            <MetaChip
              label="Area"
              to={`/reports?area=${encodeURIComponent(report.area_tag)}`}
            >
              {report.area_tag}
            </MetaChip>
          )}
          {report.screenshot_url && (
            // The picture on this page refreshes its link; a raw link here would expire after an hour.
            <a
              href="#report-screenshot"
              className="flex flex-col gap-0.5 rounded border border-edge bg-surface-overlay px-2 py-1 text-xs hover:bg-surface-raised transition-opacity"
            >
              <span className="text-2xs font-semibold text-fg-secondary">Screenshot</span>
              <span className="text-fg-muted">view →</span>
            </a>
          )}
        </div>
      </div>
      <PresenceBadges reportId={report.id} projectId={report.project_id} />
      {/* At the far end, never beside Fix: owners and admins only. Closing needs no fix destination (F27). */}
      <DeleteReportMenu reportId={report.id} close={onChanged ? { status: report.status, source: report.source ?? null, hasReporter: reportHasReporter(report), onClosed: onChanged } : undefined} />
      </div>
    </div>
  )
}

/** The merged fix vs what production runs; the reason is on hover. */
function DeployLiveBadge({ deployLive }: { deployLive: ReportDeployLive }) {
  return (
    <Badge tone={DEPLOY_LIVE_TONE[deployLive.state]} title={deployLiveTitle(deployLive)}>
      <span data-testid="deploy-live">{deployLiveLabel(deployLive)}</span>
    </Badge>
  )
}

function PresenceBadges({ reportId, projectId }: { reportId: string; projectId: string }) {
  const { others } = useReportPresence({ reportId, projectId })
  if (others.length === 0) return null
  return (
    <div className="flex items-center gap-1.5 shrink-0">
      <span className="text-2xs text-fg-faint">Also viewing:</span>
      <div className="flex -space-x-1">
        {others.slice(0, 5).map((p) => (
          <div
            key={p.id}
            title={`${p.display_name ?? 'Unknown'} (${p.intent})`}
            className="w-6 h-6 rounded-full border border-edge bg-surface-raised text-2xs flex items-center justify-center font-medium overflow-hidden"
          >
            {p.avatar_url ? (
              <img src={p.avatar_url} alt={p.display_name ?? 'avatar'} width={24} height={24} className="w-full h-full object-cover" />
            ) : (
              (p.display_name ?? '?').slice(0, 2).toUpperCase()
            )}
          </div>
        ))}
        {others.length > 5 && (
          <div className="w-6 h-6 rounded-full border border-edge bg-surface-raised text-2xs flex items-center justify-center text-fg-muted">
            +{others.length - 5}
          </div>
        )}
      </div>
    </div>
  )
}
