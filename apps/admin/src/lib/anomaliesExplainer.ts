/**
 * Plain-language metric anomaly detection guide.
 */

export interface AnomalyMethodDefinition {
  id: string
  label: string
  plain: string
  bestFor: string
}

export const ANOMALY_METHOD_DEFINITIONS: AnomalyMethodDefinition[] = [
  {
    id: 'zscore',
    label: 'Sudden jump',
    plain: 'A value far from its recent average.',
    bestFor: 'Numbers that are usually steady, such as the error rate or the response time.',
  },
  {
    id: 'page_hinkley',
    label: 'Slow drift',
    plain: 'Notices a value that keeps creeping up after a deploy, which a sudden-jump check can miss.',
    bestFor: 'Numbers that get worse little by little, such as sign-ups or sessions without a crash.',
  },
  {
    id: 'ingest',
    label: 'Your metrics',
    plain: 'Your app or CI sends values (error rate, latency…) to POST /v1/ingest/metrics. Mushi Mushi needs some values before it can spot a spike.',
    bestFor: 'Send values first; spikes show after that.',
  },
]

export const ANOMALIES_EXPLAINER_SUMMARY =
  'Mushi Mushi checks the numbers you send every hour. Confirm a real spike or dismiss it; a very clear one opens a bug report by itself.'

export function isAnomaliesGuideExpanded(topPriority: string | undefined): boolean {
  return (
    topPriority === 'no_project' ||
    topPriority === 'no_metrics' ||
    topPriority === 'open_critical' ||
    topPriority === 'open_anomalies'
  )
}
