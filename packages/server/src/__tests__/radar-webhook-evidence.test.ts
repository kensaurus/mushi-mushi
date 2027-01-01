/**
 * FILE: packages/server/src/__tests__/radar-webhook-evidence.test.ts
 * PURPOSE: The daily radar pass and `webhook_never_delivered`: a Sentry event that came in on a
 *          sibling app's address and was filed here counts as arrived; reports Mushi fetched
 *          itself do not; a Slack that only receives messages is not a finding.
 */
import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { runRadarPass } from '../../supabase/functions/integration-health-probe/radar-pass.ts'

const NOW = Date.parse('2027-01-01T12:00:00Z')
const P = '10000000-0000-4000-8000-000000000001'
const MONTH_AGO = '2026-12-01T00:00:00Z'

async function rules(over: { settings?: Record<string, unknown>; reports?: Array<Record<string, unknown>>; audit?: Array<Record<string, unknown>> }) {
  const db = makeFakeDb({
    projects: [{ id: P, organization_id: 'org' }],
    project_settings: [{ project_id: P, autofix_enabled: false, autofix_max_spend_usd: 2, autofix_max_dispatches_per_day: 3, monthly_llm_budget_usd: 20, sentry_webhook_secret: 'ref', linear_webhook_secret_ref: null, slack_team_id: null, ...over.settings }],
    integration_health_history: ['sentry', 'slack'].map((kind) => ({ project_id: P, kind, checked_at: MONTH_AGO })),
    reports: over.reports ?? [],
    webhook_audit_log: over.audit ?? [],
    byok_keys: [], project_repos: [], gate_runs: [], gate_findings: [],
  })
  const res = await runRadarPass(db as never, { nowMs: NOW, githubFacts: async () => null })
  expect(res.failed).toEqual([])
  return db.table('gate_findings').map((f) => `${f.rule_id}:${f.severity}`)
}
const report = (intake: string) => ({ id: intake, project_id: P, 'custom_metadata->>source': 'sentry_webhook', 'custom_metadata->>intake': intake, custom_metadata: { source: 'sentry_webhook', intake } })

describe('webhook_never_delivered evidence', () => {
  it('a Sentry event filed here from another address counts as arrived', async () => {
    expect(await rules({ reports: [report('webhook')] })).toEqual([])
  })

  it('no delivery, or only reports Mushi fetched itself: still a finding', async () => {
    expect(await rules({})).toEqual(['webhook_never_delivered:warn'])
    expect(await rules({ reports: [report('poll'), report('import')] })).toEqual(['webhook_never_delivered:warn'])
  })

  it('a quiet Slack is fine; one whose signature fails is not', async () => {
    const settings = { sentry_webhook_secret: null, slack_team_id: 'T1' }
    expect(await rules({ settings })).toEqual([])
    expect(await rules({ settings, audit: [{ id: 'a', project_id: P, webhook_source: 'slack', outcome: 'rejected_signature' }] })).toEqual(['webhook_never_delivered:error'])
  })
})
