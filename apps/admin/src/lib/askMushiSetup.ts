/**
 * FILE: apps/admin/src/lib/askMushiSetup.ts
 * PURPOSE: Setting up the app from Ask Mushi (ADR 0170): which message is a wish for the app's
 *          settings, what the server answered, and the page of everything that stays with the person.
 *
 * A wish goes out with intent `setup`. In that turn the server gives the model the person's message
 * and nothing else, and no other turn can make a plan. So this file only reads what was typed here,
 * never a page, a report or an answer: the choices of an ordinary answer are not a wish either. What it misses, "/setup" in front always catches.
 */

import type { AskMushiMessage } from './askMushiTypes'

/** Everything only the person does (STAYS in the server's ask-mushi-setup.ts), with the page for it. */
export const SETUP_STAYS = {
  keys: { label: 'AI keys', to: '/settings?tab=byok' },
  spending: { label: 'Plan and billing', to: '/team?view=billing' },
  members: { label: 'Members', to: '/team?view=members' },
  merging: { label: 'How fixes are merged', to: '/settings?tab=general#verified-merge' },
  fixes: { label: 'Automatic fixes', to: '/integrations/config' },
  signIn: { label: 'Two-step sign-in', to: '/settings?tab=general#two-step-sign-in' },
  chats: { label: 'Connect Slack, Discord or Teams', to: '/integrations/config#integrations-slack' },
  assistant: { label: 'The in-app assistant', to: '/projects' },
  hiding: { label: 'The feedback button, in Set up', to: '/onboarding' },
} as const

type SetupStay = keyof typeof SETUP_STAYS

/** The five fixed questions: the same plan without AI. */
export const SETUP_QUESTIONS_PATH = '/onboarding?tab=prompt'

export const SETUP_SUGGESTION = 'Set up my bug button and alerts'

/** To press instead of typing. Each is a whole wish. */
export const SETUP_EXAMPLES: string[] = ['Make the bug button green, on the left', 'Tell me when a fix is ready', 'Only tell me about serious bugs']

const SERVER_STATUS = ['plan', 'waiting', 'no_change', 'refused', 'stays', 'ask', 'unclear', 'not_allowed', 'no_app'] as const

export interface AskMushiSetup {
  /** `start`: the choices, `no_answer`: the request failed. Both are ours, without the server. */
  status: (typeof SERVER_STATUS)[number] | 'start' | 'no_answer'
  approvalId?: string
  already?: string[]
  stays?: SetupStay[]
}

/** The setup part of an answer, live or from History. */
export function setupOf(meta: Record<string, unknown> | null | undefined): AskMushiSetup | null {
  const raw = meta?.setup as { status?: unknown; approvalId?: unknown; already?: unknown; stays?: unknown } | undefined
  const status = SERVER_STATUS.find((s) => s === raw?.status)
  if (!raw || !status) return null
  const texts = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  const already = texts(raw.already)
  const stays = texts(raw.stays).filter((s): s is SetupStay => Object.prototype.hasOwnProperty.call(SETUP_STAYS, s))
  return {
    status,
    ...(typeof raw.approvalId === 'string' ? { approvalId: raw.approvalId } : {}),
    ...(already.length > 0 ? { already } : {}),
    ...(stays.length > 0 ? { stays } : {}),
  }
}

const POLITE = /^(?:(?:hi|hey|hello|ok|okay|please|now)[,!]?\s+)*(?:(?:can|could|would|will) you\s+(?:please\s+)?)?/i
const QUESTION = /^(?:what|why|how|when|where|which|who|whose|is|are|am|was|were|does|do (?!not\b)|did|has|have|had|should|explain|summari[sz]e|describe|show|list|find|compare)\b/i
const VAGUE = /^(?:set (?:it|this|everything|my app|the app|mushi(?: mushi)?) up|set up (?:my app|the app|this app|everything|mushi(?: mushi)?)|configure(?: it| this| everything| my app| the app)?)(?: for me)?[.!?\s]*$/i
const THANKS = /^(?:thanks?|thank you|thx|ok|okay|great|good|nice|perfect|cool|hi|hello)\b[\s.!]*$/i

