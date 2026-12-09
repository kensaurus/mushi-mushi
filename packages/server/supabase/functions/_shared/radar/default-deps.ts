/**
 * FILE: packages/server/supabase/functions/_shared/radar/default-deps.ts
 * PURPOSE: The live I/O behind runRadar — public fetches through
 *          publicFetch (SSRF-safe) and read-only GitHub reads at a pinned
 *          SHA. Shared by the api route and the radar-scan function. Post-quantum
 *          readiness (ADR 0136) runs after the radar for apps with release flag pq_readiness.
 */

import { getDefaultHead, listTree, readBlobsGraphql, resolveRecipeRepo } from '../recipe-github.ts'
import { publicFetch } from '../safe-fetch.ts'
import { releaseFlagOn } from '../rollout.ts'
import { defaultPqRunDeps } from '../pq-check/default-deps.ts'
import { PQ_FLAG, runPqCheck } from '../pq-check/run.ts'
import type { RadarRunDeps } from './run.ts'

export const defaultRadarRunDeps: RadarRunDeps = {
  fetcher: (url) => publicFetch(url),
  resolveRepo: resolveRecipeRepo,
  getDefaultHead,
  listTree,
  readBlobs: readBlobsGraphql,
  now: () => new Date(),
  pq: {
    flagOn: (db, projectId) => releaseFlagOn(db as never, projectId, PQ_FLAG).catch(() => false),
    run: (db, projectId, triggeredBy) => runPqCheck(db, projectId, defaultPqRunDeps, triggeredBy),
  },
}
