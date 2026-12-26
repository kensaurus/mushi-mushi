/**
 * FILE: apps/admin/src/components/home/ReleaseCard.tsx
 * PURPOSE: What is shipping and what is waiting, as pictures:
 *            - the release stations and the train on the tracks
 *              (components/release/ReleaseStations, shared with Fixes) and
 *              what is live (the newest deploy that worked), then the version
 *              a bug report carried, labelled apart (LiveLine);
 *            - open bugs as one bar by severity: the rows the Bugs page's
 *              Open chip lists (server _shared/open-bugs.ts). "waiting for
 *              a fix" is Pipeline's Triaged stage, past diagnosis and with
 *              no fix running: a different measure, so a different name.
 */

import { Link } from 'react-router-dom'
import { RelativeTime, Section } from '../ui'
import { ReleaseStations, ReleaseTrainLine } from '../release/ReleaseStations'
import { SEVERITIES, SEVERITY_LABEL, appVersionLabel, liveDeployLabel, type HomeRelease, type HomeSection, type LiveDeploy, type SeenInApp, type SeverityKey } from '../../lib/projectHome'
import { severityTrafficBg } from '../../lib/severityTraffic'
import { DOT_SHAPE } from '../../lib/chipTone'
import { HomeSectionBody } from './HomeSectionBody'
import { stuckViewHref } from '../../lib/stuckView'
import { releaseProgress } from '../../lib/releaseStations'
import { StatusGlyph } from '../signal/StatusGlyph'
import { deployAge } from '../../lib/deployAge'
import { DeployAgeText } from '../release/DeployAgeText'

/** The traffic-light fill for a severity ("not rated yet" is the palette's unscored grey). */
function severityBar(s: SeverityKey): string {
  return severityTrafficBg(s === 'unrated' ? 'unscored' : s) ?? 'bg-fg-faint'
}

/** The key's marks tell the severity by shape too, as every other severity mark does (lib/chipTone.ts). */
const SEVERITY_SHAPE: Partial<Record<SeverityKey, string>> = { critical: DOT_SHAPE.danger, high: DOT_SHAPE.warn }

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
 * @internal Exported for tests.
 * One status line from the stations' own counts. Health read "Passing" in green while the
 * stations carried "11 stuck" and "16 stuck" in small type (scorecard 2026-12-02): the stuck work
 * is said once, in words, where the release is. It leads with the total in progress, so the line
 * adds up with the stations below it (scorecard 2026-12-03). Null when nothing is stuck. Where it
 * is stuck is the stations' own "N stuck" (live walk 2026-12-05).
 *
 * "In progress" and the stations' numbers come from one function (lib/releaseStations.ts
 * releaseProgress, ADR 0131 N4): the line read "43 in progress, 28 stuck" above stations summing
 * to 51, because it counted 18 failed fix runs and left out 3 merged fixes (yen-yen, 2026-12-08).
 */
export function releaseStuckLine(stations: HomeRelease['stations']): string | null {
  const { inProgress, stuck } = releaseProgress(stations)
  if (stuck === 0) return null
  return inProgress > stuck ? `${inProgress} in progress, ${stuck} stuck.` : `${stuck} stuck.`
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
                    <Link to={stuckViewHref(projectId)} className="inline-flex min-h-6 items-center text-sm font-medium underline underline-offset-2">
                      See what is stuck
                    </Link>
                  </p>
                )}
                <ReleaseStations stations={r.stations} href={pipelineHref} stuckHref={stuckViewHref(projectId)} />
              </>
            )}
            <div className="grid gap-2 text-sm text-fg-secondary sm:grid-cols-2">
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
                {r.live !== undefined ? (
                  <LiveLine live={r.live} seenInApp={r.seenInApp ?? null} />
                ) : r.lastSeen?.seenIn === 'report' ? (
                  // A bug report carried a newer version than the last deploy check (live walk 2026-12-01:
                  // "1.105.0 seen live 2 months ago" while 1.117.0 reports came in that week).
                  <Link to="/releases" className="hover:underline tap max-sm:inline-block max-sm:py-2.5" data-testid="home-release-last-seen">
                    {appVersionLabel(r.lastSeen.version)} seen in a bug report <RelativeTime value={r.lastSeen.at} />
                  </Link>
                ) : r.lastDeploy ? (
                  <Link to="/releases" className="hover:underline tap max-sm:inline-block max-sm:py-2.5">
                    {r.lastDeploy.ok ? (r.lastDeploy.version ? appVersionLabel(r.lastDeploy.version) : 'A deploy') : 'A deploy check failed'} seen live <DeployAgeText at={r.lastDeploy.at} />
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

/**
 * What is live, from the deploy (server liveDeployFrom), then what the app reported, labelled apart.
 * Home said "Version 0.1.787 seen in a bug report 5 days ago" while commit 13856c5 had been live since
 * that morning (lead's walk, 2026-12-10): a report's version is old news, never "the version".
 */
/** @internal Also under the bugs' way on Home (WhereBugsStand). */
export function LiveLine({ live, seenInApp }: { live: LiveDeploy | null; seenInApp: SeenInApp | null }) {
  return (
    <span className="inline-flex flex-col gap-0.5 sm:items-end" data-testid="home-release-live">
      {live ? (
        <Link to="/releases" className="hover:underline tap max-sm:inline-block max-sm:py-2.5">
          <span className="font-medium text-fg">{liveDeployLabel(live)}</span> is live{deployAge(live.at, Date.now()) ? <>, deployed <DeployAgeText at={live.at} /></> : null}
        </Link>
      ) : (
        <span className="text-fg-muted">No deploy seen yet.</span>
      )}
      {seenInApp && seenInApp.version !== live?.version ? (
        <span className="text-2xs text-fg-muted" data-meta data-testid="home-release-seen-in-app">
          {appVersionLabel(seenInApp.version)} seen in a bug report <RelativeTime value={seenInApp.at} />
        </span>
      ) : null}
    </span>
  )
}

function WaitingBar({ waiting, error }: { waiting: HomeRelease['waiting']; error: string | null }) {
  if (!waiting) {
    return <p className="text-sm text-danger-foreground">Could not count the open bugs{error ? `: ${error}` : ''}.</p>
  }
  const parts = SEVERITIES.filter((s) => waiting.counts[s] > 0)
  return (
    <div data-testid="home-release-waiting">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <Link to="/reports?status=open" className="text-xs font-medium text-fg hover:underline tap max-sm:inline-block max-sm:py-2.5">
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
              <span aria-hidden className={`size-2 rounded-full ${severityBar(s)} ${SEVERITY_SHAPE[s] ?? ''}`} />
              {SEVERITY_LABEL[s]} <span className="tabular-nums font-medium text-fg">{waiting.counts[s]}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}

