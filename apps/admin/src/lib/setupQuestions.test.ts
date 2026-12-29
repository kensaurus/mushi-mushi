/** The five fixed questions of Set up (ADR 0170): what each answer asks for, and what never leaves the browser. */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  SETUP_QUESTIONS, nextQuestion, ownAnswer, ownText, setupAfter, setupChanges, setupSays, setupSuggestion, skipAnswer,
  type SetupAnswers, type SetupValues,
} from './setupQuestions'

const NEW_APP: SetupValues = {
  'button.colour': 'auto', 'button.corner': 'bottom-right', 'button.theme': 'auto', 'button.label': '', 'screenshot.notice': '',
  'alerts.from': 'low', 'alerts.bug': true, 'alerts.fixStarted': true, 'alerts.fixReady': true, 'alerts.weekly': true,
}
const suggested = (now: SetupValues): SetupAnswers => Object.fromEntries(SETUP_QUESTIONS.map((q) => [q.id, setupSuggestion(q, now).answer]))
const words = (text: string) => text.split(/\s+/).filter(Boolean).length
const server = readFileSync(resolve(__dirname, '../../../../packages/server/supabase/functions/_shared/setup-settings.ts'), 'utf8')

describe('the questions', () => {
  it('are five, each with a suggestion that says why, in short sentences', () => {
    expect(SETUP_QUESTIONS.map((q) => q.tab)).toEqual(['Words', 'Colour', 'Corner', 'Picture', 'Alerts'])
    for (const q of SETUP_QUESTIONS) {
      expect(setupSuggestion(q, NEW_APP).reason).toBe(q.reason)
      for (const text of [q.title, q.help, q.reason, ...q.choices.map((c) => c.label)]) expect(words(text), text).toBeLessThanOrEqual(18)
    }
  })

  it('set only what the server lets a plan set, within its limits', () => {
    for (const q of SETUP_QUESTIONS) {
      for (const [id, value] of q.choices.flatMap((c) => Object.entries(c.set))) {
        const max = id === 'button.label' ? 24 : 200
        expect(server, id).toContain(`'${id}'`)
        if (typeof value === 'string') expect(value.length).toBeLessThanOrEqual(max)
      }
      if (q.own?.type === 'text') expect(server).toMatch(new RegExp(`id: '${q.own.set.replace('.', '\\.')}'[^}]*max: ${q.own.max}`))
    }
  })

  it('never ask for "same as the page": the widget reads a page without a background as dark', () => {
    expect(SETUP_QUESTIONS.flatMap((q) => q.choices.map((c) => c.set['button.theme']))).not.toContain('inherit')
  })
})

describe('what a plan asks for', () => {
  it('a new app that takes every suggestion changes the words and two alerts, nothing else', () => {
    expect(setupChanges(NEW_APP, suggested(NEW_APP))).toEqual([
      { set: 'button.label', to: 'Report a problem', why: 'Your answer: Report a problem' },
      { set: 'alerts.from', to: 'high', why: 'Your answer: Serious bugs, and fixes to read' },
      { set: 'alerts.fixStarted', to: false, why: 'Your answer: Serious bugs, and fixes to read' },
    ])
  })

  it('what somebody set before is suggested as it is, so taking every suggestion changes nothing there', () => {
    const now = { ...NEW_APP, 'button.label': 'Help', 'button.theme': 'inherit', 'button.corner': 'top-left', 'screenshot.notice': false, 'alerts.weekly': false }
    expect(setupSuggestion(SETUP_QUESTIONS[0]!, now)).toMatchObject({ label: 'Keep it: \u201cHelp\u201d', reason: 'You set this before.' })
    expect(setupChanges(now, suggested(now))).toEqual([])
  })

  it('a skipped question, and an answer that is so today, ask for nothing', () => {
    const answers: SetupAnswers = { words: skipAnswer, corner: { pick: 'bottom-right' }, colour: { pick: 'app' }, picture: skipAnswer, alerts: { pick: 'every' } }
    expect(nextQuestion(answers)).toBeNull()
    expect(setupChanges(NEW_APP, answers)).toEqual([])
    expect(setupAfter(NEW_APP, answers)).toEqual(NEW_APP)
  })

  it('takes their own words and colour, tidied as the server tidies them', () => {
    const [q, colour] = [SETUP_QUESTIONS[0]!, SETUP_QUESTIONS[1]!]
    expect(ownText(q, '  Tell   us ')).toBe('Tell us')
    expect(ownText(q, '   ')).toBeNull()
    expect(ownText(q, 'x'.repeat(25))).toBeNull()
    // mushi-mushi-allowlist: a person's own colour under test, not a UI colour.
    expect(ownText(colour, '#2B57C9')).toBe('#2b57c9')
    expect(ownText(colour, 'red')).toBeNull()
    expect(setupChanges(NEW_APP, { colour: ownAnswer('#2b57c9') })).toEqual([{ set: 'button.colour', to: '#2b57c9', why: 'Your answer: My own colour' }]) // mushi-mushi-allowlist: a person's own colour
  })
})

it.each([
  [{}, 'every bug'],
  [{ 'alerts.from': 'high' }, 'serious bugs'],
  [{ 'alerts.bug': false }, 'only fixes'],
  [{ 'alerts.bug': false, 'alerts.fixStarted': false, 'alerts.fixReady': false }, 'weekly summary'],
  [{ 'alerts.bug': false, 'alerts.fixStarted': false, 'alerts.fixReady': false, 'alerts.weekly': false }, 'no messages'],
])('says the alerts in words: %j', (over, says) => {
  expect(setupSays('alerts', { ...NEW_APP, ...over })).toBe(says)
})
