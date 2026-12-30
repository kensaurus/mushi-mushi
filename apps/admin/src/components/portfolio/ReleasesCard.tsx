/**
 * ReleasesCard — the release calendar across apps (Plan 020 §5): for each app,
 * native changes merged since the last live deploy, JS-only changes that can
 * ship as OTA, store review state and rollout %. Ends with a batch suggestion
 * that keeps CI minutes down. Read-only; your own CI builds and submits.
 *
 * 2026-11-18 (owner: "badly done uiux… not enhanced yet"): one table row per app
 * instead of a "Live: … Native changes: 0 OTA: 36" line. The stage is a status
 * pill (shape + colour, in review pulses), the rollout is a bar, a zero count is
 * faint so the waiting work stands out, and apps with work waiting sort first.
 * Sweep 2026-11-18: two or more apps in one stage share a group row ("In review · 3 apps");
 * an app whose stage was not checked shows hatched "—" for its counts, never 0.
 * Round 2 (2026-11-18): a column empty on every row is not drawn. The Stage column only holds
 * a pill for an app alone in its stage (the group rows carry the rest), so with every stage
 * grouped it is gone; Native changes at 0 on every checked app becomes one line instead.
 *
 * 2026-12-30: the version in each store comes first (StoreVersions.tsx), with Google's rollout;
 * the stage carries the age of the store reading it comes from, and "Live", which was the last
 * website deploy, says so.
 *
 * Data: GET /v1/admin/orgs/:orgId/releases
 */

import { ErrorAlert, RelativeTime, Section } from '../ui'
import { TimedLoading } from './TimedLoading'
import { usePageData } from '../../lib/usePageData'
import { StatusPill, type RunStatus } from '../signal/StatusMark'
import { StatusGlyph } from '../signal/StatusGlyph'
import { isPublicDemo } from '../../lib/publicDemo'
import { StoreVersions, type StoreLine } from './StoreVersions'
import type { IconFor } from './AppIconChips'

interface ReleaseRow {
  projectId: string
  name: string
  mergedNotBuilt: number
  builtNotSubmitted: number | null
  inReview: boolean | null
  live: { version: string; rolloutPct: number | null } | null
  otaPending: number
  stage: string
  /** When the store reading behind the stage was made; the stages from other sources have none. */
  stageReadAt?: string | null
  stores?: StoreLine[]
}

interface ReleasesResponse {
  rows: ReleaseRow[]
  batchSuggestion: { note: string } | null
  note?: string
}

/** Each stage as a run state, and its order: what needs a step from you first, "not checked" last. */
const STAGE: Record<string, { label: string; status: RunStatus; rank: number }> = {
  waiting_for_build: { label: 'Needs a store build', status: 'slow', rank: 0 },
  ready_to_submit: { label: 'Ready to submit', status: 'waiting', rank: 1 },
  ota_ready: { label: 'OTA ready', status: 'waiting', rank: 2 },
  in_review: { label: 'In review', status: 'running', rank: 3 },
  rolling_out: { label: 'Rolling out', status: 'running', rank: 4 },
  idle: { label: 'Nothing waiting', status: 'passed', rank: 5 },
  unknown: { label: 'Not checked', status: 'idle', rank: 6 },
}

/** @internal Exported for ReleasesCard.test.tsx. */
export function sortReleaseRows(rows: readonly ReleaseRow[]): ReleaseRow[] {
  const rank = (r: ReleaseRow) => (STAGE[r.stage] ?? STAGE.unknown).rank
  return [...rows].sort((a, b) => rank(a) - rank(b) || b.otaPending + b.mergedNotBuilt - (a.otaPending + a.mergedNotBuilt) || a.name.localeCompare(b.name))
}

/**
 * Sorted rows cut into runs of one stage, for the group rows.
 * @internal Exported for ReleasesCard.test.tsx.
 */
export function groupReleaseRows(rows: readonly ReleaseRow[]): Array<{ stage: string; rows: ReleaseRow[] }> {
  const out: Array<{ stage: string; rows: ReleaseRow[] }> = []
  for (const r of sortReleaseRows(rows)) {
    const stage = STAGE[r.stage] ? r.stage : 'unknown'
    const last = out[out.length - 1]
    if (last && last.stage === stage) last.rows.push(r)
    else out.push({ stage, rows: [r] })
  }
  return out
}

