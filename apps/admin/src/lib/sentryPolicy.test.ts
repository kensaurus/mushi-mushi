import { describe, expect, it } from 'vitest'
import { filteredReasonLabel, formFromPolicy, policyBody, splitList, type SentryPolicy } from './sentryPolicy'

const POLICY: SentryPolicy = {
  verdictComments: true,
  archiveNotActionable: true,
  assignee: null,
  webVitalsAsSignals: true,
  titlePatterns: ['Failed to download from', 'Gateway Timeout'],
  minLevel: null,
  minEvents: 3,
  minUsers: null,
  environments: [],
}

describe('Sentry intake form', () => {
  it('round-trips the server settings through the form', () => {
    const form = formFromPolicy(POLICY)
    expect(form.titlePatterns).toBe('Failed to download from, Gateway Timeout')
    expect(form.minEvents).toBe('3')
    expect(form.minUsers).toBe('')
    expect(policyBody(form)).toEqual({ ...POLICY, assignee: null })
  })

  it('empty optional fields clear the setting; lists split on commas and lines', () => {
    const body = policyBody({ ...formFromPolicy(POLICY), minEvents: ' ', minLevel: '', assignee: '  ', environments: 'production,\n staging, production' })
    expect(body).toMatchObject({ minEvents: null, minLevel: null, assignee: null, environments: ['production', 'staging'] })
    expect(splitList(' , ,')).toEqual([])
  })

  it('says in plain words what intake left out', () => {
    expect(filteredReasonLabel('other_project_dropped')).toMatch(/no app here owns/)
    expect(filteredReasonLabel('signal_web_vital')).toMatch(/Trouble nobody reported/)
    expect(filteredReasonLabel('something_new')).toBe('something new')
  })
})
