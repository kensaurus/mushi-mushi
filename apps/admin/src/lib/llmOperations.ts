/**
 * LLM operation / function registry — colors, ELI5 copy, and cross-page links. The one list of names
 * for an AI task: AI spend, its Breakdown and Health all read it (three names for one task, 2027-01-02).
 */

import { CHIP_TONE } from './chipTone'

export type OperationCategory =
  | 'ingest'
  | 'fix'
  | 'iterate'
  | 'release'
  | 'intel'
  | 'lessons'
  | 'qa'
  | 'ops'
  | 'other'

export interface OperationInfo {
  label: string
  category: OperationCategory
  description: string
  to: string
  healthFn?: string
}

export const OPERATION_CATEGORY_CLASS: Record<OperationCategory, string> = {
  ingest: `${CHIP_TONE.info} hover:bg-info-muted/70`,
  fix: `${CHIP_TONE.accent} hover:bg-accent-muted/70`,
  iterate: `${CHIP_TONE.warn} hover:bg-warn-muted/70`,
  release: `${CHIP_TONE.ok} hover:bg-ok-muted/70`,
  intel: 'border-brand/35 bg-brand/12 text-brand border border-brand/28 hover:bg-brand/15',
  lessons: 'border-accent/25 bg-surface-overlay text-fg-secondary hover:bg-surface-overlay/80',
  qa: `${CHIP_TONE.info} hover:bg-info-muted/50`,
  ops: 'border-edge bg-surface-overlay text-fg-muted hover:bg-surface-overlay/80',
  other: 'border-edge-subtle bg-surface-overlay/60 text-fg-muted hover:bg-surface-overlay',
}

const EXACT: Record<string, OperationInfo> = {
  'fast-filter:stage1': {
    label: 'Quick check',
    category: 'ingest',
    description: 'Cheap first read of every report. The ones it is sure about stop here; the rest get the full diagnosis.',
    to: '/reports',
    healthFn: 'fast-filter',
  },
  'classify-report:stage2': {
    label: 'Classify report',
    category: 'ingest',
    description: 'Reads the user report and assigns category, severity, and routing for the fix pipeline.',
    to: '/reports',
    healthFn: 'classify-report',
  },
  'pdca-iteration': {
    label: 'Improvement-run critique',
    category: 'iterate',
    description: 'Plan–Do–Check–Act loop that scores and critiques a draft fix before merge.',
    to: '/iterate',
    healthFn: 'pdca-runner',
  },
  'release-builder': {
    label: 'Release notes',
    category: 'release',
    description: 'Drafts changelog copy and credits reporters for a release window.',
    to: '/releases',
    healthFn: 'release-builder',
  },
  'lesson-summarise': {
    label: 'Lesson summary',
    category: 'lessons',
    description: 'Turns a cluster of similar bugs into a reusable lesson for the team.',
    to: '/lessons',
    healthFn: 'mistake-summarizer',
  },
  'cluster-coherence': {
    label: 'How alike grouped reports are',
    category: 'lessons',
    description: 'Checks whether grouped bugs really belong in the same lesson cluster.',
    to: '/lessons',
    healthFn: 'mistake-clusterer',
  },
  'intelligence-report:digest': {
    label: 'Weekly digest',
    category: 'intel',
    description: 'LLM narrative for the intelligence report — trends and highlights.',
    to: '/intelligence',
    healthFn: 'intelligence-report',
  },
}

