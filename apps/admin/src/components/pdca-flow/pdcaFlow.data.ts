/**
 * FILE: apps/admin/src/components/pdca-flow/pdcaFlow.data.ts
 * PURPOSE: The edge data PdcaGradientEdge draws, shared by the fix-attempt and
 *          skill-pipeline flows. (The PDCA loop canvas that also built nodes here
 *          rendered only behind a hidden overview and was removed in DC2, 2026-12-06.)
 */

import type { PdcaStageId } from '../../lib/pdca'

export interface PdcaEdgeData extends Record<string, unknown> {
  sourceColor: string
  targetColor: string
  edgeLabel?: string
  /** Source node id — the gradient-edge animates when this stage is the
   *  current focus (i.e. the bottleneck is "here, act now"). */
  sourceStageId: PdcaStageId
  /** Target stage id — lets the inspector/drawer key off the segment the
   *  user clicked without parsing the edge id. */
  targetStageId: PdcaStageId
  /** When true the edge adds the traveling-dots overlay on top of the
   *  marching-ants. Communicates "data is flowing RIGHT NOW," not just
   *  "this is the focus direction." */
  flowing?: boolean
  /** When true the edge renders red-dashed to signal "data is getting
   *  stuck on this segment." Derived from the target stage's tone at the
   *  data layer so the edge component stays presentational. */
  failing?: boolean
}
