import { describe, expect, it } from 'vitest'
import { voiceSteps } from './voiceSteps'
import type { VoiceSession } from './voiceIntake'

const NOW = Date.parse('2026-12-25T12:00:00Z')
const later = '2026-12-25T12:05:00Z'
const session = (over: Partial<VoiceSession>): VoiceSession => ({ id: 's1', status: 'confirmed', transcript: 'The pay button is dead', action: 'open_draft_pr', report_id: 'r1', ...over })
const said = (over: Partial<VoiceSession>) => voiceSteps(session(over), NOW).map((s) => `${s.label}: ${s.word ?? s.status}`)

describe('voiceSteps', () => {
  it('a plain bug report is done with its report: nobody is asked and no fix is started', () => {
    expect(said({ action: 'create_report' })).toEqual(['Heard: passed', 'Report: passed'])
  })
  it('a request for a fix waits for your yes, and then for the draft', () => {
    expect(said({ status: 'awaiting_confirm', expires_at: later })).toEqual(['Heard: passed', 'Report: passed', 'Your yes: Waits for you', 'Draft fix: Not reached'])
    expect(said({ status: 'dispatched' })).toEqual(['Heard: passed', 'Report: passed', 'Your yes: passed', 'Draft fix: running'])
    expect(said({ status: 'notified', pr_url: 'https://github.test/pr/1' }).at(-1)).toBe('Draft fix: passed')
  })
  it('a fix that ended with no link is not drawn as done', () => {
    expect(said({ status: 'notified' }).at(-1)).toBe('Draft fix: Ended without a link')
    expect(said({ status: 'failed', confirmed_at: '2026-12-25T11:00:00Z' }).at(-1)).toBe('Draft fix: failed')
  })
  it('says where it stopped: too late, no, refused, nothing heard', () => {
    expect(said({ status: 'awaiting_confirm', expires_at: '2026-12-25T11:59:00Z' })[2]).toBe('Your yes: Too late')
    expect(said({ status: 'cancelled' })[2]).toBe('Your yes: You said no')
    expect(said({ status: 'refused', action: 'unknown', report_id: null })).toEqual(['Heard: passed', 'Report: Refused'])
    expect(said({ status: 'failed', transcript: null, action: null, report_id: null })).toEqual(['Heard: failed', 'Report: Not reached'])
  })
})
