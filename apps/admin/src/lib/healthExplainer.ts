/**
 * Plain-language health probes guide (AI calls and scheduled jobs).
 */

export interface HealthProbeTabDefinition {
  id: 'llm' | 'cron' | 'activity'
  label: string
  plain: string
  redMeans: string
}

export const HEALTH_PROBE_TABS: HealthProbeTabDefinition[] = [
  {
    id: 'llm',
    label: 'AI calls',
    plain: 'Every call to an AI model for a diagnosis, a fix or a grade: how many failed, how long they took, how many the backup model answered.',
    redMeans: 'The AI provider fails, or your key does. Check Settings → AI keys.',
  },
  {
    id: 'cron',
    label: 'Scheduled jobs',
    plain: 'Work Mushi Mushi does on a timer, such as test runs and grading, with each job’s last run.',
    redMeans: 'A job failed or is late, so what it feeds may be out of date.',
  },
  {
    id: 'activity',
    label: 'Recent traces',
    plain: 'The newest AI calls one by one, and a test call to each provider.',
    redMeans: 'One call failed. Open it to see why.',
  },
]

export const HEALTH_EXPLAINER_SUMMARY =
  'Whether Mushi Mushi itself works: its AI calls answer and its jobs run on time. Amber is slow or late; red stops diagnoses or fixes.'

export function isHealthGuideExpanded(topPriority: string | undefined): boolean {
  return (
    topPriority === 'no_project' ||
    topPriority === 'llm_errors' ||
    topPriority === 'cron_error' ||
    topPriority === 'llm_fallbacks' ||
    topPriority === 'cron_stale' ||
    topPriority === 'cron_warn'
  )
}
