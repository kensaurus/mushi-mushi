import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Badge, RelativeTime } from '../ui'
import { ReportSourceTag } from '../reports/ReportSourceTag'
import { REPORT_SOURCE_META, reportSourceKind } from '../../lib/reportSourceKind'
import { DEPLOY_LIVE_TONE, deployLiveLabel, deployLiveTitle } from './deployLive'
import { BugFactsBeside, Fact } from '../reports/BugFacts'
import { DeleteReportMenu } from './DeleteReportMenu'
import { inlineMarkdown } from '../../lib/inlineMarkdown'
import { bugCause } from './bugCause'
import { VitalText } from '../signal/VitalText'
import { reportHasReporter } from './reporterPresence'
import { StatusPill } from '../signal/StatusMark'
import { reportRunStatus } from '../reports/reportRunStatus'
import { statusLabel } from '../../lib/tokens'
import { useReportPresence } from '../../lib/reportPresence'
import { reportHeading } from '../../lib/clipText'
import { reporterLabel } from '../../lib/reporterLabel'
import { reporterReportsHref } from '../../lib/reportsListFilters'
import { isLocalDevUrl, LOCAL_DEV_TOOLTIP } from '../../lib/reportOrigin'
import { routePathname } from '../reports/reportRowAttribution'
import type { ReportDeployLive, ReportDetail } from './types'
import { Sign } from '../signal/Sign'

