/**
 * FILE: apps/admin/src/lib/setupQuestions.ts
 * PURPOSE: The five fixed questions of Set up (ADR 0170, amended 2026-12-29), for a person who sets the
 *          app up without an agent's help. No AI: each answer is a fixed list of settings. The answers
 *          become one plan, sent the same way an agent sends one, so nothing changes until the press.
 *
 * What a question may set, and its limits, are the server's (_shared/setup-settings.ts).
 */

import { parseAccentColour } from './widgetAccent'
import type { SetupValue } from './setupPlan'

export type SetupValues = Record<string, SetupValue>
export type QuestionId = 'words' | 'colour' | 'corner' | 'picture' | 'alerts'

export interface SetupChoice {
  id: string
  label: string
  set: SetupValues
}

export interface SetupQuestion {
  id: QuestionId
  /** One word, for the row of steps. */
  tab: string
  title: string
  help: string
  /** The first one is the suggestion when nothing was set before. */
  choices: readonly SetupChoice[]
  reason: string
  /** Their own words or colour; `set` is the one setting it fills. */
  own: { label: string; set: string; type: 'text' | 'colour'; max?: number; field: string } | null
}

/** A setting nobody touched. A question whose settings all stand like this gets the suggestion above. */
const DEFAULTS: SetupValues = {
  'button.label': '',
  'button.colour': 'auto',
  'button.theme': 'auto',
  'button.corner': 'bottom-right',
  'screenshot.notice': '',
  'alerts.from': 'low',
  'alerts.bug': true,
  'alerts.fixStarted': true,
  'alerts.fixReady': true,
  'alerts.weekly': true,
}

const SETS: Record<QuestionId, readonly string[]> = {
  words: ['button.label'],
  colour: ['button.colour', 'button.theme'],
  corner: ['button.corner'],
  picture: ['screenshot.notice'],
  alerts: ['alerts.from', 'alerts.bug', 'alerts.fixStarted', 'alerts.fixReady', 'alerts.weekly'],
}

const alerts = (from: string, bug: boolean, fixStarted: boolean, fixReady: boolean, weekly: boolean): SetupValues => ({
  'alerts.from': from, 'alerts.bug': bug, 'alerts.fixStarted': fixStarted, 'alerts.fixReady': fixReady, 'alerts.weekly': weekly,
})

