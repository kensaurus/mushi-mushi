/**
 * One function says where a bug is, for the list and for the bug itself (ADR 0169).
 */
import { describe, expect, it } from 'vitest'
import { ageStep, auditPlace, bugLook, causeOf, type BugLookInput } from './bugLook'
import type { BugState } from './bugState'

const state = (name: BugState['state'], label = ''): Pick<BugState, 'state' | 'label'> => ({ state: name, label })
const waiting = (over: Partial<BugLookInput>): BugLookInput => ({ status: 'classified', bug_state: state('diagnosed', 'Diagnosed'), ...over })

describe('causeOf', () => {
  it('says the same for the list row and for the bug itself', () => {
    for (const [confidence, word] of [[0.55, 'weak'], [0.69, 'weak'], [0.7, 'likely'], [0.84, 'likely'], [null, 'likely']] as const) {
      const listed = { confidence, stage2_model: 'some-model', stage2_category: 'bug', stage2_confidence: confidence }
      const opened = { confidence, stage2_analysis: { rootCause: 'The key is read before it is set.' } }
      expect(causeOf(listed), `list ${confidence}`).toBe(word)
      expect(causeOf(opened), `bug ${confidence}`).toBe(word)
    }
  })

  it('never takes a sure first read for a cause', () => {
    expect(causeOf({ source: 'sentry', confidence: 0.94 })).toBe('none')
    expect(causeOf({ source: 'widget', confidence: 0.94, stage2_analysis: null, stage2_model: null, stage2_confidence: null })).toBe('none')
  })

  it('knows the checks that name their own cause, until a model has read the bug', () => {
    for (const source of ['library_modernizer', 'security_check', 'security_advisory']) expect(causeOf({ source })).toBe('check')
    for (const source of ['ux_scorecard', 'site_watch', 'sentry', 'widget', null]) expect(causeOf({ source })).toBe('none')
    expect(causeOf({ source: 'security_check', stage2_analysis: {}, confidence: 0.9 })).toBe('likely')
  })
})

describe('an audit finding', () => {
  const said = 'Reset deletes the chat\nWhere: app/chat/_components/chat-content.tsx:575\nThe code there: x\nFix: Remount it.'
  it('names its cause, however it was filed', () => {
    expect(causeOf({ source: 'code_audit' })).toBe('check')
    // The older loop filed through the widget: the list row says so in its metadata source, the bug in custom_metadata.
    expect(causeOf({ source: 'widget', metadata_source: 'audit-loop-2026-10-26' })).toBe('check')
    expect(causeOf({ source: 'widget', custom_metadata: { source: 'audit-loop-2026-10-26' } })).toBe('check')
    expect(causeOf({ source: 'code_audit', stage2_analysis: {}, confidence: 0.4 })).toBe('weak')
  })

  it('gives the file and line it names, else the stored file, and nothing for a person who writes "Where:"', () => {
    expect(auditPlace({ source: 'code_audit', description: said, custom_metadata: { file: 'app/chat/_components/chat-content.tsx' } })).toBe('app/chat/_components/chat-content.tsx:575')
    expect(auditPlace({ source: 'code_audit', description: 'No place', custom_metadata: { file: 'app/a.tsx' } })).toBe('app/a.tsx')
    expect(auditPlace({ source: 'code_audit', description: null })).toBeNull()
    expect(auditPlace({ source: 'widget', description: said })).toBeNull()
  })
})

describe('bugLook', () => {
  it('tells a waiting bug by its cause', () => {
    expect(bugLook(waiting({})).word).toBe('No cause yet')
    expect(bugLook(waiting({ stage2_model: 'm', confidence: 0.55 })).word).toBe('Weak clue')
    expect(bugLook(waiting({ stage2_model: 'm', confidence: 0.8 })).word).toBe('Likely cause')
    expect(bugLook(waiting({ source: 'library_modernizer' })).word).toBe('From a check')
  })

  it("puts the server's state before the cause, and marks the moves that are yours", () => {
    const read = { stage2_model: 'm', confidence: 0.55 }
    const look = (s: BugState['state'], label?: string, status = 'classified') => bugLook({ ...read, status, bug_state: state(s, label) })
    expect(look('needs_you')).toEqual({ place: 'you', word: 'Your call', mine: true })
    expect(look('ready_to_review')).toEqual({ place: 'review', word: 'Fix to review', mine: true })
    expect(look('fix_failed').mine).toBe(true)
    expect(look('drafting', 'Changing')).toEqual({ place: 'fixing', word: 'Being fixed', mine: false })
    expect(look('new').word).toBe('New')
  })

  it('says Live only for a fix the server saw live, and Confirmed only where the server does', () => {
    const done = (s: BugState['state'], label: string, status = 'fixed') => bugLook({ status, bug_state: state(s, label) }).word
    expect(done('merged', 'Merged')).toBe('Merged')
    expect(done('merged', 'Shipped')).toBe('Shipped')
    expect(done('live', 'Live')).toBe('Live')
    expect(done('merged', 'Confirmed', 'verified')).toBe('Confirmed')
    expect(done('closed', 'Closed')).toBe('Closed')
    expect(done('closed', 'Closed', 'dismissed')).toBe('Dismissed')
  })

  it('reads the stored status where an older server sends no state', () => {
    expect(bugLook({ status: 'fixing' }).place).toBe('fixing')
    expect(bugLook({ status: 'verified' }).place).toBe('confirmed')
    expect(bugLook({ status: 'dismissed' }).word).toBe('Dismissed')
    expect(bugLook({ status: 'triaged' }).word).toBe('No cause yet')
    expect(bugLook({ status: 'constructor' }).word).toBe('No cause yet')
  })
})

describe('ageStep', () => {
  const now = Date.parse('2026-12-28T12:00:00Z')
  it('steps at a day, a week and a month', () => {
    const at = (days: number) => ageStep(new Date(now - days * 86_400_000).toISOString(), now)
    expect([0, 0.9, 1, 6.9, 7, 29, 30, 400].map(at)).toEqual([1, 1, 2, 2, 3, 3, 4, 4])
  })
  it('draws nothing for a date it cannot read', () => {
    for (const none of [null, undefined, '', 'soon']) expect(ageStep(none, now)).toBeNull()
  })
})
