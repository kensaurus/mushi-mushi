/**
 * FILE: apps/admin/src/components/projects/ProjectNextStepsPanel.tsx
 * PURPOSE: "What does each app need from me?" as one table (fresh-eyes review 2026-11-18;
 *          it was one card per project, each repeating the same two sentences): app, SDK
 *          version, stuck count as a bar, next step. Worst first (most stuck, `rankProjectNeeds`).
 *          Round 2 (2026-11-18): the SDK upgrade card below it repeated every version pair, so
 *          its Open PR now sits in this table's SDK cell (`SdkUpgradeCell`) and its bulk buttons
 *          in the header (`BulkUpgradeToolbar`); the stuck bar is the inbox link ("Open inbox →"
 *          was on 8 of 9 rows); the next-step column only shows when some app has a step left.
 *          Unknown is hatched, never 0. Renders on the overview tab from data the page has.
 */

import { Link } from 'react-router-dom'
import { appLink, openApp } from '../../lib/openApp'
import { canChangeProject, type Project } from './project-models'
import { rankProjectNeeds, type ProjectVerdictTone } from './projectNextSteps'
import { stuckViewHref } from '../../lib/stuckView'
import { BulkUpgradeToolbar, SdkUpgradeCell, useBulkSdkUpgrade, type BulkUpgradeProject } from './BulkSdkUpgradePanel'
import { ProjectFavicon } from '../ProjectFavicon'
import { Card } from '../ui'
import { BarCell } from '../signal/BarCell'
import { Chip } from '../signal/Chip'
import { StatusGlyph, type SignalTone } from '../signal/StatusGlyph'
import { resolveSdkDisplay } from '../../lib/sdkVersionCompare'
import { faviconSourceFromRow } from '../../lib/resolveProjectDomain'
import { panelIcon } from '../ui/titleIcons'

type SdkDisplayKind = ReturnType<typeof resolveSdkDisplay>['kind']

const VERDICT: Record<ProjectVerdictTone, { tone: SignalTone; label: string }> = {
  ok: { tone: 'ok', label: 'OK' },
  // "Look at it", not "Needs you": that name is the Fixes queue's bug count, and this
  // table's number is stuck reports (live walk 2026-12-01: "217 stuck" under "What needs you").
  attention: { tone: 'warn', label: 'Look at it' },
  inactive: { tone: 'off', label: 'Not connected' },
  sample: { tone: 'off', label: 'Sample data' },
}

const SDK_TONE: Record<SdkDisplayKind, SignalTone | null> = {
  'up-to-date': 'ok',
  'upgrade-available': 'warn',
  deprecated: 'danger',
  'catalog-ahead': 'info',
  unknown: null,
}

// mushi-mushi-allowlist: app track shrinks; the bar column keeps a fixed width
const ROW_WITH_STEPS = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-1.5 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1.4fr)_9rem_minmax(0,1fr)]'
// mushi-mushi-allowlist: app track shrinks; the bar column keeps a fixed width
const ROW_NO_STEPS = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-1.5 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1.6fr)_9rem]'

function NoData({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1 text-2xs text-fg-muted">
      <span className="ci-nodata inline-block h-2.5 w-6 rounded-xs border border-edge-subtle" aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </span>
  )
}

/** The SDK cell of an app with no connected repo: no PR can be opened, so it links to the Update center. */
function SdkCell({ project, updateTo }: { project: Project; updateTo: string | null }) {
  const sdk = resolveSdkDisplay({
    observedVersion: project.sdk_version ?? null,
    latestVersion: project.sdk_latest_version ?? null,
    backendStatus: project.sdk_status,
    deprecated: project.sdk_status === 'deprecated',
  })
  const tone = SDK_TONE[sdk.kind]
  if (!tone) return <NoData label="SDK version not checked" />
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
      <span className="inline-flex items-center gap-1.5 text-sm whitespace-nowrap text-fg tabular-nums" data-testid={`project-needs-sdk-${project.id}`}>
        <StatusGlyph tone={tone} />
        {sdk.upgradeTarget ? `${project.sdk_version} → ${sdk.upgradeTarget}` : project.sdk_version}
      </span>
      {updateTo && (
        <Link to={updateTo} className="text-2xs font-medium whitespace-nowrap text-accent-foreground hover:text-accent underline underline-offset-2" title="No repo is connected: connect one in the Update center to open a bump PR">
          Update
        </Link>
      )}
    </span>
  )
}

function toBulk(p: Project): BulkUpgradeProject {
  return {
    id: p.id,
    name: p.name,
    slug: p.slug,
    sdk_package: p.sdk_package,
    sdk_version: p.sdk_version,
    sdk_latest_version: p.sdk_latest_version,
    sdk_status: p.sdk_status,
    sdk_observation_source: (p as { sdk_observation_source?: string | null }).sdk_observation_source ?? null,
    hasRepo: Boolean(p.primary_repo?.repo_url),
  }
}

