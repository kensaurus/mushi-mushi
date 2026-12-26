/**
 * Plain-language code health (bundle + god-file) guide.
 */

export interface CodeHealthMetricDefinition {
  id: string
  label: string
  plain: string
  source: string
}

export const CODE_HEALTH_METRIC_DEFINITIONS: CodeHealthMetricDefinition[] = [
  {
    id: 'bundle',
    label: 'Bundle size (KB)',
    plain: 'How much code a user downloads, compressed, after each push.',
    source: 'your CI sends it to /v1/ingest/metrics',
  },
  {
    id: 'god_file',
    label: 'Very large files (2,000+ lines)',
    plain:
      'One file with too much in it is hard to change safely, for you and for AI agents. Split it by what each part does.',
    source: 'your CI sends the files over the limit to /v1/ingest/metrics',
  },
  {
    id: 'ingest',
    label: 'CI ingest key',
    plain: 'Create MUSHI_INGEST_KEY on Manage apps and add it to GitHub Actions secrets so pushes appear here automatically.',
    source: 'Connect → Native app CI secrets or Manage apps → SDK ingest key',
  },
]

export const CODE_HEALTH_EXPLAINER_SUMMARY =
  'Your CI sends these numbers after each push to main. Fix the code; the next push updates this page.'

/**
 * Round 3 (2026-11-19): not open on "no data": the empty state above it carries the one step
 * (Mint ingest key), and the open explainer restated it in three boxes.
 */
export function isCodeHealthGuideExpanded(topPriority: string | undefined): boolean {
  return (
    topPriority === 'no_project' ||
    topPriority === 'errors' ||
    topPriority === 'warnings'
  )
}
