/**
 * The bug page's evidence, one line per claim (P1-C, owner review 2026-12-09): what happened, how
 * it broke, and is it fixed, each with its own words per state. "Fixed" never shows (ADR 0139).
 */
import { describe, expect, it } from 'vitest'
import { evidenceClaims, type ClaimsReport } from './evidenceClaims'
import { FIXED_CLAIM } from './doneWords'

const PERSON: ClaimsReport = { source: 'widget', description: 'the total is wrong' }
const line = (r: ClaimsReport, id: 'happened' | 'broke' | 'fixed') => evidenceClaims(r).find((c) => c.id === id)!

describe('evidenceClaims', () => {
  it('always gives the three claims in reading order', () => {
    expect(evidenceClaims(PERSON).map((c) => [c.id, c.label])).toEqual([
      ['happened', 'What happened'],
      ['broke', 'How it broke'],
      ['fixed', 'Is it fixed'],
    ])
  })

  describe('What happened', () => {
    it('counts the kinds of sign, never held down by a first read', () => {
      expect(line({ ...PERSON, experience: { source: 'stage1' } }, 'happened').text).toBe('One sign')
      const both = { ...PERSON, screenshot_path: 'shots/1.png', experience: { source: 'stage1', grade: { level: 'E1' } } }
      expect(line(both, 'happened')).toMatchObject({ text: 'Two kinds of evidence agree', provisional: false })
      expect(line(both, 'happened').hint).toMatch(/reproduces/)
    })

    it('a guess (no sign) is unsettled; a stored reproduction is not, and shows no hint', () => {
      expect(line({ source: 'code_audit' }, 'happened')).toMatchObject({ text: 'Guess', provisional: true })
      expect(line({ ...PERSON, experience: { grade: { level: 'E3', signs: ['symbol'] } } }, 'happened')).toMatchObject({ text: 'Reproduced', provisional: false, hint: null })
    })

    it('a live fix is not a reproduction: the line counts the signs', () => {
      expect(line({ ...PERSON, status: 'verified', experience: { grade: { level: 'E4', signs: [] } } }, 'happened').text).toBe('One sign')
    })
  })

  describe('How it broke', () => {
    it('a first read is provisional, and says when the diagnosis ran without checking it', () => {
      expect(line({ ...PERSON, experience: { source: 'stage1' } }, 'broke')).toMatchObject({ text: 'First read, not checked yet', provisional: true })
      expect(line({ ...PERSON, stage2_model: 'm', experience: { source: 'stage1' } }, 'broke')).toMatchObject({
        text: 'First read; the diagnosis did not check it',
        provisional: true,
      })
    })

    it('names who else set it', () => {
      const by = (source: string) => line({ ...PERSON, experience: { source } }, 'broke')
      expect(by('stage2')).toMatchObject({ text: 'Checked by the diagnosis', provisional: false })
      expect(by('person').text).toBe("A person's call")
      expect(by('reporter').text).toBe("The reporter's choice")
      expect(by('signal_rule').text).toBe('Set by a fixed rule')
      expect(by('check_rule').text).toBe('Set by a fixed rule')
      expect(line(PERSON, 'broke').text).toBe('Who named it is not recorded')
    })
  })

  describe('Is it fixed', () => {
    const fixed = (r: Partial<ClaimsReport>) => line({ ...PERSON, ...r }, 'fixed')

    it('Confirmed only at E4, naming who proved it', () => {
      expect(fixed({ live_confirmation: { by: 'person', at: null } }).text).toBe('Confirmed: a person said it works')
      expect(fixed({ live_confirmation: { by: 'check', at: null } }).text).toBe('Confirmed: its check passed again')
      expect(fixed({ live_confirmation: { by: 'acceptance', at: null } }).text).toBe('Confirmed: its acceptance check passed live')
      expect(fixed({ live_confirmation: { by: 'signal', at: null } }).text).toBe('Confirmed: the error has not come back for 3 days')
      expect(fixed({ status: 'verified' })).toMatchObject({ text: 'Confirmed', provisional: false })
    })

    it('below E4: live or merged but not confirmed, a fix on the way, failed, closed', () => {
      expect(fixed({ status: 'fixed', bug_state: { state: 'live' } })).toMatchObject({ text: 'Live, not confirmed yet', provisional: true })
      expect(fixed({ bug_state: { state: 'merged' } })).toMatchObject({ text: 'Merged, not live yet', provisional: true })
      // No deploy is waited for: it says why there is no date, never "yet".
      expect(fixed({ bug_state: { state: 'merged', no_go_live: 'not_recorded' } }).text).toBe('Merged, go-live date not recorded')
      expect(fixed({ bug_state: { state: 'merged', label: 'Shipped', no_go_live: 'gave_up' } }).text).toBe('Shipped, no deploy seen with it')
      expect(fixed({ bug_state: { state: 'merged', no_go_live: 'no_site' } }).text).toBe('Merged, and done: no live site')
      expect(fixed({ bug_state: { state: 'drafting' } }).text).toBe('A fix is on the way')
      expect(fixed({ bug_state: { state: 'ready_to_review' } }).text).toBe('A fix waits for review')
      expect(fixed({ bug_state: { state: 'fix_failed' } }).text).toBe('The last fix failed')
      expect(fixed({ status: 'resolved', bug_state: { state: 'closed' } })).toMatchObject({ text: 'Closed, not confirmed', provisional: true })
      expect(fixed({ status: 'dismissed', bug_state: { state: 'closed' } })).toMatchObject({ text: 'Dismissed', provisional: false })
      expect(fixed({ bug_state: { state: 'new' } }).text).toBe('No fix yet')
    })

    it('an open fix PR that waits for you is never "No fix yet" (r8 walk #27, report 17d139cb)', () => {
      // The live row: status classified, needs_you with "Open PR #1442" as its action.
      const waiting = fixed({ status: 'classified', bug_state: { state: 'needs_you', action: { kind: 'review_pr' } } })
      expect(waiting.text).toBe('A fix waits for your decision')
      // needs_you with no PR (read the evidence) still has no fix.
      expect(fixed({ status: 'classified', bug_state: { state: 'needs_you', action: { kind: 'triage' } } }).text).toBe('No fix yet')
    })

    it('without bug_state (an older API), the status says as much as it can', () => {
      expect(fixed({ status: 'fixed' }).text).toBe('Live, not confirmed yet')
      expect(fixed({ status: 'fixing' }).text).toBe('A fix is on the way')
      expect(fixed({ status: 'classified' }).text).toBe('No fix yet')
    })

    it('never claims fixed (ADR 0139)', () => {
      const states = ['new', 'diagnosed', 'needs_you', 'drafting', 'ready_to_review', 'fix_failed', 'merged', 'live', 'closed'] as const
      for (const state of states) for (const status of ['classified', 'fixed', 'dismissed']) {
        expect(fixed({ status, bug_state: { state } }).text).not.toMatch(FIXED_CLAIM)
      }
    })
  })
})