export function ReportDetailHeader({
  report,
  reporterShort,
  showInternals = false,
  stateInHeader = false,
  state,
  onChanged,
}: {
  report: ReportDetail
  reporterShort: string
  /** Operator accounts: keep the reporter's short id beside the label. */
  showInternals?: boolean
  /**
   * The bug's one status is `state` (BugStateBar, ADR 0075 §4), so
   * this card drops its status pill and deploy chip: "Fixing" here beside
   * "Fix failed" there would be the contradiction the bar removed.
   */
  stateInHeader?: boolean
  /** The bug's status and its one button, under the title. */
  state?: ReactNode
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
  const { story, cause, unsure } = bugCause(report, heading.text)
  // "◆ Sentry" already says it; "via Sentry" would say it again.
  const viaSentry = sourceRow.metadata_source === 'sentry_webhook' && sourceKind !== 'sentry'
  const statusHere = !stateInHeader
  return (
    // The panel's order (BugPanel): the title, how far it is with the one button, the facts, the story.
    // No crumb and no severity here: the console's own crumb names the page, and severity is one of the
    // labels under "Felt · Broke · Saw" (ADR 0147; North Star T9).
    <div className="flex min-w-0 flex-col gap-3" data-testid="bug-head">
      <div className="flex min-w-0 items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {statusHere ? (
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill status={reportRunStatus(report.status)} label={statusLabel(report.status)} />
              {report.deploy_live && <DeployLiveBadge deployLive={report.deploy_live} />}
            </div>
          ) : null}
          {/* The short summary, not the full text: a clipped summary fell back to the raw Sentry dump, 3 lines at
              1440 and 6 at 390 (round-3 sweep 2026-11-19). The full text is on hover and in Description. */}
          <h2
            className="max-w-4xl text-xl leading-7 font-semibold tracking-tight text-pretty text-fg wrap-break-word"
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
        </div>
        <PresenceBadges reportId={report.id} projectId={report.project_id} />
        {/* At the far end, never beside Fix: owners and admins only. Closing needs no fix destination (F27). */}
        <DeleteReportMenu reportId={report.id} close={onChanged ? { status: report.status, source: report.source ?? null, hasReporter: reportHasReporter(report), onClosed: onChanged } : undefined} />
      </div>

      {state}

      <BugFactsBeside
        facts={
          <>
            <Fact label="Filed by">
              <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <ReportSourceTag report={sourceRow} reporterKind={(report as { reporter_kind?: string | null }).reporter_kind ?? null} />
                {viaSentry ? <Badge title="Ingested from a Sentry webhook — errors and user feedback routed into Mushi Mushi">via Sentry</Badge> : null}
                {/* On a phone the time stands beside where it came from: alone on a line, its dot joined nothing. */}
                <span className="whitespace-nowrap text-fg-secondary sm:order-last phone:order-none"><span className="phone:sr-only">· </span><RelativeTime value={report.created_at} /></span>
                {/* A machine's report has no person to name and no list to open (it used to open /reports?reporter=null). */}
                {filedBy ? (
                  <span data-testid="bug-reporter" title={filedBy.hint}>No user</span>
                ) : (
                  <FactLink
                    to={reporterReportsHref(report)}
                    title={report.end_user_id ? 'All reports from this user (across sessions and devices)' : 'All reports from this reporter token (one browser/device)'}
                    testId="bug-reporter"
                  >
                    <span title={reporterTitle ?? undefined}>{reporter.text}</span>
                    {/* Real spaces: copied text and screen readers read "Signed-in user · view all" (report 1a629775). */}
                    {reporter.shortId ? <>{' '}<span className="text-2xs text-fg-muted">{reporter.shortId}</span></> : null}
                    {reporterReportsHref(report) ? <>{' '}<span className="text-fg-muted">· view all</span></> : null}
                  </FactLink>
                )}
                {(report.reporter_identity?.jwt_verified_at || report.reporter_jwt_verified) && (
                  <span className="text-2xs font-semibold text-ok" title="Identity verified via signed JWT"><Sign char="✓" className="mr-1" />verified</span>
                )}
              </span>
            </Fact>
            <Fact label="App">
              <FactLink to={`/projects?project=${encodeURIComponent(report.project_id)}`} title={report.project_name ? `${report.project_name} (${report.project_id})` : report.project_id}>
                {report.project_name ? report.project_name : <code>{report.project_id.slice(0, 8)}</code>}
              </FactLink>
            </Fact>
            <Fact label="Where">
              {report.area_tag || pageRoute ? (
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                  {report.area_tag ? <FactLink to={`/reports?area=${encodeURIComponent(report.area_tag)}`} title={`Bugs in ${report.area_tag}`}>{report.area_tag}</FactLink> : null}
                  {pageRoute ? <FactLink to={`/activity?route=${encodeURIComponent(pageRoute)}`} title={`Activity for page: ${pageRoute}`}>{pageRoute}</FactLink> : null}
                </span>
              ) : null}
            </Fact>
            <Fact label="Sent from">{isLocalDevUrl(report.environment?.url) ? <span title={LOCAL_DEV_TOOLTIP}>Local dev</span> : null}</Fact>
            <Fact label="See also">
              {report.session_id || report.screenshot_url ? (
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-3">
                  {/* The picture on this page refreshes its link; a raw link here would expire after an hour. */}
                  {report.screenshot_url ? <a href="#report-screenshot" className={FACT_LINK}>Screenshot</a> : null}
                  {/* A session id ("ms_mxcwc") is not a word a person reads (walk r8 #39): it is in the title. */}
                  {report.session_id ? (
                    <FactLink to={`/reports?session=${encodeURIComponent(report.session_id)}`} title={`All reports from session ${report.session_id}`}>
                      All reports from this visit
                    </FactLink>
                  ) : null}
                </span>
              ) : null}
            </Fact>
          </>
        }
      >
        {/* What happened and why. The first run tour stops at the first of these anchors; the diagnosis card
            keeps the fix and the steps. */}
        {story || cause ? (
          <div className="flex max-w-3xl flex-col gap-3 border-t border-rule-subtle pt-3 text-sm text-pretty wrap-break-word @xl:border-t-0 @xl:pt-0 @xl:text-base" data-testid="bug-cause" data-tour-id="report-diagnosis">
            {story ? (
              <section data-testid="bug-cause-story">
                <h3 className="text-sm font-semibold text-fg">What is going on</h3>
                <p className="mt-1 text-fg-secondary @xl:text-fg">{inlineMarkdown(story).map((part, i) => (typeof part === 'string' ? <VitalText key={`t${i}`} text={part} /> : part))}</p>
              </section>
            ) : null}
            {cause ? (
              <section data-testid="bug-cause-why">
                <h3 className="text-sm font-semibold text-fg">
                  Why it broke
                  {unsure ? <span className="font-normal text-fg-secondary"> · low confidence</span> : null}
                </h3>
                <p className="mt-1 text-fg-secondary @xl:text-fg">{inlineMarkdown(cause)}</p>
              </section>
            ) : null}
          </div>
        ) : null}
      </BugFactsBeside>
    </div>
  )
}

/** On a phone two of them stack: 28 px a line keeps each a target of its own (WCAG 2.5.8). */
const FACT_LINK = 'min-w-0 text-fg max-sm:inline-block max-sm:leading-7 underline decoration-edge underline-offset-2 wrap-anywhere hover:decoration-fg'

/** A fact that opens its list; plain words when there is none to open. */
function FactLink({ to, title, testId, children }: { to: string | null | undefined; title: string; testId?: string; children: ReactNode }) {
  return to ? <Link to={to} title={title} className={FACT_LINK} data-testid={testId}>{children}</Link> : <span data-testid={testId}>{children}</span>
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
