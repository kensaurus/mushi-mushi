import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Badge, RelativeTime } from '../ui'
import { ReportSourceTag } from '../reports/ReportSourceTag'
import { REPORT_SOURCE_META, reportSourceKind } from '../../lib/reportSourceKind'
import { DEPLOY_LIVE_TONE, deployLiveLabel, deployLiveTitle } from './deployLive'
import { BugFactsRow, Fact, FACT_LINK, FactLink } from '../reports/BugFacts'
import { WhereLinks } from '../reports/WhereLinks'
import { DeleteReportMenu } from './DeleteReportMenu'
import { inlineMarkdown } from '../../lib/inlineMarkdown'
import { bugCause, stepTimes, withoutJoins } from './bugCause'
import { BugGround, type GroundBug } from '../ground/BugGround'
import { BugTale } from '../bug/BugTale'
import { Story } from '../bug/Story'
import { SureAndWhy } from '../bug/SureAndWhy'
import { bugTale } from '../../lib/bugTale'
import { sureOf } from '../../lib/bugSure'
import { auditPlace, causeOf } from '../../lib/bugLook'
import { signsOf } from '../../lib/assessment'
import { reportDiagnosisView, waitingCause } from '../../lib/reportDiagnosis'
import type { BugState } from '../../lib/bugState'
import { reportHasReporter } from './reporterPresence'
import { StatusPill } from '../signal/StatusMark'
import { reportRunStatus } from '../reports/reportRunStatus'
import { usePhone } from '../../lib/phone'
import { statusLabel } from '../../lib/tokens'
import { useReportPresence } from '../../lib/reportPresence'
import { reportHeading } from '../../lib/clipText'
import { reporterLabel } from '../../lib/reporterLabel'
import { reporterReportsHref } from '../../lib/reportsListFilters'
import { isLocalDevUrl, LOCAL_DEV_TOOLTIP } from '../../lib/reportOrigin'
import { routePathname } from '../reports/reportRowAttribution'
import type { ReportDeployLive, ReportDetail } from './types'
import type { BugDecision } from '../../lib/bugPane'
import { Sign } from '../signal/Sign'

