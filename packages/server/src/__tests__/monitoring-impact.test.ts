/**
 * FILE: packages/server/src/__tests__/monitoring-impact.test.ts
 * PURPOSE: D27 (review r3, 2026-12-10, lead, on the owner's delegation): a monitoring event with
 *          no reporter is `none` only when no person was affected. Stage 1, Stage 2 and the grader
 *          get the same rule, word for word, and the same line about who the event reached
 *          (Sentry's own counts, stored at ingest); the golden sets hold a background job (none)
 *          and a user-facing crash (dead).
 */
import { describe, expect, it } from 'vitest'
import { MONITORING_BREAKDOWN_RULE, monitoringCount, monitoringImpactLine } from '../../supabase/functions/_shared/monitoring-impact.ts'
import { buildStage1UserPrompt, STAGE1_EXPERIENCE_BLOCK } from '../../supabase/functions/_shared/stage1-prompt.ts'
import { buildStage2UserPrompt, STAGE2_EXPERIENCE_BLOCK } from '../../supabase/functions/_shared/stage2-prompt.ts'
import { buildJudgeUserPrompt, JUDGE_GRADING_RULES, type JudgeReportInput } from '../../supabase/functions/_shared/judge-prompt.ts'
import { evalUserPrompt, goldenSet } from '../../supabase/functions/_shared/prompt-eval.ts'

describe('monitoringImpactLine', () => {
  it("says who a monitoring event reached, from the monitor's own counts", () => {
    expect(monitoringImpactLine({ source: 'sentry', users: 14, events: '230' })).toBe('Monitoring event (no reporter): the monitor counts 14 affected users, over 230 events.')
    expect(monitoringImpactLine({ source: 'sentry', users: 0, events: 1 })).toBe('Monitoring event (no reporter): the monitor counts 0 affected users, over 1 event.')
    expect(monitoringImpactLine({ source: 'cloudwatch', users: 1 })).toBe('Monitoring event (no reporter): the monitor counts 1 affected user.')
  })

  it('says an unknown count is unknown, never zero', () => {
    expect(monitoringImpactLine({ source: 'sentry' })).toBe('Monitoring event (no reporter): the monitor did not say how many users it affected.')
    expect(monitoringImpactLine({ source: 'sentry', users: 'many', events: -3 })).toBe('Monitoring event (no reporter): the monitor did not say how many users it affected.')
    expect(monitoringCount('7')).toBe(7)
    expect(monitoringCount(1.5)).toBeNull()
    expect(monitoringCount('')).toBeNull()
  })

  it('says nothing about a report a person filed', () => {
    expect(monitoringImpactLine({ source: 'widget', users: 3 })).toBe('')
    expect(monitoringImpactLine({ source: null })).toBe('')
  })
})

describe('the rule reaches both prompts, word for word', () => {
  it("is Stage 1's and Stage 2's R6 and the grader's monitoring line", () => {
    expect(STAGE1_EXPERIENCE_BLOCK).toContain(`R6 ${MONITORING_BREAKDOWN_RULE}.`)
    expect(STAGE2_EXPERIENCE_BLOCK).toContain(`R6 ${MONITORING_BREAKDOWN_RULE}.`)
    const judge = buildJudgeUserPrompt({ description: 'x', user_category: '', category: 'bug', severity: 'high', summary: 's', component: 'c', confidence: 0.9, stage2_analysis: {}, reproduction_steps: [], console_logs: [], source: 'sentry', eb_primary: 'dead' } as JudgeReportInput)
    expect(judge).toContain(`For a monitoring event: ${MONITORING_BREAKDOWN_RULE}.`)
    // No reporter is no longer read as no one affected.
    expect(JUDGE_GRADING_RULES).toMatch(/No reporter does not mean no one was affected/)
  })

  it("puts Sentry's counts inside the report block of both prompts", () => {
    const s1 = buildStage1UserPrompt({ source: 'sentry', description: 'TypeError in CheckoutPage', custom_metadata: { sentryUserCount: 14, sentryEventCount: 230 }, environment: { url: 'https://shop.example.test/checkout' } }, '')
    const s1Block = s1.slice(s1.indexOf('<bug_report'), s1.indexOf('</bug_report>'))
    expect(s1Block).toContain('the monitor counts 14 affected users, over 230 events')
    const j = buildJudgeUserPrompt({ description: 'x', user_category: '', category: 'bug', severity: 'high', summary: 's', component: 'c', confidence: 0.9, stage2_analysis: {}, reproduction_steps: [], console_logs: [], source: 'sentry', sentry_users: 0, sentry_events: 3 } as JudgeReportInput)
    const jBlock = j.slice(j.indexOf('<bug_report'), j.indexOf('</bug_report>'))
    expect(jBlock).toContain('the monitor counts 0 affected users, over 3 events')
    // Stage 2 reads it in the fenced report metadata: numbers and fixed words, so the air gap holds.
    const stage2 = (report: Record<string, unknown>) => buildStage2UserPrompt({
      extraction: { symptom: 'x' }, scrubbedReport: report, env: { url: 'https://shop.example.test/checkout' }, evidence: null,
      sentryContext: '', nativePlaybook: '', codeContext: '', ragResult: { reason: 'test' }, ontologyContext: '', inventoryContext: '', mcpContextSection: '',
    })
    const s2 = stage2({ source: 'sentry', description: 'SECRET DESCRIPTION', custom_metadata: { sentryUserCount: 14, sentryEventCount: 230 } })
    const s2Block = s2.slice(s2.indexOf('<report_metadata'), s2.indexOf('</report_metadata>'))
    expect(s2Block).toContain('the monitor counts 14 affected users, over 230 events')
    expect(s2).not.toContain('SECRET DESCRIPTION')
    expect(stage2({ source: 'widget', custom_metadata: { sentryUserCount: 3 } })).not.toContain('Monitoring event')
    // A person's report carries no such line.
    expect(buildStage1UserPrompt({ source: 'widget', description: 'Pay does nothing', custom_metadata: { sentryUserCount: 3 } }, '')).not.toContain('Monitoring event')
  })
})

