/**
 * FILE: apps/admin/src/components/home/ReleaseCard.tsx
 * PURPOSE: What is shipping and what is waiting, as pictures:
 *            - the release stations and the train on the tracks
 *              (components/release/ReleaseStations, shared with Fixes) and
 *              the newest version seen, by a deploy check or a bug report;
 *            - open bugs as one bar by severity: the rows the Bugs page's
 *              Open chip lists (server _shared/open-bugs.ts). "waiting for
 *              a fix" is Pipeline's Triaged stage, past diagnosis and with
 *              no fix running: a different measure, so a different name.
 */

import { Link } from 'react-router-dom'
import { RelativeTime, Section } from '../ui'
import { ReleaseStations, ReleaseTrainLine } from '../release/ReleaseStations'
import { SEVERITIES, SEVERITY_LABEL, type HomeRelease, type HomeSection, type SeverityKey } from '../../lib/projectHome'
import { severityTrafficBg } from '../../lib/severityTraffic'
import { HomeSectionBody } from './HomeSectionBody'
import { stuckViewHref } from '../../lib/stuckView'
import { StatusGlyph } from '../signal/StatusGlyph'

/** The traffic-light fill for a severity ("not rated yet" is the palette's unscored grey). */
function severityBar(s: SeverityKey): string {
  return severityTrafficBg(s === 'unrated' ? 'unscored' : s) ?? 'bg-fg-faint'
}

function severityHref(s: SeverityKey): string {
  return s === 'unrated' ? '/reports?status=open' : `/reports?status=open&severity=${s}`
}

/**
 * @internal Exported for tests.
 * Nothing has started toward a release: every station is 0 and no train
 * ran. Five "0" chips said one fact five times (fresh-eyes sweep 2026-11-18).
 */
export function releaseIsEmpty(r: Pick<HomeRelease, 'stations' | 'train'>): boolean {
  return !r.train && r.stations.every((s) => s.count === 0 && s.stuck === 0)
}

/**
 * The stations before a merge where work has started. "Waiting for a fix" is not in progress:
 * nobody asked for a fix yet (J8b, user-walk 2026-12-06: "8 in progress, 1 stuck" counted 7 bugs
 * that only waited). Its stuck items still show on its own station.
 */
const IN_PROGRESS: ReadonlySet<string> = new Set(['fix', 'ci', 'train'])

/**
 * @internal Exported for tests.
 * One status line from the stations' own counts. Health read "Passing" in green while the
 * stations carried "11 stuck" and "16 stuck" in small type (scorecard 2026-12-02): the stuck work
 * is said once, in words, where the release is. It leads with the total in progress, so the line
 * adds up with the stations above it: "55 stuck" beside stations of 12 + 43 + 1 + 4 read as a
 * wrong sum, and a footnote had to explain it (scorecard 2026-12-03). Null when nothing is stuck.
 * Where it is stuck is the stations' own "N stuck", right below: the line no longer lists them a
 * second time ("15 stuck: 3 waiting for a fix, 12 being written" above stations saying 3 and 12,
 * live walk 2026-12-05).
 */
export function releaseStuckLine(stations: HomeRelease['stations']): string | null {
  const stuck = stations.filter((s) => s.stuck > 0)
  const total = stuck.reduce((n, s) => n + s.stuck, 0)
  if (total === 0) return null
  // In progress: the started stations, plus the waiting bugs whose fix was tried and stuck (a fix
  // that could not start). A bug only waiting, never asked for, is not in progress (J8b).
  const inProgress =
    stations.filter((s) => IN_PROGRESS.has(s.id)).reduce((n, s) => n + s.count, 0) +
    stations.filter((s) => !IN_PROGRESS.has(s.id) && s.id === 'waiting').reduce((n, s) => n + s.stuck, 0)
  const lead = inProgress > total ? `${inProgress} in progress, ${total} stuck` : `${total} stuck`
  return `${lead}.`
}