/** "read 2 days ago" beside a stage that comes from a store: the oldest reading of its rows. */
function StageAge({ rows }: { rows: readonly ReleaseRow[] }) {
  const oldest = rows.flatMap((r) => r.stageReadAt ?? []).sort()[0]
  return oldest ? <span className="whitespace-nowrap text-2xs text-fg-muted">read <RelativeTime value={oldest} /></span> : null
}

/** The last website deploy; one that named no version says so instead of "unknown". */
function Deploy({ version }: { version: string }) {
  return version === 'unknown' ? <span className="text-fg-faint">no version given</span> : <span className="text-fg-secondary">{version}</span>
}

function Count({ n, unknown }: { n: number; unknown: boolean }) {
  // Not checked is not zero: hatched "—", like every other cell with no data.
  if (unknown) return <span className="text-fg-muted" title="Not checked">—</span>
  return <span className={`tabular-nums ${n > 0 ? 'font-semibold text-fg' : 'text-fg-faint'}`}>{n}</span>
}


/**
 * Which optional columns carry anything (round 2: "Stage" was empty on every row and "Native
 * changes" 0 on every row). @internal Exported for ReleasesCard.test.tsx.
 */
export function releaseColumns(rows: readonly ReleaseRow[]): { stage: boolean; native: boolean } {
  const groups = groupReleaseRows(rows)
  return {
    // A pill sits in the Stage cell only for an app alone in its stage.
    stage: groups.some((g) => g.rows.length === 1),
    native: rows.some((r) => (STAGE[r.stage] ? r.stage : 'unknown') !== 'unknown' && r.mergedNotBuilt > 0),
  }
}