/** `stuckBy`: each app's share of Fix progress's Stuck (lib/pipelineSignals.ts stuckByProject); null while not read. */
export function ProjectNextStepsPanel({ projects, stuckBy = null }: { projects: Project[]; stuckBy?: ReadonlyMap<string, number> | null }) {
  const rows = rankProjectNeeds(projects, stuckBy)
  const bulkRows = new Map(rows.filter((r) => r.status.tone !== 'sample' && r.project.primary_repo?.repo_url && canChangeProject(r.project)).map((r) => [r.project.id, toBulk(r.project)] as const))
  const bulk = useBulkSdkUpgrade([...bulkRows.values()])
  if (projects.length === 0) return null
  const maxStuck = Math.max(1, ...rows.map((r) => r.stuck ?? 0))
  const stepsOf = (r: (typeof rows)[number]) => r.status.steps.filter((s) => s.id !== 'upgrade-sdk' && s.id !== 'work-backlog')
  // Hide the column when no app has a step left (2026-11-18 round 2: a column of dashes).
  const showSteps = rows.some((r) => stepsOf(r).length > 0)
  const ROW = showSteps ? ROW_WITH_STEPS : ROW_NO_STEPS
  const noRepo = rows.filter((r) => r.status.tone !== 'sample' && !r.project.primary_repo?.repo_url).length

  return (
    <Card data-testid="project-needs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-edge-subtle pb-2">
        <h3 className="section-title inline-flex items-center gap-1.5">
          {panelIcon('Each app: SDK and stuck reports')}
          Each app: SDK and stuck reports
        </h3>
        <BulkUpgradeToolbar bulk={bulk} />
      </div>
      <div role="table" aria-label="Each app: SDK and stuck reports" className="text-sm">
        <div role="row" className={`${ROW} hidden border-b border-edge-subtle text-xs font-semibold text-fg-secondary sm:grid`}>
          <span role="columnheader">App</span>
          <span role="columnheader">SDK</span>
          <span role="columnheader">Stuck reports</span>
          {showSteps && <span role="columnheader">Next step</span>}
        </div>
        <div role="rowgroup" className="divide-y divide-edge-subtle">
          {rows.map((row) => {
            const { project, status, stuck } = row
            const verdict = VERDICT[status.tone]
            const upgrade = status.steps.find((s) => s.id === 'upgrade-sdk') ?? null
            const others = stepsOf(row)
            const bulkProject = bulkRows.get(project.id)
            return (
              <div role="row" key={project.id} className={ROW} data-testid={`project-needs-row-${project.id}`}>
                <span role="cell" className="flex min-w-0 items-center gap-1.5">
                  {/* Said, not drawn: the SDK and the stuck count beside it carry the marks, and this one repeated theirs. */}
                  <span className="sr-only">{verdict.label}</span>
                  <ProjectFavicon {...faviconSourceFromRow(project)} size={14} />
                  {/* The name opens that app's Home, as the Apps cards do: it was plain
                      text, so the row named an app you could not reach (2026-11-22). */}
                  <Link
                    to={appLink('/dashboard', project.id)}
                    onClick={() => openApp(project.id)}
                    className="min-w-0 rounded-sm font-semibold wrap-break-word text-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
                    title={`Open ${project.name}`}
                    data-testid={`project-needs-open-${project.id}`}
                  >
                    {project.name}
                  </Link>
                  {/* The demo app's name already says "(sample data)": no chip saying it again (round 3). */}
                  {status.tone === 'sample' && !/\(sample data\)\s*$/i.test(project.name) && <Chip className="shrink-0 whitespace-nowrap">sample data</Chip>}
                </span>
                {/* On a phone the app and its stuck count share a line; the version and its button stand under it. */}
                <span role="cell" className="min-w-0 max-sm:order-last max-sm:col-span-2">
                  {status.tone === 'sample' ? (
                    <span className="text-fg-faint">—</span>
                  ) : bulkProject ? (
                    <SdkUpgradeCell project={bulkProject} bulk={bulk} />
                  ) : (
                    <SdkCell project={project} updateTo={canChangeProject(project) ? (upgrade?.to ?? null) : null} />
                  )}
                </span>
                <span role="cell" className="flex min-w-0 items-center gap-1.5" data-testid={`project-needs-stuck-${project.id}`}>
                  <span className="text-xs text-fg-secondary sm:hidden">Stuck</span>
                  {stuck == null ? (
                    <NoData label="Stuck count not known yet" />
                  ) : stuck > 0 ? (
                    // The bar opens "What's stuck" for this app, where the same number is split by cause.
                    <Link
                      to={stuckViewHref(project.id)}
                      className="rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                      aria-label={`Open what's stuck: ${stuck} stuck in ${project.name}`}
                      data-testid={`project-needs-inbox-${project.id}`}
                    >
                      <BarCell value={stuck} max={maxStuck} tone="warn" text={stuck} />
                    </Link>
                  ) : (
                    <BarCell value={stuck} max={maxStuck} tone="neutral" text={stuck} />
                  )}
                </span>
                {showSteps && (
                  <span role="cell" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 max-sm:order-last max-sm:col-span-2">
                    {others.map((step) => (
                      <Link
                        key={step.id}
                        to={step.to}
                        title={`${step.title}. ${step.why}`}
                        className="text-sm font-medium whitespace-nowrap text-accent-foreground hover:text-accent underline underline-offset-2"
                        data-testid={`project-needs-step-${project.id}-${step.id}`}
                      >
                        {step.ctaLabel} →
                      </Link>
                    ))}
                  </span>
                )}
              </div>
            )
          })}
        </div>
      </div>
      {noRepo > 0 && bulkRows.size > 0 && (
        <p className="border-t border-edge-subtle px-3 py-1.5 text-xs text-fg-muted" data-testid="project-needs-no-repo">
          {noRepo} {noRepo === 1 ? 'app has' : 'apps have'} no connected repo, so no upgrade PR can be opened for {noRepo === 1 ? 'it' : 'them'}.
        </p>
      )}
    </Card>
  )
}
