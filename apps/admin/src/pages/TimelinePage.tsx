/**
 * FILE: apps/admin/src/pages/TimelinePage.tsx
 * PURPOSE: The app's iteration Timeline (Plan 025 P1, ADR 0072): how the app
 *          got better, release by release. A rail of releases (or UX runs,
 *          when the app has no releases), what each closed, improved and
 *          cost; each screen's pinned screenshot per release as a filmstrip
 *          with a before/after comparison; and what changed for users in the
 *          last 30 days. No model call on this page.
 *
 * Data: GET  /v1/admin/projects/:pid/timeline
 *       POST /v1/admin/projects/:pid/timeline/baselines   (Pin current screens)
 *       PATCH /v1/admin/projects/:pid/timeline/settings   (how many releases to keep, auto-pin on publish)
 *
 * Roles: a viewer sees Pin, Keep forever and the settings disabled with the
 * reason; run links open /ux-runs only for an operator (ADR 0072).
 */

import { NoAppState } from '../components/NoAppState'
import { useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { Btn, EmptyState, Input, KpiRow, KpiTile, PanelGroup, ScoreBadge, Section, Skeleton, Toggle } from '../components/ui'
import { PageLoadError } from '../components/PageLoadError'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { TimelineRail } from '../components/timeline/TimelineRail'
import { ScreenHistory } from '../components/timeline/ScreenHistory'
import { RunLinks } from '../components/timeline/TimelineControls'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { useSetupStatus } from '../lib/useSetupStatus'
import { requestOpenProjectSwitcher, useProjectScopeMode } from '../lib/projectScope'
import { useEntitlements } from '../lib/useEntitlements'
import { apiFetchMutate } from '../lib/supabase'
import { usePageData } from '../lib/usePageData'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { FIXED_NAMES } from '../lib/numberNames'
import { consoleDate, pluralizeWithCount } from '../lib/format'
import { betterLine, formatCost, judgeLine, newestReleaseId, reuseShare, SCREEN_CHECKS_COST, scoreDelta, screensImprovedTile, suggestVersion, typicalScore, type TimelineData, type TimelinePoint } from '../lib/timeline'

const KEEP_OPTIONS = [12, 24, 48, 96] as const

export function TimelinePage() {
  const projectId = useActiveProjectId()
  if (!projectId) {
    return (
      <div className="flex flex-1 flex-col">
        <PageHeaderBar title="Timeline" />
        <NoAppState purpose="see how its screens changed release by release" />
      </div>
    )
  }
  return <ProjectTimeline key={projectId} projectId={projectId} />
}

/**
 * A timeline is one app's releases and screens, so "All apps" cannot combine
 * it. Under All apps the header names the app and an empty timeline offers
 * the switcher: it used to show the last app you opened, empty, with nothing
 * saying which (2026-11-27).
 */
function ProjectTimeline({ projectId }: { projectId: string }) {
  const setup = useSetupStatus(projectId)
  const appName = setup.activeProject?.project_name ?? null
  const allApps = useProjectScopeMode() === 'all'
  const path = `/v1/admin/projects/${projectId}/timeline`
  const q = usePageData<TimelineData>(path)
  const d = q.data
  const points = useMemo(() => d?.points ?? [], [d])
  const [picked, setPicked] = useState<number | null>(null)
  const selected = picked ?? Math.max(0, points.length - 1)
  const point = points[selected] ?? null
  const [screen, setScreen] = useState<string | null>(null)
  const surfaces = d?.surfaces ?? []
  const shownScreen = screen ?? surfaces[0]?.key ?? null
  const { isOperator, canEditProject: canEdit } = useEntitlements()
  const screensRef = useRef<HTMLElement>(null)
  const newest = newestReleaseId(points)
  const showScreens = () => screensRef.current?.scrollIntoView({ block: 'start', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })

  return (
    <div className={PAGE_CONTENT_STACK}>
      <PageHeaderBar
        title="Timeline"
        projectScope={appName}
        helpTitle="What is the Timeline?"
        helpWhatIsIt="How your app got better, release by release: the bugs each release carried a fix for, the screens your coding agent improved, the scorecard's average, what the AI checks cost, and a screenshot of every screen for each release so you can drag between the before and the after."
        helpHowToUse="Run mushi-ux scorecard --sync (or a UX run) on your computer, then press Pin current screens to keep this release's screenshots. Pick a release on the line to see what it closed; pick a screen to compare its releases. Pinned shots are kept for the last releases you choose below; mark one Keep forever to keep it beyond that."
        helpFlowPath="/timeline"
      >
        {newest ? <Btn kind="open" size="sm" variant="primary" to={`/releases?release=${newest}`}>Open the newest release</Btn> : null}
      </PageHeaderBar>

      <ReadOnlyLine />

      {q.error && <PageLoadError error={q.error} resource="the timeline" endpoint={path} onRetry={q.reload} />}
      {q.loading && !d && <TimelineSkeleton />}

      {d && points.length === 0 && surfaces.length === 0 && (
        <EmptyState
          title={appName ? `Nothing on ${appName}'s timeline yet` : 'Nothing on the timeline yet'}
          description={`${allApps ? 'The timeline shows one app at a time. ' : ''}Score your app's pages on your computer with mushi-ux scorecard --url <your app> --profile-dir <signed-in browser profile> --sync, or run a UX run. Each run lands here; pin its screenshots to a release to start the before and after.`}
          action={
            allApps ? (
              <Btn kind="open" size="sm" variant="ghost" onClick={requestOpenProjectSwitcher} data-testid="timeline-switch-app">
                Show another app's timeline
              </Btn>
            ) : undefined
          }
        />
      )}

      {d && (points.length > 0 || surfaces.length > 0) && (
        <>
          <PanelGroup>
            <PagePosture
              slots={[
                {
                  priority: POSTURE_PRIORITY.status,
                  children: (
                    <div data-first-section="">
                      <Section title={betterLine(points)} icon={null}>
                        <div className="flex flex-col gap-3">
                          <TimelineRail points={points} selected={selected} onSelect={setPicked} />
                          {d.rail === 'runs' && <p className="text-sm text-fg-secondary">No releases yet, so each check is a stop. Publish a release to group them.</p>}
                          {point && <PointDetail key={point.id} projectId={projectId} point={point} points={points} onPinned={q.reload} canEdit={canEdit} isOperator={isOperator} onShowScreens={showScreens} />}
                        </div>
                      </Section>
                    </div>
                  ),
                },
              ]}
            />
            <MonthChanges data={d} />
            <MonthNumbers data={d} />
          </PanelGroup>

          <section ref={screensRef} aria-labelledby="tl-screens" className="layout-section flex scroll-mt-4 flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="tl-screens" className="text-sm font-semibold text-fg">
                Screens
              </h2>
              <div className="flex flex-wrap items-center gap-3">
                <AutoPinSetting projectId={projectId} value={d.settings.auto_pin === true} canEdit={canEdit} onSaved={q.reload} />
                <KeepSetting projectId={projectId} value={d.settings.keep_releases} canEdit={canEdit} onSaved={q.reload} />
              </div>
            </div>
            {surfaces.length === 0 ? (
              <EmptyState title="No screenshots pinned yet" description={canEdit ? 'Pin current screens on a release above. Every screen your last runs captured gets one shot for that release.' : 'Pinned screens of a release show up here.'} />
            ) : (
              <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
                <ul aria-label="Screens" className="grid shrink-0 grid-cols-2 gap-2 sm:grid-cols-3 lg:w-72 lg:grid-cols-1">
                  {surfaces.map((s) => {
                    const delta = scoreDelta(s.first_score, s.latest_score)
                    const on = s.key === shownScreen
                    return (
                      <li key={s.key} className="min-w-0">
                        <button type="button" aria-pressed={on} onClick={() => setScreen(s.key)} className="flex w-full flex-col gap-1 rounded-md p-2 text-left hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand aria-pressed:row-chosen">
                          {s.thumb_url ? (
                            <img src={s.thumb_url} alt="" loading="lazy" className="aspect-video w-full rounded-sm border border-edge-subtle object-cover object-top" />
                          ) : (
                            <span className="grid aspect-video w-full place-items-center rounded-sm border border-edge-subtle text-xs text-fg-secondary">No picture</span>
                          )}
                          <span className="flex items-center justify-between gap-1">
                            <span className="truncate text-sm font-medium text-fg">{s.label}</span>
                            {s.latest_score != null && <ScoreBadge score={s.latest_score} />}
                          </span>
                          <span className="text-xs text-fg-secondary">
                            {pluralizeWithCount(new Set(s.frames.map((f) => f.version)).size, 'release')}
                            {delta && <>, <span className={delta.startsWith('+') ? 'text-fg' : 'text-warn-foreground'}>{delta} since the first</span></>}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
                <div className="min-w-0 flex-1">{shownScreen && <ScreenHistory key={shownScreen} projectId={projectId} surfaceKey={shownScreen} canEdit={canEdit} isOperator={isOperator} />}</div>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}

function TimelineSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading the timeline">
      <Skeleton className="h-5 w-96 max-w-full rounded-sm" />
      <Skeleton className="h-52 w-full rounded-md" />
      <div className="flex flex-col gap-2">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-6 w-full rounded-sm" />
        ))}
      </div>
      <Skeleton className="aspect-video w-full rounded-md" />
    </div>
  )
}

/** The last 30 days in numbers, under the picture: the typical score itself is the picture's line. */
function MonthNumbers({ data }: { data: TimelineData }) {
  const m = data.month
  const share = reuseShare(m.judged, m.cached)
  const improved = screensImprovedTile(m)
  return (
    <KpiRow label="The last 30 days" three>
      {/* Each number names its window and unit (live walk 2026-12-01: "1 run this month" beside a list of 13, "Bugs fixed 214" beside Fixes' 7). */}
      <KpiTile
        label={FIXED_NAMES.withFix30d}
        value={m.reports_closed}
        unit={`in ${pluralizeWithCount(m.releases, 'release')}`}
        unread="Not checked: the fixes could not be read. Refresh to try again."
        help="Bugs whose fix reached your main branch, or that someone marked fixed, in the last 30 days. Judge counts the same bugs. Fixes › Queue lists only the Mushi Mushi fixes among them. Not confirmed yet."
      />
      <KpiTile
        label="Screens improved, 30 days"
        value={improved.value}
        unit={improved.detail}
        help="Screens whose score rose 2 or more points after a new version, the list Screens that moved. Worse counts the ones that fell."
      />
      <KpiTile
        label={SCREEN_CHECKS_COST.label}
        value={formatCost(m.cost_usd)}
        unit={share != null ? `${share}% of scores reused at no cost` : 'no AI checks this month'}
        help={`${SCREEN_CHECKS_COST.hint} A page that has not changed reuses its earlier score instead of a new call.`}
      />
    </KpiRow>
  )
}

/** What changed for users this month: the bugs with a fix and the screens whose score moved most. */
function MonthChanges({ data }: { data: TimelineData }) {
  const m = data.month
  // The server lists only moves of 2 points or more across a version change (a same-version
  // move is the review's margin, live walk 2026-12-01).
  const movers = m.movers
  if (!m.top_reports.length && !movers.length) return null
  const more = m.reports_closed != null ? m.reports_closed - m.top_reports.length : 0
  return (
    // One column of 0 to 1fr on a phone too: without it a long title widened the page by 949 px (walk of 2026-12-27).
    <div className="grid grid-cols-1 gap-x-8 md:grid-cols-2">
      {m.top_reports.length > 0 && (
        <Section title="Bugs with a fix this month">
          <ReportLinks reports={m.top_reports} more={more} />
        </Section>
      )}
      {movers.length > 0 && (
        <Section title="Screens that moved after a new version">
          <ul>
            {movers.map((mv) => (
              <li key={mv.key} className="flex min-h-8 items-center justify-between gap-3 border-b border-rule-subtle text-sm last:border-b-0">
                <span className="min-w-0 truncate text-fg" title={mv.label}>
                  {mv.label}
                  {mv.from_version && mv.to_version ? <span className="text-fg-secondary">, {mv.from_version} → {mv.to_version}</span> : null}
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  <ScoreBadge score={mv.from} showMax={false} />
                  <span aria-hidden="true" className="text-fg-secondary">→</span>
                  <span className="sr-only">to</span>
                  <ScoreBadge score={mv.to} showMax={false} />
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  )
}

function ReportLinks({ reports, more }: { reports: TimelinePoint['reports']; more: number }) {
  return (
    <ul>
      {reports.map((r) => (
        <li key={r.id} className="flex min-h-8 items-center border-b border-rule-subtle text-sm last:border-b-0 phone:min-h-10">
          <Link className="min-w-0 truncate text-fg hover:underline" title={r.title} to={`/reports/${r.id}`}>
            {r.title}
          </Link>
        </li>
      ))}
      {more > 0 && <li className="flex min-h-8 items-center text-sm text-fg-secondary">and {more} more</li>}
    </ul>
  )
}

/** The picked stop: what it closed, which runs it holds, what they cost, and Pin current screens. */
function PointDetail({
  projectId,
  point,
  points,
  onPinned,
  canEdit,
  isOperator,
  onShowScreens,
}: {
  projectId: string
  point: TimelinePoint
  points: TimelinePoint[]
  onPinned: () => void
  canEdit: boolean
  isOperator: boolean
  onShowScreens: () => void
}) {
  const [version, setVersion] = useState(() => suggestVersion(points, new Date()))
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const isRelease = point.kind === 'release'
  const judged = judgeLine(point.judged, point.cached)
  const releaseId = isRelease ? point.id.replace(/^release:/, '') : null

  const pin = async () => {
    setBusy(true)
    setNote(null)
    const res = await apiFetchMutate<{ pinned: number; failed: number; screens: number; version: string }>(`/v1/admin/projects/${projectId}/timeline/baselines`, {
      method: 'POST',
      body: JSON.stringify(releaseId ? { release_id: releaseId } : { version: version.trim() }),
    })
    setBusy(false)
    if (res.ok && res.data) {
      setNote({ ok: true, text: `Pinned ${res.data.pinned} shot${res.data.pinned === 1 ? '' : 's'} of ${res.data.screens} screen${res.data.screens === 1 ? '' : 's'} to ${res.data.version}${res.data.failed ? `; ${res.data.failed} could not be copied` : ''}.` })
      onPinned()
    } else {
      setNote({ ok: false, text: res.error?.message ?? 'Not pinned.' })
    }
  }

  const unread = point.reports_closed == null
  const facts = [
    consoleDate(point.at),
    point.kind === 'release' && point.status !== 'published' ? 'draft' : null,
    point.score != null ? `${typicalScore(point.score)}/10` : null,
    point.cost_usd != null ? `${formatCost(point.cost_usd)} AI cost${judged ? ` (${judged})` : ''}` : null,
    point.improved_screens ? `${pluralizeWithCount(point.improved_screens, 'screen')} improved by the UX loop` : null,
    point.baselines > 0 ? `${pluralizeWithCount(point.baselines, 'screen')} pinned` : null,
  ].filter(Boolean)

  return (
    <div className="flex flex-col gap-2 border-t border-rule-subtle pt-3 motion-safe:animate-mushi-fade-in" data-testid="timeline-stop">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <p className="min-w-0 text-sm text-fg-secondary">
          <span className="text-base font-semibold text-fg">
            {point.label}
            {point.title && point.title !== point.label && ` · ${point.title}`}
          </span>{' '}
          {facts.join(' · ')}
        </p>
        {releaseId && releaseId !== newestReleaseId(points) ? <Btn kind="open" size="sm" variant="ghost" to={`/releases?release=${releaseId}`}>Open {point.label}</Btn> : null}
      </div>

      <div className="grid grid-cols-1 gap-x-8 gap-y-3 md:grid-cols-3">
        <div className="min-w-0 md:col-span-2">
          <h3 className="text-sm font-medium text-fg-secondary">{isRelease ? 'Bugs with a fix in this release' : 'Bugs with a fix since the last check'}</h3>
          {point.reports.length ? (
            <ReportLinks reports={point.reports} more={unread ? 0 : point.reports_closed! - point.reports.length} />
          ) : (
            <p className="text-sm text-fg">{unread ? 'Not checked: the fixes could not be read. Refresh to try again.' : 'None recorded'}</p>
          )}
        </div>
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-fg-secondary">Checks</h3>
          <RunLinks runs={point.runs} isOperator={isOperator} onShowScreens={onShowScreens} />
        </div>
      </div>

      {canEdit && (
        <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
          {!isRelease && (
            <div className="w-44">
              <Input label="Version" value={version} onChange={(e) => setVersion(e.target.value)} placeholder="1.4.0" maxLength={80} />
            </div>
          )}
          <Btn kind="save" variant="ghost" size="sm" loading={busy} onClick={() => void pin()} disabled={!isRelease && !version.trim()}>
            {isRelease ? `Pin current screens to ${point.label}` : 'Pin current screens'}
          </Btn>
          <span className="self-center text-sm text-fg-secondary">Copies each screen's newest screenshot from your last runs. No AI call.</span>
        </div>
      )}
      {note && (
        <p role="status" className={`text-sm ${note.ok ? 'text-fg-secondary' : 'text-danger'}`}>
          {note.text}
        </p>
      )}
    </div>
  )
}

/** How many releases of each screen to keep (pinned shots are kept beyond it). */
function KeepSetting({ projectId, value, canEdit, onSaved }: { projectId: string; value: number; canEdit: boolean; onSaved: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!canEdit) return <span className="text-xs text-fg-secondary">Keeps the last {value} releases per screen</span>
  const options = (KEEP_OPTIONS as readonly number[]).includes(value) ? KEEP_OPTIONS : [value, ...KEEP_OPTIONS]
  return (
    <label className="flex items-center gap-1.5 text-xs text-fg-secondary">
      <span>Keep shots of the last</span>
      <select
        className="rounded-sm border border-edge-subtle bg-surface px-1.5 py-0.5 text-xs text-fg"
        value={value}
        disabled={busy}
        onChange={async (e) => {
          setBusy(true)
          setError(null)
          const res = await apiFetchMutate<{ keep_releases: number }>(`/v1/admin/projects/${projectId}/timeline/settings`, {
            method: 'PATCH',
            body: JSON.stringify({ keep_releases: Number(e.target.value) }),
          })
          setBusy(false)
          if (res.ok) onSaved()
          else setError(res.error?.message ?? 'Not saved.')
        }}
      >
        {options.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
      <span>releases per screen</span>
      {error && <span className="text-danger">{error}</span>}
    </label>
  )
}

/** Opt-in, off by default (ADR 0072): pin every screen's current shot when a release is published. */
function AutoPinSetting({ projectId, value, canEdit, onSaved }: { projectId: string; value: boolean; canEdit: boolean; onSaved: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!canEdit) return <span className="text-xs text-fg-secondary">Pin on publish: {value ? 'on' : 'off'}</span>
  return (
    <span className="flex items-center gap-1.5" title={"When you publish a release, pin each screen's newest screenshot to it. Same limits as Pin current screens; no AI call."}>
      <Toggle
        label="Pin on publish"
        checked={value}
        disabled={busy}
        onChange={async (next: boolean) => {
          setBusy(true)
          setError(null)
          const res = await apiFetchMutate<{ auto_pin: boolean }>(`/v1/admin/projects/${projectId}/timeline/settings`, {
            method: 'PATCH',
            body: JSON.stringify({ auto_pin: next }),
          })
          setBusy(false)
          if (res.ok) onSaved()
          else setError(res.error?.message ?? 'Not saved.')
        }}
      />
      {error && <span className="text-xs text-danger">{error}</span>}
    </span>
  )
}