export const SETUP_QUESTIONS: readonly SetupQuestion[] = [
  {
    id: 'words', tab: 'Words', title: 'What should the button say?',
    help: 'People in your app press it when something breaks.',
    reason: 'It says what a press does.',
    choices: [
      { id: 'report', label: 'Report a problem', set: { 'button.label': 'Report a problem' } },
      { id: 'feedback', label: 'Feedback', set: { 'button.label': 'Feedback' } },
      { id: 'help', label: 'Need help?', set: { 'button.label': 'Need help?' } },
      { id: 'bug', label: 'Only the bug', set: { 'button.label': '' } },
    ],
    own: { label: 'My own words', set: 'button.label', type: 'text', max: 24, field: 'Words on the button' },
  },
  {
    id: 'colour', tab: 'Colour', title: 'Which colour?',
    help: 'It colours the edge of the button and the Send button.',
    // Never theme "inherit" here: on a page without a background the widget reads it as dark (widget.ts getTheme).
    reason: 'It looks for your app\u2019s colour. Light or dark follows the phone.',
    choices: [
      { id: 'app', label: 'Like your app', set: { 'button.colour': 'auto', 'button.theme': 'auto' } },
      { id: 'light', label: 'Always light', set: { 'button.theme': 'light' } },
      { id: 'dark', label: 'Always dark', set: { 'button.theme': 'dark' } },
    ],
    own: { label: 'My own colour', set: 'button.colour', type: 'colour', field: 'Colour of the button' },
  },
  {
    id: 'corner', tab: 'Corner', title: 'Which corner?',
    help: 'Is a chat button in one of them? Pick another corner.',
    reason: 'It keeps clear of a menu at the top.',
    choices: [
      { id: 'bottom-right', label: 'Bottom right', set: { 'button.corner': 'bottom-right' } },
      { id: 'bottom-left', label: 'Bottom left', set: { 'button.corner': 'bottom-left' } },
      { id: 'top-right', label: 'Top right', set: { 'button.corner': 'top-right' } },
      { id: 'top-left', label: 'Top left', set: { 'button.corner': 'top-left' } },
    ],
    own: null,
  },
  {
    id: 'picture', tab: 'Picture', title: 'Can screenshots show private things?',
    help: 'A report can carry a screenshot. People read this note before they send it.',
    reason: 'It asks people to check the picture, in their own language.',
    choices: [
      { id: 'standard', label: 'Standard note', set: { 'screenshot.notice': '' } },
      { id: 'strong', label: 'Yes: a stronger note, in English', set: { 'screenshot.notice': 'Does the picture show a name, an address or a card number? Remove it before you send.' } },
    ],
    own: { label: 'My own words', set: 'screenshot.notice', type: 'text', max: 200, field: 'Note under the screenshot' },
  },
  {
    id: 'alerts', tab: 'Alerts', title: 'Which bugs should reach you?',
    help: 'The other bugs still show in Mushi Mushi.',
    reason: 'Fewer messages, and none about small bugs.',
    choices: [
      { id: 'serious', label: 'Serious bugs, and fixes to read', set: alerts('high', true, false, true, true) },
      { id: 'every', label: 'Every bug and every fix', set: alerts('low', true, true, true, true) },
      { id: 'weekly', label: 'Only a weekly summary', set: { 'alerts.bug': false, 'alerts.fixStarted': false, 'alerts.fixReady': false, 'alerts.weekly': true } },
      { id: 'none', label: 'No messages', set: { 'alerts.bug': false, 'alerts.fixStarted': false, 'alerts.fixReady': false, 'alerts.weekly': false } },
    ],
    own: null,
  },
]

const KEEP = 'keep'
const OWN = 'own'
const SKIP = 'skip'

/** `pick`: a choice's id, "keep", "own" (with `text`) or "skip". */
export interface SetupAnswer {
  pick: string
  text?: string
}
export type SetupAnswers = Partial<Record<QuestionId, SetupAnswer>>

export interface SetupSuggestion {
  answer: SetupAnswer
  label: string
  reason: string
}

/** What was set before stays the suggestion: nobody's own choice is talked away. */
export function setupSuggestion(q: SetupQuestion, now: SetupValues): SetupSuggestion {
  const touched = SETS[q.id].some((id) => id in now && now[id] !== DEFAULTS[id])
  return touched
    ? { answer: { pick: KEEP }, label: `Keep it: ${setupSays(q.id, now)}`, reason: 'You set this before.' }
    : { answer: { pick: q.choices[0]!.id }, label: q.choices[0]!.label, reason: q.reason }
}

export const skipAnswer: SetupAnswer = { pick: SKIP }
export const ownAnswer = (text: string): SetupAnswer => ({ pick: OWN, text })

export function sameAnswer(a: SetupAnswer | undefined, b: SetupAnswer): boolean {
  return a?.pick === b.pick && (a.text ?? '') === (b.text ?? '')
}

/** What an answer sets; null when it is not an answer to this question (an old or a damaged draft). */
function valuesOf(q: SetupQuestion, answer: SetupAnswer): SetupValues | null {
  if (answer.pick === KEEP || answer.pick === SKIP) return {}
  if (answer.pick === OWN) {
    if (!q.own || typeof answer.text !== 'string') return null
    const text = q.own.type === 'colour' ? parseAccentColour(answer.text) : answer.text.replace(/\s+/g, ' ').trim()
    return text && text.length <= (q.own.max ?? 20) ? { [q.own.set]: text } : null
  }
  return q.choices.find((c) => c.id === answer.pick)?.set ?? null
}