const BY_FUNCTION: Record<string, OperationInfo> = {
  'fast-filter': EXACT['fast-filter:stage1'],
  'classify-report': EXACT['classify-report:stage2'],
  'fix-worker': {
    label: 'Auto-fix',
    category: 'fix',
    description: 'Writes a code patch and opens a pull request for a triaged bug.',
    to: '/fixes',
    healthFn: 'fix-worker',
  },
  'judge-batch': {
    label: 'Judge batch',
    category: 'fix',
    description: 'Scores fix quality and classification agreement on a schedule.',
    to: '/judge',
    healthFn: 'judge-batch',
  },
  'test-gen-from-report': {
    label: 'Test from report',
    category: 'qa',
    description: 'Generates a Playwright user-story test from a real bug report.',
    to: '/qa-coverage',
    healthFn: 'test-gen-from-report',
  },
  'qa-story-runner': {
    label: 'QA story runner',
    category: 'qa',
    description: 'Runs scheduled user-story checks against your live app.',
    to: '/qa-coverage',
    healthFn: 'qa-story-runner',
  },
  'inventory-propose': {
    label: 'Inventory propose',
    category: 'ops',
    description: 'Proposes user-story nodes from crawl data for your app map.',
    to: '/inventory',
    healthFn: 'inventory-propose',
  },
  'inventory-crawler': {
    label: 'Route crawler',
    category: 'ops',
    description: 'Crawls routes to populate the inventory graph.',
    to: '/inventory',
    healthFn: 'inventory-crawler',
  },
  'pdca-runner': EXACT['pdca-iteration'],
  'release-builder': EXACT['release-builder'],
  'intelligence-report': EXACT['intelligence-report:digest'],
  'mistake-clusterer': EXACT['cluster-coherence'],
  'mistake-summarizer': EXACT['lesson-summarise'],
}

/** Steps with a name of their own but no page of their own. */
const NAMES: Record<string, string> = {
  'sdk-assistant': 'Ask tab in your app',
  'ask-mushi': 'Ask in the console',
  'ask-mushi-stream': 'Ask in the console',
  'codebase-chat': 'Questions about the code',
  'codebase-chat-stream': 'Questions about the code',
  'story-mapper': 'What people can do from the live app',
  'test-gen-from-story': 'Test from a user story',
  'voice-intake': 'Report by voice',
  'agent-pr-review': 'Review of a fix',
  'ci-job-explain': 'Why a CI job failed',
  embedding: 'Search index',
  embeddings: 'Search index',
  'webhooks-github-indexer': 'Code index',
  rag: 'Code search',
  'reports-search': 'Bug search',
  'library-modernizer': 'Library updates',
  'prompt-auto-tune': 'Prompt tuning',
  'fix-verifier': 'Check of a fix',
  'nl-query': 'Questions about your data',
  'repo-diagram': 'Repo diagram',
}

/** One step of a function that does more than one thing, by `function:stage`. */
const STAGE_NAMES: Record<string, string> = {
  'classify-report:vision': 'Screenshot read',
  'fix-worker:fix': 'Auto-fix',
  'judge-batch:judge': 'Judge batch',
  'mistake-clusterer:cluster-coherence': 'How alike grouped reports are',
  'api:ux-scorecard': 'Screen scores',
  'api:ux-scorecard-group': 'Screen scores (groups)',
}

/** A step this list has no name for yet: its own name as words ("fix-dry-run" reads "Fix dry run"). */
function readable(key: string): string {
  const words = key.replace(/[-_:]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** "classify-report:embedding" is that function's search index. */
function stageWords(key: string): string {
  const stage = key.split(':').slice(1).join(':')
  return stage === 'embedding' ? 'search index' : stage.replace(/[-_]+/g, ' ')
}

function fallback(key: string): OperationInfo {
  const base = key.split(':')[0] ?? key
  const fromFn = BY_FUNCTION[base]
  if (fromFn) {
    return {
      ...fromFn,
      label: STAGE_NAMES[key] ?? (key.includes(':') ? `${fromFn.label} (${stageWords(key)})` : fromFn.label),
    }
  }
  return {
    label: STAGE_NAMES[key] ?? NAMES[base] ?? readable(key),
    category: 'other',
    description: 'An AI step. Health lists its recent calls.',
    to: `/health?fn=${encodeURIComponent(base)}`,
    healthFn: base,
  }
}

export function resolveOperation(key: string): OperationInfo {
  const k = key.trim()
  if (!k) return fallback('unknown')
  return EXACT[k] ?? BY_FUNCTION[k] ?? fallback(k)
}

/** The name of an AI task, by function or by `function:stage`. */
export const taskName = (key: string): string => resolveOperation(key).label

export function operationLinkTo(info: OperationInfo): string {
  return info.to
}
