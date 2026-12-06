import { describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/supabase', () => ({ apiFetchMutate: async () => ({ ok: true }) }))
vi.mock('../../lib/env', () => ({ RESOLVED_EXTERNAL_API_URL: 'https://proj.supabase.co/functions/v1/api' }))

const { slackBotStatus } = await import('./SlackBotCard')
const { opsKeySnippets } = await import('./OpsKeyRow')
const { rulesSummary } = await import('./OpsAlertRules')

const base = {
  enabled: true,
  teamId: 'T0TEAM',
  botUserId: 'U0BOT',
  botToken: true,
  signingSecret: true,
  webhooks: { payments: false, releases: false, alerts: false },
  channels: { payments: 'C1', releases: 'C2', alerts: null },
  command: '/kensaurus',
  iconBaseUrl: null,
  updatedAt: null,
  requestUrls: null,
  canEdit: true,
}

describe('Slack bot status', () => {
  it('says what is missing, with a shape', () => {
    // Scorecard 2026-12-02: "On · 3 of 3 channels" beside the app's "Not connected" bug alerts read as one Slack.
    expect(slackBotStatus(base)).toEqual({ glyph: '●', label: 'On for every app · 2 of 3 team channels', tone: 'ok' })
    expect(slackBotStatus({ ...base, botToken: false })).toMatchObject({ glyph: '○', label: 'Not connected' })
    expect(slackBotStatus({ ...base, signingSecret: false })).toMatchObject({ glyph: '▲', tone: 'warn' })
    expect(slackBotStatus({ ...base, channels: { payments: null, releases: null, alerts: null } })).toMatchObject({ label: 'Needs at least one channel' })
    expect(slackBotStatus({ ...base, enabled: false })).toMatchObject({ label: 'Saved, switched off' })
  })
})

describe('ops key snippets', () => {
  it('fill in the key and the API URL for a Supabase secret, a GitHub secret and one test event', () => {
    const s = opsKeySnippets('mushi_k', 'https://api.test/functions/v1/api')
    expect(s.map((x) => x.label)).toEqual(['Supabase Edge Function secrets', 'GitHub Actions secrets', 'Send one event (from your server)'])
    expect(s[0].text).toBe('supabase secrets set MUSHI_OPS_KEY=mushi_k MUSHI_API_URL=https://api.test/functions/v1/api')
    expect(s[1].text).toContain('gh secret set MUSHI_OPS_KEY --body "mushi_k"')
    expect(s[2].text).toContain('$MUSHI_API_URL/v1/ops/events')
  })
})

describe('alert rules summary (ADR 0120)', () => {
  const rules = {
    available: true,
    releaseMode: 'daily' as const,
    warnDelivery: 'digest' as const,
    digestHour: 9,
    timezone: 'Asia/Tokyo',
    quietStartHour: null,
    quietEndHour: null,
    escalateAfterMin: null,
    escalateTo: null,
    reopenWindowMin: 360,
  }
  it('says in one line what reaches Slack and when', () => {
    expect(rulesSummary(rules)).toBe(
      'one release message per app per day · warnings in a digest at 09:00 · no escalation · an alert back within 6 hours of resolving reopens its message (Asia/Tokyo)',
    )
    expect(rulesSummary({ ...rules, releaseMode: 'each', warnDelivery: 'post', quietStartHour: 22, quietEndHour: 7, escalateAfterMin: 30, reopenWindowMin: 0 })).toBe(
      'one message per release · warnings posted at once · quiet 22:00–07:00 · unacknowledged urgent alerts escalate to @here after 30 min · an alert that comes back is a new message (Asia/Tokyo)',
    )
    expect(rulesSummary({ ...rules, escalateAfterMin: 15, escalateTo: 'channel' })).toContain('escalate to @channel after 15 min')
    expect(rulesSummary({ ...rules, escalateAfterMin: 15, escalateTo: 'U0123ABCD' })).toContain('escalate to a person after 15 min')
    expect(rulesSummary({ ...rules, reopenWindowMin: 90 })).toContain('within 90 min of resolving')
  })
})
