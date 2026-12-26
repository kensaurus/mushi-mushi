/**
 * FILE: apps/admin/src/lib/sentryPolicy.ts
 * PURPOSE: Pure model for the Sentry card's "What Mushi files from Sentry"
 *          panel (ADR 0076): the settings as the server speaks them
 *          (GET/PUT /v1/admin/projects/:id/sentry/policy), the form's text
 *          fields, and plain words for what intake left out.
 */

export const SENTRY_LEVELS = ['debug', 'info', 'warning', 'error', 'fatal'] as const
type SentryLevel = (typeof SENTRY_LEVELS)[number]

export interface SentryPolicy {
  verdictComments: boolean
  archiveNotActionable: boolean
  assignee: string | null
  webVitalsAsSignals: boolean
  titlePatterns: string[]
  minLevel: SentryLevel | null
  minEvents: number | null
  minUsers: number | null
  environments: string[]
}

export interface SentryPolicyResponse {
  policy: SentryPolicy
  filtered: Array<{ reason: string; count: number }>
  filteredTotal: number
  days: number
}

/** The form: lists and numbers as the person types them. */
export interface SentryPolicyForm {
  verdictComments: boolean
  archiveNotActionable: boolean
  assignee: string
  webVitalsAsSignals: boolean
  titlePatterns: string
  minLevel: string
  minEvents: string
  minUsers: string
  environments: string
}

export function formFromPolicy(p: SentryPolicy): SentryPolicyForm {
  return {
    verdictComments: p.verdictComments,
    archiveNotActionable: p.archiveNotActionable,
    assignee: p.assignee ?? '',
    webVitalsAsSignals: p.webVitalsAsSignals,
    titlePatterns: p.titlePatterns.join(', '),
    minLevel: p.minLevel ?? '',
    minEvents: p.minEvents == null ? '' : String(p.minEvents),
    minUsers: p.minUsers == null ? '' : String(p.minUsers),
    environments: p.environments.join(', '),
  }
}

/** "a, b\nc" → ['a', 'b', 'c'], trimmed, no blanks, no repeats. @internal Exported for unit tests. */
export function splitList(text: string): string[] {
  return [...new Set(text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean))]
}

/** The PUT body for a form. Empty optional fields clear the setting. */
export function policyBody(f: SentryPolicyForm): Record<string, unknown> {
  const count = (s: string) => (s.trim() === '' ? null : Number(s.trim()))
  return {
    verdictComments: f.verdictComments,
    archiveNotActionable: f.archiveNotActionable,
    assignee: f.assignee.trim() || null,
    webVitalsAsSignals: f.webVitalsAsSignals,
    titlePatterns: splitList(f.titlePatterns),
    minLevel: f.minLevel || null,
    minEvents: count(f.minEvents),
    minUsers: count(f.minUsers),
    environments: splitList(f.environments),
  }
}

const REASON_LABEL: Record<string, string> = {
  other_project_dropped: 'From a Sentry project no app here owns (not filed)',
  other_project_routed: 'Filed under the app that owns their Sentry project',
  signal_behaviour: 'Rage or dead clicks (Trouble nobody reported)',
  signal_web_vital: 'Slow-page web vitals (Trouble nobody reported)',
  signal_title_pattern: 'Matched your noise titles (Trouble nobody reported)',
  signal_below_threshold: 'Under your event or user minimum (Trouble nobody reported)',
  promoted_threshold: 'Reached your minimum and became bugs',
  below_min_level: 'Below your lowest level (not filed)',
  environment_filtered: 'From another environment (not filed)',
  platform_outage: 'Database outages, not bugs (not filed)',
}

export function filteredReasonLabel(reason: string): string {
  return REASON_LABEL[reason] ?? reason.replace(/_/g, ' ')
}