export function ReleaseCard({ section, projectId }: { section: HomeSection<HomeRelease>; projectId: string }) {
  const pipelineHref = `/pipeline?project=${encodeURIComponent(projectId)}`
  return (
    // No header link: every station already opens the same list (ADR 0069, one button per place).
    <Section title="Release" id="home-release">
      <HomeSectionBody section={section} what="the release" notConnectedText="Connect your GitHub repo to see fixes move toward a release.">
        {(r) => (
          <div className="space-y-4">
            {releaseIsEmpty(r) ? null : (
              <>
                {releaseStuckLine(r.stations) && (
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-warn-foreground" data-testid="home-release-stuck">
                    <StatusGlyph tone="warn" />
                    <span>{releaseStuckLine(r.stations)}</span>
                    <Link to={stuckViewHref(projectId)} className="text-xs font-medium underline underline-offset-2">
                      See what is stuck
                    </Link>
                  </p>
                )}
                <ReleaseStations stations={r.stations} href={pipelineHref} stuckHref={stuckViewHref(projectId)} />
              </>
            )}
            <div className="grid gap-2 text-xs text-fg-secondary sm:grid-cols-2">
              <p>
                {releaseIsEmpty(r) ? (
                  <span className="inline-flex items-center gap-1.5 text-fg-muted" data-testid="home-release-empty">
                    <span aria-hidden className="ci-nodata h-3 w-6 shrink-0 rounded-sm border border-edge-subtle" />
                    No fix PRs yet
                  </span>
                ) : (
                  <ReleaseTrainLine train={r.train} href={pipelineHref} />
                )}
              </p>
              <p className="sm:text-right">
                {r.lastSeen?.seenIn === 'report' ? (
                  // A bug report carried a newer version than the last deploy check (live walk 2026-12-01:
                  // "1.105.0 seen live 2 months ago" while 1.117.0 reports came in that week).
                  <Link to="/releases" className="hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center" data-testid="home-release-last-seen">
                    {r.lastSeen.version} seen in a bug report <RelativeTime value={r.lastSeen.at} />
                  </Link>
                ) : r.lastDeploy ? (
                  <Link to="/releases" className="hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">
                    {r.lastDeploy.ok ? (r.lastDeploy.version ?? 'A deploy') : 'A deploy check failed'} seen live <RelativeTime value={r.lastDeploy.at} />
                  </Link>
                ) : (
                  <span className="text-fg-muted">No deploy seen yet.</span>
                )}
              </p>
            </div>
            <WaitingBar waiting={r.waiting} error={r.waitingError} />
          </div>
        )}
      </HomeSectionBody>
    </Section>
  )
}

function WaitingBar({ waiting, error }: { waiting: HomeRelease['waiting']; error: string | null }) {
  if (!waiting) {
    return <p className="text-xs text-danger-foreground">Could not count the open bugs{error ? `: ${error}` : ''}.</p>
  }
  const parts = SEVERITIES.filter((s) => waiting.counts[s] > 0)
  return (
    <div data-testid="home-release-waiting">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <Link to="/reports?status=open" className="text-xs font-medium text-fg hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">
          {waiting.total} open {waiting.total === 1 ? 'bug' : 'bugs'}
        </Link>
      </div>
      <div className="flex h-2.5 w-full overflow-hidden rounded-xs bg-surface-overlay" role="img" aria-label={parts.map((s) => `${SEVERITY_LABEL[s]} ${waiting.counts[s]}`).join(', ') || 'None waiting'}>
        {parts.map((s) => (
          <span key={s} className={severityBar(s)} style={{ width: `${(waiting.counts[s] / waiting.total) * 100}%` }} />
        ))}
      </div>
      {/* Only severities with bugs: "Critical 0" and "Not rated yet 0" were chips for nothing (round-2 sweep 2026-11-18). */}
      <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
        {parts.map((s) => (
          <li key={s}>
            <Link to={severityHref(s)} className="inline-flex items-center gap-1.5 text-2xs text-fg-secondary hover:text-fg max-sm:min-h-10">
              <span aria-hidden className={`h-2 w-2 rounded-full ${severityBar(s)}`} />
              {SEVERITY_LABEL[s]} <span className="tabular-nums font-medium text-fg">{waiting.counts[s]}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}

