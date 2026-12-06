/**
 * The day-7 lifecycle email names "activated" by the funnel's own rule
 * (activation.ts isActivationCandidate). It used to count every report that
 * was not a fixture, so a test bug sent from localhost, or the CLI wizard's
 * `cli://wizard` report, sent "day7_activated" to someone who never
 * activated.
 */
import { describe, expect, it } from 'vitest'
import {
  decideLifecycleEmail,
  realReportsByOwner,
  type LifecycleReportRow,
} from '../../supabase/functions/_shared/lifecycle-emails.ts'

const HOUR = 60 * 60 * 1000
const confirmedAt = new Date('2026-11-01T09:00:00Z')
const day7 = new Date(confirmedAt.getTime() + 170 * HOUR)
const owners = new Map([
  ['p-new', 'user-new'],
  ['p-live', 'user-live'],
])

const row = (over: Partial<LifecycleReportRow>): LifecycleReportRow => ({
  id: `r-${Math.random().toString(36).slice(2)}`,
  project_id: 'p-new',
  source: 'widget',
  custom_metadata: null,
  url: 'https://app.example.com/checkout',
  ...over,
})

function day7Email(rows: LifecycleReportRow[], user: string) {
  const counts = realReportsByOwner(rows, owners)
  return decideLifecycleEmail({ confirmedAt, now: day7, realReports: counts.get(user) ?? 0, mcpSetupDone: false, sent: new Set() })
}

describe('day7 lifecycle email uses the funnel activation rule', () => {
  it('a user whose only reports came from localhost or the CLI wizard gets day7_stalled, not day7_activated', () => {
    const rows = [
      row({ url: 'http://localhost:5173/' }),
      row({ url: 'http://127.0.0.1:3000/cart' }),
      row({ url: 'cli://wizard' }),
      row({ custom_metadata: { source: 'admin_test_report' } }),
    ]
    expect(realReportsByOwner(rows, owners).get('user-new') ?? 0).toBe(0)
    expect(day7Email(rows, 'user-new')).toBe('day7_stalled')
  })

  it('a user with a report from their deployed app gets day7_activated', () => {
    const rows = [row({ project_id: 'p-live', url: 'http://localhost:5173/' }), row({ project_id: 'p-live' })]
    expect(realReportsByOwner(rows, owners).get('user-live')).toBe(1)
    expect(day7Email(rows, 'user-live')).toBe('day7_activated')
  })

  it("reports Mushi files itself are not the user's activation", () => {
    const rows = [row({ source: 'library_modernizer' }), row({ source: 'site_watch' })]
    expect(day7Email(rows, 'user-new')).toBe('day7_stalled')
  })

  it("ignores reports on projects outside the tick's owners", () => {
    expect(realReportsByOwner([row({ project_id: 'p-other' })], owners).size).toBe(0)
  })
})