/** Their text as it would be saved, or null when it cannot be. */
export function ownText(q: SetupQuestion, text: string): string | null {
  const value = valuesOf(q, ownAnswer(text))
  return value ? (Object.values(value)[0] as string) : null
}

/** The settings as they would be: today's, with these answers over them. */
export function setupAfter(now: SetupValues, answers: SetupAnswers): SetupValues {
  return SETUP_QUESTIONS.reduce((values, q) => ({ ...values, ...(answers[q.id] ? valuesOf(q, answers[q.id]!) : null) }), { ...now })
}

/** Only what differs from today: this is what the plan asks for. */
export function setupChanges(now: SetupValues, answers: SetupAnswers): { set: string; to: SetupValue; why: string }[] {
  return SETUP_QUESTIONS.flatMap((q) => {
    const answer = answers[q.id]
    if (!answer) return []
    const label = q.choices.find((c) => c.id === answer.pick)?.label ?? q.own?.label ?? ''
    return Object.entries(valuesOf(q, answer) ?? {})
      .filter(([id, to]) => id in now && now[id] !== to)
      .map(([set, to]) => ({ set, to, why: `Your answer: ${label}` }))
  })
}

/** The first question without an answer, or null when all five have one. */
export function nextQuestion(answers: SetupAnswers): QuestionId | null {
  return SETUP_QUESTIONS.find((q) => !answers[q.id])?.id ?? null
}

/** How a question's settings stand, in a few words for the drawing: "bottom right", "serious bugs". */
export function setupSays(id: QuestionId, v: SetupValues): string {
  switch (id) {
    case 'words':
      return v['button.label'] ? `\u201c${String(v['button.label'])}\u201d` : 'only the bug'
    case 'colour': {
      const colour = v['button.colour'] === 'auto' || !v['button.colour'] ? '' : String(v['button.colour'])
      const theme = v['button.theme'] === 'light' || v['button.theme'] === 'dark' ? `always ${v['button.theme']}` : ''
      return [colour, theme].filter(Boolean).join(', ') || 'like your app'
    }
    case 'corner':
      return String(v['button.corner'] ?? 'bottom-right').replace('-', ' ')
    case 'picture':
      return v['screenshot.notice'] === false ? 'hidden' : !v['screenshot.notice'] ? 'standard' : SETUP_QUESTIONS[3]!.choices[1]!.set['screenshot.notice'] === v['screenshot.notice'] ? 'a stronger note' : 'your own words'
    case 'alerts': {
      const fixes = v['alerts.fixStarted'] !== false || v['alerts.fixReady'] !== false
      if (v['alerts.bug'] === false) return fixes ? 'only fixes' : v['alerts.weekly'] === false ? 'no messages' : 'weekly summary'
      return { low: 'every bug', medium: 'medium bugs and up', high: 'serious bugs', critical: 'critical bugs' }[String(v['alerts.from'])] ?? 'every bug'
    }
  }
}

const draftKey = (projectId: string) => `mushi:setup-answers:${projectId}`

/** The answers so far, kept in this browser until the plan is pressed. Anything that is no longer an answer is dropped. */
export function readSetupDraft(projectId: string): SetupAnswers {
  try {
    const raw = JSON.parse(localStorage.getItem(draftKey(projectId)) ?? '{}') as Record<string, SetupAnswer | null>
    return Object.fromEntries(
      SETUP_QUESTIONS.flatMap((q) => {
        const a = raw?.[q.id]
        if (!a || typeof a.pick !== 'string') return []
        const answer = typeof a.text === 'string' ? { pick: a.pick, text: a.text } : { pick: a.pick }
        return valuesOf(q, answer) ? [[q.id, answer]] : []
      }),
    )
  } catch {
    return {}
  }
}

export function saveSetupDraft(projectId: string, answers: SetupAnswers): void {
  try {
    if (Object.keys(answers).length > 0) localStorage.setItem(draftKey(projectId), JSON.stringify(answers))
    else localStorage.removeItem(draftKey(projectId))
  } catch {
    // A browser that keeps nothing: the answers still work until the page is closed.
  }
}
