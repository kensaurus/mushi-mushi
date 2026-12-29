/**
 * FILE: apps/admin/src/components/explore/ExploreStatsTypes.ts
 * PURPOSE: Explore shell stats — banner + EXPLORE SNAPSHOT strip.
 */

import type { CodeIndexUse } from '../../lib/codebaseCoverage'

export type ExploreTabId =
  | 'overview'
  | 'graph'
  | 'layers'
  | 'diagram'
  | 'heat'
  | 'search'
  | 'index'
  | 'ask'
  | 'tour'
  | 'domains'
  | 'knowledge'

type ExploreLayerKey = 'ui' | 'lib' | 'backend' | 'test' | 'config' | 'other'

export type ExploreTopPriority =
  | 'no_project'
  | 'not_enabled'
  | 'indexing'
  | 'error'
  | 'empty'
  | 'ready'
  /** Some of the repository is indexed, or coverage was never measured (UW-IDX): never "ready". */
  | 'partial'
  | 'stale'

export interface ExploreStats {
  hasAnyProject: boolean
  projectId: string | null
  projectName: string | null
  projectCount: number
  codebaseIndexEnabled: boolean
  /** What fills the index: a connected repo or files sent with `mushi index`; `off` when a person switched it off. */
  codeIndexUse?: CodeIndexUse
  indexingEnabled: boolean | null
  repoUrl: string | null
  hasWebhookSecret: boolean
  /** Whole-file rows: a file split into symbols has none, so this undercounts files. */
  indexedFiles: number
  /** Code files the last sweep indexed (the status banner's number); null before a sweep measured it. */
  codeFilesIndexed?: number | null
  /** The last sweep's coverage; `capped`: the index is full at the plan's limit. */
  indexCoverage?: { state: string } | null
  symbolCount: number
  withEmbeddings: number
  layers: Record<ExploreLayerKey, number>
  topLanguages: string[]
  lastIndexedAt: string | null
  lastIndexAttemptAt: string | null
  lastIndexError: string | null
  topPriority: ExploreTopPriority
  topPriorityLabel: string | null
  /** A whole sentence on what the index still misses or holds too much of; null or absent when nothing. */
  indexNote?: string | null
  topPriorityTo: string | null
}

export const EMPTY_EXPLORE_STATS: ExploreStats = {
  hasAnyProject: false,
  projectId: null,
  projectName: null,
  projectCount: 0,
  codebaseIndexEnabled: false,
  indexingEnabled: null,
  repoUrl: null,
  hasWebhookSecret: false,
  indexedFiles: 0,
  symbolCount: 0,
  withEmbeddings: 0,
  layers: { ui: 0, lib: 0, backend: 0, test: 0, config: 0, other: 0 },
  topLanguages: [],
  lastIndexedAt: null,
  lastIndexAttemptAt: null,
  lastIndexError: null,
  topPriority: 'no_project',
  topPriorityLabel: null,
  topPriorityTo: null,
}
