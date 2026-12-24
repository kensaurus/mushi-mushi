/**
 * Plain-language schema / contract drift guide.
 */

export interface DriftFindingSeverityDefinition {
  id: 'critical' | 'warn' | 'info'
  label: string
  plain: string
  example: string
}

export const DRIFT_SEVERITY_DEFINITIONS: DriftFindingSeverityDefinition[] = [
  {
    id: 'critical',
    label: 'Critical',
    plain: 'Something your app reads is gone or has another shape: an API answer, a table column, an access rule or a page.',
    example: 'Dropped column your mobile client still reads',
  },
  {
    id: 'warn',
    label: 'Warning',
    plain: 'Probably a mistake or a change nobody wrote down. Look at it before the next release.',
    example: 'A new required field that the API description does not list',
  },
  {
    id: 'info',
    label: 'Info',
    plain: 'A difference that breaks nothing. Dismiss it if you meant it.',
    example: 'An internal value got a new name',
  },
]

export const DRIFT_EXPLAINER_SUMMARY =
  'Each scan compares your live database, API and pages with the scan before. Critical means something your app needs changed.'

export function isDriftGuideExpanded(topPriority: string | undefined): boolean {
  return (
    topPriority === 'no_project' ||
    topPriority === 'critical_findings' ||
    topPriority === 'warn_findings' ||
    topPriority === 'never_scanned' ||
    topPriority === 'stale_scan'
  )
}