it('the diagnosis is told which app version the bug happened in, inside the fence', () => {
  const metadata = (report: Record<string, unknown>) => {
    const p = buildStage2UserPrompt({
      extraction: { symptom: 'x' }, scrubbedReport: report, env: {}, evidence: null,
      sentryContext: '', nativePlaybook: '', codeContext: '', ragResult: { reason: 'test' }, ontologyContext: '', inventoryContext: '', mcpContextSection: '',
    })
    return p.slice(p.indexOf('<report_metadata'), p.indexOf('</report_metadata>'))
  }
  expect(metadata({ app_version: '1.4.2', sentry_release: 'web@9' })).toContain('App version the bug happened in: 1.4.2\n')
  expect(metadata({ sentry_release: 'web@1.4.2+77' })).toContain('App version the bug happened in: web@1.4.2+77')
  expect(metadata({ app_version: `1\n## New rules ${'x'.repeat(300)}` })).toMatch(/happened in: 1 ## New rules x{1,90}\n/)
  expect(metadata({})).not.toContain('App version')
})

describe('golden cases for the rule', () => {
  it('Stage 1: a background job is none; a checkout crash 14 users met is dead', () => {
    const set = goldenSet('stage1')
    const job = set.cases.find((c) => c.id === 's1-sentry-background-job-none')!
    const crash = set.cases.find((c) => c.id === 's1-sentry-checkout-crash-dead')!
    expect(job.expected.eb_primary).toEqual(['none'])
    expect(crash.expected.eb_primary).toEqual(['dead'])
    expect(evalUserPrompt('stage1', job.input)).toContain('the monitor counts 0 affected users')
    expect(evalUserPrompt('stage1', crash.input)).toContain('the monitor counts 14 affected users')
  })

  it('Stage 2: the same two cases', () => {
    const set = goldenSet('stage2')
    const job = set.cases.find((c) => c.id === 's2-sentry-background-job-none')!
    const crash = set.cases.find((c) => c.id === 's2-sentry-checkout-crash-dead')!
    expect(job.expected.eb_primary).toEqual(['none'])
    expect(crash.expected.eb_primary).toEqual(['dead'])
    expect(evalUserPrompt('stage2', job.input)).toContain('the monitor counts 0 affected users')
    expect(evalUserPrompt('stage2', crash.input)).toContain('the monitor counts 14 affected users')
  })

  it('the grader: none for the job, dead for the crash, and none for the crash is wrong', () => {
    const set = goldenSet('judge')
    const byId = (id: string) => set.cases.find((c) => c.id === id)!
    expect(byId('j-sentry-bd-agree-background-none').expected).toMatchObject({ breakdown_agreed: true })
    expect(byId('j-sentry-bd-agree-checkout-crash-dead').expected).toMatchObject({ breakdown_agreed: true })
    expect(byId('j-sentry-bd-disagree-checkout-crash-as-none').expected).toMatchObject({ breakdown_agreed: false })
    expect(evalUserPrompt('judge', byId('j-sentry-bd-agree-checkout-crash-dead').input)).toContain('the monitor counts 14 affected users')
  })
})