export function ReleasesCard({ orgId, iconFor }: { orgId: string; iconFor: IconFor }) {
  const path = `/v1/admin/orgs/${orgId}/releases`
  const { data, loading, error, reload } = usePageData<ReleasesResponse>(path)
  return (
    <Section title="Releases">
      {error && <ErrorAlert message={error} endpoint={path} onRetry={reload} />}
      <TimedLoading waiting={loading && !data && !error} text="Reading releases…" what="Releases" onRetry={reload} testId="portfolio-releases-not-checked" />
      {data && data.rows.length === 0 && <p className="text-sm text-fg-muted">No apps yet.</p>}
      {data && data.rows.length > 0 && (() => {
        // The public demo app ships nothing (round 3: "Mushi demo (sample data)" under Not checked).
        const appRows = data.rows.filter((r) => !isPublicDemo({ name: r.name, slug: null }))
        const cols = releaseColumns(appRows)
        const span = 3 + (cols.stage ? 1 : 0) + (cols.native ? 1 : 0)
        return (
        <div className="flex flex-col gap-2">
          {/* An older server sends no stores: say nothing rather than "connect a store". */}
          {appRows.some((r) => r.stores) && (
            <>
              <h3 className="section-title">In the app stores</h3>
              <StoreVersions apps={appRows} iconFor={iconFor} />
              <h3 className="section-title mt-2">Waiting to ship</h3>
            </>
          )}
          {data.batchSuggestion && (
            <p className="flex items-start gap-1.5 text-sm font-medium text-fg" data-testid="releases-batch">
              <StatusGlyph tone="info" className="mt-1" />
              {data.batchSuggestion.note}
            </p>
          )}
          {/* A phone gets stacked rows: the table scrolled sideways and hid OTA changes at 390 (round 3). */}
          <ul className="flex flex-col divide-y divide-edge-subtle sm:hidden" data-testid="releases-stacked">
            {groupReleaseRows(appRows).map(({ stage: id, rows }) => {
              const stage = STAGE[id] ?? STAGE.unknown
              const unknown = id === 'unknown'
              return (
                <li key={id} className="flex flex-col gap-1 py-1.5">
                  <span className="flex items-center gap-2">
                    <StatusPill status={stage.status} label={stage.label} />
                    <StageAge rows={rows} />
                    {rows.length > 1 && <span className="text-xs font-semibold text-fg-secondary">{rows.length} apps</span>}
                  </span>
                  <ul className="flex flex-col gap-0.5 pl-2">
                    {rows.map((r) => (
                      <li key={r.projectId} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                        <span className="min-w-0 font-semibold wrap-break-word text-fg">{r.name}</span>
                        {r.live && r.live.version !== 'unknown' && <span title="The last website deploy">web {r.live.version}</span>}
                        {!unknown && (
                          <span className="ml-auto flex gap-2 text-xs text-fg-secondary tabular-nums">
                            {cols.native && <span title="Native changes since the live build">native {r.mergedNotBuilt}</span>}
                            <span title="JS-only changes that can ship over the air">OTA {r.otaPending}</span>
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </li>
              )
            })}
          </ul>
          <div className="relative hidden min-w-0 overflow-x-auto sm:block">
            <table className="data-table data-table-flush min-w-120" data-testid="releases-table">
              <caption className="sr-only">Release state per app, apps with work waiting first</caption>
              <thead>
                <tr>
                  <th scope="col">App</th>
                  {cols.stage && <th scope="col">Stage</th>}
                  <th scope="col" title="The version of the last deploy Mushi Mushi saw on your website">Website</th>
                  {cols.native && (
                    <th scope="col" className="text-right" title="Native changes merged since the live build: they need a store build">Native changes</th>
                  )}
                  <th scope="col" className="text-right" title="JS-only changes that can ship as an over-the-air update">OTA changes</th>
                </tr>
              </thead>
              <tbody>
                {groupReleaseRows(appRows).flatMap(({ stage: id, rows }) => {
                  const stage = STAGE[id] ?? STAGE.unknown
                  // Two or more apps in one stage share a group row instead of repeating the pill.
                  const grouped = rows.length > 1
                  const unknown = id === 'unknown'
                  const head = grouped ? (
                    <tr key={`stage:${id}`} className="bg-surface-overlay/40" data-testid={`releases-stage-${id}`}>
                      <th scope="colgroup" colSpan={span} className="font-normal">
                        <span className="flex items-center gap-2">
                          <StatusPill status={stage.status} label={stage.label} />
                          <StageAge rows={rows} />
                          <span className="whitespace-nowrap text-xs font-semibold text-fg-secondary">{rows.length} apps</span>
                        </span>
                      </th>
                    </tr>
                  ) : null
                  const body = rows.map((r) => (
                    <tr key={r.projectId} data-stage={r.stage}>
                      <td className={`max-w-48 truncate font-semibold text-fg ${grouped ? 'pl-5' : ''}`}>{r.name}</td>
                      {cols.stage && <td>{!grouped && <span className="flex items-center gap-2"><StatusPill status={stage.status} label={stage.label} /><StageAge rows={rows} /></span>}</td>}
                      <td>
                        {r.live ? (
                          <Deploy version={r.live.version} />
                        ) : unknown && grouped ? null : (
                          // Under a "Not checked · N apps" header the rows say nothing more (round 3).
                          <span className="text-fg-faint">not checked</span>
                        )}
                      </td>
                      {cols.native && (
                        <td className={`text-right ${unknown && !grouped ? 'ci-nodata' : ''}`}>
                          {unknown && grouped ? null : <Count n={r.mergedNotBuilt} unknown={unknown} />}
                        </td>
                      )}
                      <td className={`text-right ${unknown && !grouped ? 'ci-nodata' : ''}`}>
                        {unknown && grouped ? null : <Count n={r.otaPending} unknown={unknown} />}
                      </td>
                    </tr>
                  ))
                  return head ? [head, ...body] : body
                })}
              </tbody>
            </table>
          </div>
          {!cols.native && appRows.some((r) => STAGE[r.stage] && r.stage !== 'unknown') && (
            <p className="text-xs text-fg-secondary" data-testid="releases-no-native">
              No native changes waiting: nothing needs a store build.
            </p>
          )}
          {data.note && <p className="text-xs text-fg-faint">{data.note}</p>}
        </div>
        )
      })()}
    </Section>
  )
}
