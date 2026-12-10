/**
 * FILE: apps/admin/src/lib/releaseStations.ts
 * PURPOSE: The six release stations and the train on the tracks, from the
 *          /pipeline read (GET /v1/admin/pipeline). Home gets the same shape
 *          from its own call; this is the server's `buildStations` and
 *          `currentTrain` (_shared/project-home.ts) applied to the pipeline
 *          payload, so Fixes shows the same numbers as Home and /pipeline.
 */

import type { PipelineStage, TrainSummary } from './pipeline'

type ReleaseStationId = 'waiting' | 'fix' | 'ci' | 'train' | 'merged' | 'deployed'

export interface ReleaseStation {
  id: ReleaseStationId
  label: string
  count: number
  /** Of `count`, stuck (needs a person or is waiting too long). */
  stuck: number
  /** Of `count`, fix runs that failed: not stuck work (J8b). Absent from an older server. */
  failed?: number
  /**
   * Stuck reverts listed here but counted as fixes at another station (a held or open revert of a
   * merged fix), named apart so `stuck` is never more than the station's number. Absent from an older server.
   */
  reverts?: number
}

export interface ReleaseTrainNow {
  state: string
  prNumber: number | null
  members: number
  createdAt: string
  repo: string
  active: boolean
}

/** The pipeline stages each station adds up (server: STATION_STAGES). */
const STATION_STAGES: Array<{ id: ReleaseStationId; label: string; stages: string[] }> = [
  // Its stuck items are Progress's too: the stations' stuck add up to its "Stuck".
  { id: 'waiting', label: 'Waiting for a fix', stages: ['reported', 'triaged'] },
  { id: 'fix', label: 'Being written or reviewed', stages: ['pr', 'review'] },
  { id: 'ci', label: 'CI', stages: ['ci'] },
  { id: 'train', label: 'Waiting to merge', stages: ['train'] },
  // "Fixes …", so "1 Deployed" beside the week's 50 deploys needs no footnote (scorecard 2026-12-03).
  { id: 'merged', label: 'Merged, not deployed yet', stages: ['merged'] },
  { id: 'deployed', label: 'Fixes deployed', stages: ['deployed'] },
]

export function stationsFromStages(stages: Pick<PipelineStage, 'id' | 'count' | 'stuck' | 'failed' | 'stuckApart'>[]): ReleaseStation[] {
  const byId = new Map(stages.map((s) => [s.id as string, s]))
  const sum = (ids: string[], f: (s: Pick<PipelineStage, 'count' | 'stuck' | 'failed' | 'stuckApart'>) => number) =>
    ids.reduce((n, id) => {
      const s = byId.get(id)
      return n + (s ? f(s) : 0)
    }, 0)
  return STATION_STAGES.map((st) => ({
    id: st.id,
    label: st.label,
    count: sum(st.stages, (s) => s.count),
    // The server's buildStations rule: a station's stuck are items it counts; reverts are named apart.
    stuck: sum(st.stages, (s) => Math.max(0, s.stuck - (s.stuckApart ?? 0))),
    failed: sum(st.stages, (s) => s.failed ?? 0),
    reverts: sum(st.stages, (s) => s.stuckApart ?? 0),
  }))
}

/**
 * ADR 0131 N4: one definition of "in progress" for the release card's line and its stations.
 * In progress = a fix was asked for and the change is not live yet, and it did not fail:
 *   - Waiting for a fix: only its stuck bugs (a fix was tried and could not start, J8b). A bug
 *     nobody asked to fix is waiting, not in progress.
 *   - Being written or reviewed, CI, Waiting to merge, Merged not deployed yet: the count less the
 *     failed fix runs (a run that ended without a PR stopped; it shows as "N failed", J8b).
 *   - Fixes deployed, and "Fixes merged" when the app has no live site (no 'deployed' station):
 *     done, never in progress.
 * Stuck and failed are separate pipeline groups, so every stuck item is in progress.
 * REGRESSION: yen-yen Home 2026-12-08 read "43 in progress, 28 stuck" above stations summing to
 * 51: the line counted 18 failed runs and left out 3 merged fixes whose stuck it still counted.
 */
function stationInProgress(s: Pick<ReleaseStation, 'id' | 'count' | 'stuck' | 'failed'>, hasDeployStation = true): number {
  if (s.id === 'waiting') return s.stuck
  if (s.id === 'deployed' || (s.id === 'merged' && !hasDeployStation)) return 0
  return Math.max(0, s.count - (s.failed ?? 0))
}

/** The number a station shows: its items less the failed fix runs, which it names apart ("18 failed"). */
export function stationShown(s: Pick<ReleaseStation, 'count' | 'failed'>): number {
  return Math.max(0, s.count - (s.failed ?? 0))
}

/** The release card's totals, from the stations it sits above. */
export function releaseProgress(stations: ReadonlyArray<Pick<ReleaseStation, 'id' | 'count' | 'stuck' | 'failed' | 'reverts'>>): { inProgress: number; stuck: number } {
  const hasDeploy = stations.some((s) => s.id === 'deployed')
  return {
    inProgress: stations.reduce((n, s) => n + stationInProgress(s, hasDeploy), 0),
    // A stuck revert is stuck work too: the line's total is every "stuck" the stations below it say.
    stuck: stations.reduce((n, s) => n + s.stuck + (s.reverts ?? 0), 0),
  }
}

/** The train on the tracks now (building or testing), else the latest one of any repo. */
export function trainNow(summaries: TrainSummary[]): ReleaseTrainNow | null {
  const all = summaries.flatMap((s) => s.trains.map((t) => ({ state: t.state, prNumber: t.prNumber, members: t.members, createdAt: t.createdAt, repo: s.repo })))
  all.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const active = all.find((t) => t.state === 'building' || t.state === 'testing')
  if (active) return { ...active, active: true }
  return all[0] ? { ...all[0], active: false } : null
}