// A wish starts a clause with what to do. "I never get alerts" is a problem to look into, not a wish.
const CLAUSE = /[.,;:!]\s+|\s+(?:and|but|then|so)\s+/i
const DO = /^(?:also\s+)?(?:(?:(?:i|we)(?: want| would like|['’]d like))\b(?! to (?:know|see|ask|understand|find|report|send|read))|(?:make|change|set|put|move|place|turn|switch|use|rename|call|paint|colou?r|stop|mute|remove|reset|don['’]?t|do not|no more|never (?:send|show|tell|alert))\b)/i
const OURS = /\b(?:(?:bug|report|feedback|mushi) button|widget|alerts?|notifications?|weekly (?:summary|report)|screenshot (?:notice|note|text)|assistant|branch(?:es| names?))\b/i
const LOOK = /\bbutton\b/i
const LOOKS = /\b(?:red|green|blue|yellow|orange|purple|pink|black|white|gr[ae]y|brown|teal|colou?rs?|dark|light|theme|left|right|corner|top|bottom|text|words?|label)\b/i
const TELL_ME = /^(?:(?:also|only|never|always|stop|don['’]?t|do not)\s+)*(?:(?:tell|message|ping|notify|alert|warn|write)(?:ing)?(?: to)?|(?:send|give)) (?:me|us|the team)\b/i
const TELL_WHEN = /\b(?:only|stop|don'?t|do not|never|no longer)\b|\b(?:when(?:ever)?|if|every time|each time) (?:a|an|any|some|somebody|someone|there|new)\b/i

function isQuestion(text: string): boolean {
  const rest = text.replace(POLITE, '')
  // "Can you move it?" asks for it to be done.
  return QUESTION.test(rest) || (rest.length === text.length && /\?\s*$/.test(text) && !DO.test(text))
}

function isWish(text: string): boolean {
  const starts = (what: RegExp) => text.split(CLAUSE).some((part) => what.test(part.replace(POLITE, '')))
  if (starts(TELL_ME) && TELL_WHEN.test(text)) return true
  return starts(DO) && (OURS.test(text) || (LOOK.test(text) && LOOKS.test(text)))
}

const command = (text: string): string | null => /^\s*\/setup(?:\s+([\s\S]*))?$/i.exec(text)?.slice(1).map((rest) => (rest ?? '').trim())[0] ?? null

/** Our one question, answered: it goes back with the wish it belongs to. */
export function answerToQuestion(answer: string, before: readonly AskMushiMessage[]): string {
  const wish = [...before].reverse().find((m) => m.role === 'user')?.content ?? ''
  return `${command(wish) ?? wish}. ${answer}`
}

/**
 * A typed message as a wish; null when it is an ordinary question. `wish: null`: they want the setup but
 * did not say what. `asked`: it answers our one question, so no second one may follow.
 */
export function readSetupMessage(text: string, before: readonly AskMushiMessage[]): { wish: string | null; asked: boolean } | null {
  const typed = text.trim()
  const named = command(typed)
  if (named !== null) return { wish: named || null, asked: false }
  if (!typed || typed.startsWith('/')) return null
  if (VAGUE.test(typed.replace(POLITE, ''))) return { wish: null, asked: false }
  if (isQuestion(typed)) return null
  const last = before.at(-1)
  const open = last?.role === 'assistant' ? last.setup?.status : undefined
  if (open === 'ask') return { wish: answerToQuestion(typed, before), asked: true }
  if (isWish(typed)) return { wish: typed, asked: false }
  return (open === 'start' || open === 'plan') && !THANKS.test(typed) ? { wish: typed, asked: false } : null
}