export function ReportDetailHeader({
  report,
  reporterShort,
  showInternals = false,
  stateInHeader = false,
  state,
  shownState,
  onChanged,
  onDecided,
  picture,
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
  /** What to do now: the bug's one line and its one button (BugStateBar). */
  state?: ReactNode
  /** The state the picture shows; the page's own running dispatch is already in it. */
  shownState?: BugState | null
  /** Read the report again after it was closed from the ⋯ menu. */
  onChanged?: () => void
  /** Closed or deleted from the ⋯ menu. True: the phone went on to the next bug. */
  onDecided?: (decision: Pick<BugDecision, 'kind' | 'line'>) => boolean
  /** What the reporter saw, under why it broke: a phone shows one bug from top to bottom. */
  picture?: ReactNode
}) {
  const phone = usePhone()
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
  // The signed identity named no one: this name is the report's own word, so it gets no "verified".
  const nameUnsigned = Boolean(report.reporter_identity && !report.reporter_identity.display_name && reporter.text === report.reporter_display_name)
  const reporterTitle = reporter.title ?? (showInternals && reporterShort ? `Reporter token ${reporterShort}` : null)
  // Where it came from. An alarm, a setup task or a check has no person
  // behind it: the Reporter chip says what filed it (owner's walkthrough,
  // 2026-11-17: a CloudWatch alarm read "Reporter: A user").
  const sourceRow = { source: report.source ?? null, metadata_source: (report.custom_metadata as { source?: string } | null)?.source ?? null, environment: report.environment }
  const sourceKind = reportSourceKind(sourceRow)
  const filedBy = sourceKind === 'user' ? null : REPORT_SOURCE_META[sourceKind]
  const { story, cause, fix } = bugCause(report, heading.text)
  // "◆ Sentry" already says it; "via Sentry" would say it again.
  const viaSentry = sourceRow.metadata_source === 'sentry_webhook' && sourceKind !== 'sentry'
  const statusHere = !stateInHeader
  const appHref = `/projects?project=${encodeURIComponent(report.project_id)}`
  const tale = bugTale(report)
  return (
    // What it is and how far (the picture), what happened, how sure and why, what now, what fixes it, the facts.
    <div className="bug-page-head min-w-0" data-testid="bug-head">
      <BugGround
        id="bug"
        bug={{ ...report, custom_metadata: undefined, metadata_source: sourceRow.metadata_source, bug_state: shownState ?? null } as GroundBug}
        title={heading.text}
        when={stepTimes(report)}
        badges={
          <>
            {/* On a phone the bug stands alone, without the console's own line that names the app. */}
            {report.project_name ? (
              <Link to={appHref} title={report.project_id} className="hidden py-2 text-sm font-semibold text-fg phone:block" data-testid="bug-app">{report.project_name}</Link>
            ) : null}
            {statusHere ? (
              <>
                <StatusPill status={reportRunStatus(report.status)} label={statusLabel(report.status)} />
                {report.deploy_live && <DeployLiveBadge deployLive={report.deploy_live} />}
              </>
            ) : null}
          </>
        }
        // At the far end, never beside Fix: owners and admins only. Closing needs no fix destination (F27).
        corner={
          <>
            <PresenceBadges reportId={report.id} projectId={report.project_id} />
            <DeleteReportMenu reportId={report.id} close={onChanged ? { status: report.status, source: report.source ?? null, hasReporter: reportHasReporter(report), onClosed: (line) => onDecided?.({ kind: 'closed', line }) || onChanged(), onDeleted: () => onDecided?.({ kind: 'deleted' }) ?? false } : undefined} />
          </>
        }
        heading={
          // The short summary, not the full text: a clipped summary fell back to the raw Sentry dump, 3 lines at
          // 1440 and 6 at 390 (round-3 sweep 2026-11-19). The full text is on hover and in Description.
          <h2 className="ground-title" title={heading.full !== heading.text ? heading.full : undefined} data-testid="report-detail-title">
            {withoutJoins(heading.text)}
            {/* The tracker id that led the title, small and after it (N11, 2026-12-01). */}
            {heading.trackerId ? (
              <span className="ml-2 font-sans text-xs font-normal whitespace-nowrap text-fg-secondary" data-testid="title-tracker-id">
                {heading.trackerId}
              </span>
            ) : null}
          </h2>
        }
      />

      {tale ? <BugTale tale={tale} /> : story ? <Story story={story} as="h3" /> : null}
      <SureAndWhy as="h3" sure={sureOf(report, true)} signs={signsOf(report)} cause={causeOf(report)} place={auditPlace(report)} why={cause ?? waitingCause(report)} failed={reportDiagnosisView(report).kind === 'failed'} />

      {state}

      {fix ? (
        <section className="border-b border-rule-subtle px-(--pane-side) py-3" data-testid="bug-cause-fix">
          <h3 className="ground-word">What fixes it</h3>
          <p className="mt-1 max-w-3xl text-base whitespace-pre-line text-pretty wrap-break-word text-fg">{inlineMarkdown(fix)}</p>
        </section>
      ) : null}

      <div className="bug-page-rest">
      <BugFactsRow>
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
                {(report.reporter_identity?.jwt_verified_at || report.reporter_jwt_verified) && !nameUnsigned && (
                  <span className="text-2xs font-semibold text-ok" title="Identity verified via signed JWT"><Sign char="✓" className="mr-1" />verified</span>
                )}
              </span>
            </Fact>
            <Fact label="App" notOnPhone={Boolean(report.project_name)}>
              <FactLink to={appHref} title={report.project_name ? `${report.project_name} (${report.project_id})` : report.project_id}>
                {report.project_name ? report.project_name : <code>{report.project_id.slice(0, 8)}</code>}
              </FactLink>
            </Fact>
            <Fact label="Where">
              {report.area_tag || pageRoute ? <WhereLinks area={report.area_tag} page={pageRoute} /> : null}
            </Fact>
            <Fact label="Sent from">{isLocalDevUrl(report.environment?.url) ? <span title={LOCAL_DEV_TOOLTIP}>Local dev</span> : null}</Fact>
            <Fact label="See also">
              {report.session_id || (report.screenshot_url && !phone) ? (
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-3">
                  {/* The picture on this page refreshes its link; a raw link here would expire after an hour.
                      On a phone the picture stands just above. */}
                  {report.screenshot_url && !phone ? <a href="#report-screenshot" className={FACT_LINK}>Screenshot</a> : null}
                  {/* A session id ("ms_mxcwc") is not a word a person reads (walk r8 #39): it is in the title. */}
                  {report.session_id ? (
                    <FactLink to={`/reports?session=${encodeURIComponent(report.session_id)}`} title={`All reports from session ${report.session_id}`}>
                      All reports from this visit
                    </FactLink>
                  ) : null}
                </span>
              ) : null}
            </Fact>
      </BugFactsRow>
      {picture}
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
