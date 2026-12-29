/**
 * FILE: apps/admin/src/components/onboarding/SetupQuestions.tsx
 * PURPOSE: How the report button looks and when Mushi Mushi writes, in Set up (ADR 0170, amended
 *          2026-12-29): five fixed questions beside a drawing of the app, for a person without an agent
 *          or while the agent adds the button. The answers become one plan, the same kind an agent sends:
 *          before and after, one press, one undo (SetupPlanRow). A plan that already waits comes first.
 *
 * Nothing is saved on the way: answers stay in this browser until "See the changes", and the app's
 * settings stay as they are until the press. Answers that match today's settings are "no change".
 *
 * Data: GET, POST /v1/admin/projects/:id/setup, GET /v1/admin/approvals, then approvals' own routes.
 */

import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { SetupPlanRow } from '../SetupPlanRow'
import { Btn, Callout } from '../ui'
import { IconCheck, IconShieldCheck } from '../icons'
import { SetupOutline } from './SetupOutline'
import { APPROVALS_PATH, type Approval } from '../../lib/approvals'
import { LINK_ACCENT } from '../../lib/chipTone'
import type { SetupRow, SetupValue } from '../../lib/setupPlan'
import {
  SETUP_QUESTIONS, nextQuestion, ownAnswer, ownText, readSetupDraft, sameAnswer, saveSetupDraft, setupAfter, setupChanges, setupSays, setupSuggestion,
  skipAnswer, type QuestionId, type SetupAnswer, type SetupAnswers, type SetupQuestion, type SetupValues,
} from '../../lib/setupQuestions'
import { apiFetch, apiFetchMutate } from '../../lib/supabase'
import { DEFAULT_PICK } from '../../lib/widgetAccent'
import { usePageData } from '../../lib/usePageData'
import { waitingSetupPlan, type WaitingSetupPlan } from '../../lib/useWaitingSetupPlan'

interface SetupOptions {
  settings: { id: string; now: SetupValue }[]
  /** The chats that get alerts today; absent while an older server answers. */
  alertChannels?: string[]
}
interface SentPlan {
  status: string
  expiresAt?: string
  plan: { id?: string; wish: string; rows: SetupRow[]; notes?: string[] }
}

/** What stands in the block, for the parts of the step around it. */
export interface SetupQuestionsView {
  /** It holds the page's one filled button: a plan to press, or the finished answers. */
  main: boolean
  /** An agent's plan is on screen, so that agent has the request already. */
  agentPlan: boolean
}

interface Props {
  projectId: string
  appName: string
  /** Owners and admins choose these. */
  mayManage: boolean
  /** Offer the questions. A plan that waits, and answers already given, show without it. */
  offer: boolean
  waiting: WaitingSetupPlan
  onView: (view: SetupQuestionsView) => void
}

const WISH = 'The button and the alerts'

/** Why nothing was sent, for the person: the server's words are for the one who wrote the plan. */
function sendFailure(code: string | undefined, message: string | undefined): string {
  if (code === 'RATE_LIMITED') return 'Too many plans in the last hour. Your answers are kept: try again later.'
  if (code === 'SECRET_DETECTED') return 'One of your texts looks like a key or a password. Take it out and try again.'
  if (code === 'VALIDATION_ERROR' && message) return `${message} Your answers are kept.`
  return 'That did not work, and nothing changed. Your answers are kept: try again.'
}

export function SetupQuestions({ projectId, appName, mayManage, offer, waiting, onView }: Props) {
  const [answers, setAnswers] = useState<SetupAnswers>(() => readSetupDraft(projectId))
  const [current, setCurrent] = useState<QuestionId | null>(() => nextQuestion(answers))
  // A plan sent or pressed here. A pressed one leaves the list of what waits, and its undo has to stay.
  const [held, setHeld] = useState<Approval | null>(null)
  const [settled, setSettled] = useState(false)
  // The waiting plan the person chose to answer over.
  const [passed, setPassed] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  // Somebody acted here: what comes next takes the focus. Never on the first paint.
  const [moved, setMoved] = useState(false)
  const planRef = useRef<HTMLElement>(null)
  // The app checks in while somebody answers: the questions stay for this visit.
  const [offered, setOffered] = useState(offer || Object.keys(answers).length > 0)
  if (offer && !offered) setOffered(true)

  const plan = held ?? (waiting.plan && waiting.plan.id !== passed ? waiting.plan : null)
  const options = usePageData<SetupOptions>(mayManage && offered ? `/v1/admin/projects/${encodeURIComponent(projectId)}/setup` : null)
  const now: SetupValues | null = options.data?.settings ? Object.fromEntries(options.data.settings.map((s) => [s.id, s.now])) : null
  const changes = now ? setupChanges(now, answers) : []

  const planWaits = plan !== null && !settled
  const main = mayManage && (planWaits || (plan === null && offered && current === null && changes.length > 0))
  const agentPlan = plan !== null && plan.requestedBy.keyPrefix !== null
  useEffect(() => onView({ main, agentPlan }), [onView, main, agentPlan])
  const heldId = held?.id
  useEffect(() => {
    if (heldId) planRef.current?.focus({ preventScroll: true })
  }, [heldId])

  const keep = (next: SetupAnswers) => {
    setAnswers(next)
    saveSetupDraft(projectId, next)
    setProblem(null)
  }
  const answer = (id: QuestionId, given: SetupAnswer) => {
    const next = { ...answers, [id]: given }
    keep(next)
    setMoved(true)
    setCurrent(nextQuestion(next))
  }

  // Every question without an answer gets its suggestion; answers already given stay.
  const answerRest = (values: SetupValues) => {
    keep(SETUP_QUESTIONS.reduce<SetupAnswers>((all, q) => (all[q.id] ? all : { ...all, [q.id]: setupSuggestion(q, values).answer }), answers))
    setMoved(true)
    setCurrent(null)
  }

  async function send() {
    setSending(true)
    setProblem(null)
    // An agent may have sent a plan since this page was read: it comes first, a new one would replace it unseen.
    const latest = await apiFetch<{ approvals?: Approval[] }>(`${APPROVALS_PATH}?status=pending`, { cache: 'no-store' })
    const other = latest.ok ? waitingSetupPlan(latest.data?.approvals, projectId) : null
    if (other && other.id !== passed) {
      setSending(false)
      setHeld(other)
      setSettled(false)
      return
    }
    const res = await apiFetchMutate<SentPlan>(`/v1/admin/projects/${encodeURIComponent(projectId)}/setup`, { method: 'POST', body: JSON.stringify({ wish: WISH, changes }) })
    setSending(false)
    if (!res.ok || !res.data) return setProblem(sendFailure(res.error?.code, res.error?.message))
    // The settings changed elsewhere and match by now: read them again, and the block says "no change".
    if (res.data.status === 'no_change' || !res.data.plan.id) return options.reload()
    const { id, wish, rows, notes } = res.data.plan
    setSettled(false)
    setHeld({
      id, projectId, kind: 'settings_setup', target: { wish, rows, notes: notes ?? [] }, summary: wish, status: 'pending',
      requestedBy: { keyPrefix: null, userId: null, via: null }, approverUserId: null, decidedVia: null, reason: null, result: null,
      createdAt: new Date().toISOString(), expiresAt: res.data.expiresAt ?? new Date(Date.now() + 86_400_000).toISOString(), decidedAt: null,
    })
  }

  if (plan) {
    return (
      <section ref={planRef} tabIndex={-1} aria-label="Settings to look at" className="scroll-mt-16 border-b border-rule-subtle pb-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40" data-testid="setup-waiting-plan">
        <ul>
          <SetupPlanRow
            key={plan.id}
            approval={plan}
            focused={false}
            onPressed={() => {
              setHeld(plan)
              setSettled(true)
              setAnswers({})
              setCurrent(nextQuestion({}))
              saveSetupDraft(projectId, {})
            }}
            onDecided={(after) => {
              if (after && after.status !== 'pending') {
                setHeld(after)
                setSettled(true)
                // The button that was pressed is gone: a keyboard goes on from the plan, not from the top of the page.
                planRef.current?.focus({ preventScroll: true })
              }
              waiting.reload()
              options.reload()
            }}
          />
        </ul>
        {mayManage ? (
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
            <Btn
              kind="quiet"
              glyph="none"
              size="sm"
              variant="link"
              onClick={() => {
                setPassed(plan.id)
                setMoved(true)
                setHeld(null)
                setSettled(false)
                setOffered(true)
              }}
            >
              {!planWaits ? 'Back to the questions' : agentPlan ? 'Answer five questions instead' : 'Change my answers'}
            </Btn>
            {planWaits ? null : (
              <Link to={`/approvals?id=${plan.id}`} className={`text-sm ${LINK_ACCENT}`}>See it in Waiting for your OK</Link>
            )}
          </div>
        ) : null}
      </section>
    )
  }
  if (!offered) return null
  if (!mayManage) {
    return <p className="border-b border-rule-subtle pb-4 text-sm text-fg-secondary" data-testid="setup-questions-readonly">An owner or admin of this app chooses the button&apos;s look and the alerts.</p>
  }
  if (!now) {
    return (
      <div className="flex min-h-24 flex-wrap items-center gap-3 border-b border-rule-subtle pb-4" data-testid="setup-questions-wait">
        {options.error ? (
          <>
            <p role="alert" className="text-sm text-fg">Your settings could not be read, so the questions are not here.</p>
            <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={options.reload}>Try again</Btn>
          </>
        ) : (
          <p role="status" className="text-sm text-fg-secondary">Reading your settings…</p>
        )}
      </div>
    )
  }

  // A server from before this page does not send the chats: then nothing is said about them.
  const channels = options.data?.alertChannels ?? null
  const question = SETUP_QUESTIONS.find((q) => q.id === current)
  return (
    <section aria-label="The button and the alerts" className="setup-ask" data-testid="setup-questions">
      <div className="setup-stage">
        <div className="setup-panel">
          <ol className="setup-steps" aria-label="Five questions">
            {SETUP_QUESTIONS.map((q, i) => (
              <li key={q.id}>
                <button type="button" className="setup-step" data-state={answers[q.id] ? 'done' : 'open'} aria-current={current === q.id ? 'step' : undefined} onClick={() => { setMoved(true); setCurrent(q.id) }}>
                  <span><span className="sr-only">Question {i + 1}: </span>{q.tab}{answers[q.id] ? <span className="sr-only">, answered</span> : null}</span>
                </button>
              </li>
            ))}
          </ol>
          {question ? (
            <Ask key={question.id} question={question} now={now} given={answers[question.id]} focus={moved} channels={channels} open={SETUP_QUESTIONS.filter((q) => !answers[q.id]).length} onAnswer={(given) => answer(question.id, given)} onRest={() => answerRest(now)} />
          ) : (
            <End
              changes={changes.length}
              focus={moved}
              sending={sending}
              problem={problem}
              replaces={waiting.plan !== null}
              onSend={() => void send()}
              onAgain={() => {
                keep({})
                setMoved(true)
                setCurrent(nextQuestion({}))
              }}
            />
          )}
          <Said now={now} answers={answers} current={current} />
          <p className="mt-auto flex items-start gap-2 border-t border-rule-subtle pt-2.5 text-sm text-fg-secondary">
            <IconShieldCheck className="mt-0.5 size-4 shrink-0" />
            <span>Always these five questions, no AI. At the end you see every change. <strong className="font-semibold text-fg">Nothing changes until you press.</strong></span>
          </p>
        </div>
        <SetupOutline appName={appName} now={now} answers={answers} current={current} channels={channels} />
      </div>
    </section>
  )
}

/** What the last answer did, beside the drawing that shows it: read out, because the question under it has changed. */
function Said({ now, answers, current }: { now: SetupValues; answers: SetupAnswers; current: QuestionId | null }) {
  const [last, setLast] = useState<QuestionId | null>(null)
  const before = useRef(answers)
  useEffect(() => {
    const changed = SETUP_QUESTIONS.find((q) => answers[q.id] && before.current[q.id] !== answers[q.id])
    before.current = answers
    if (changed) setLast(changed.id)
    else if (Object.keys(answers).length === 0) setLast(null)
  }, [answers])
  const given = last ? answers[last] : undefined
  const tab = SETUP_QUESTIONS.find((q) => q.id === last)?.tab
  return (
    <p role="status" className="setup-said text-sm text-fg-secondary" data-on={given ? '' : undefined}>
      {given && last ? (
        <><strong className="font-semibold text-fg">{tab}: {setupSays(last, setupAfter(now, answers))}.</strong> {setupChanges(now, { [last]: given }).length > 0 ? 'Not changed yet.' : 'As it is today.'}</>
      ) : current ? 'Your answer shows on the drawing of your app.' : 'The drawing shows your answers.'}
    </p>
  )
}

/** The heading takes the focus when a person moved here, so a keyboard and a screen reader follow. */
function useHeadingFocus(focus: boolean) {
  const ref = useRef<HTMLHeadingElement>(null)
  const wanted = useRef(focus)
  useEffect(() => {
    if (wanted.current) ref.current?.focus({ preventScroll: true })
  }, [])
  return ref
}

function Ask({ question: q, now, given, focus, channels, open, onAnswer, onRest }: {
  question: SetupQuestion
  now: SetupValues
  given: SetupAnswer | undefined
  focus: boolean
  channels: readonly string[] | null
  /** How many of the five have no answer yet. */
  open: number
  onAnswer: (answer: SetupAnswer) => void
  onRest: () => void
}) {
  const titleId = useId()
  const ref = useHeadingFocus(focus)
  const suggested = setupSuggestion(q, now)
  const [writing, setWriting] = useState(given?.pick === 'own')
  return (
    <>
      <div>
        <h4 ref={ref} id={titleId} tabIndex={-1} className="setup-title">{q.title}</h4>
        <p className="mt-0.5 text-sm text-fg-secondary">{q.help}</p>
      </div>
      <div className="setup-answers" role="group" aria-labelledby={titleId}>
        <button type="button" className="setup-answer" data-suggested="" aria-pressed={sameAnswer(given, suggested.answer)} onClick={() => onAnswer(suggested.answer)}>
          <span className="flex min-w-0 items-center gap-2 wrap-anywhere"><Tick on={sameAnswer(given, suggested.answer)} />{suggested.label}</span>
          <span className="setup-chip">Suggested</span>
          <span className="col-span-full text-sm font-normal">{suggested.reason}</span>
        </button>
        {q.choices.filter((c) => c.id !== suggested.answer.pick).map((c) => (
          <button key={c.id} type="button" className="setup-answer" aria-pressed={given?.pick === c.id} onClick={() => onAnswer({ pick: c.id })}><Tick on={given?.pick === c.id} />{c.label}</button>
        ))}
        {q.own ? (
          <button type="button" className="setup-answer" aria-pressed={given?.pick === 'own'} aria-expanded={writing} onClick={() => setWriting((w) => !w)}><Tick on={given?.pick === 'own'} />{q.own.label}</button>
        ) : null}
      </div>
      {writing && q.own ? <Own question={q} own={q.own} start={given?.text ?? ''} onUse={(text) => onAnswer(ownAnswer(text))} /> : null}
      {q.id === 'alerts' && channels ? (
        <p className="text-sm text-fg-secondary" data-testid="setup-alert-channels">
          {channels.length > 0 ? `Messages go to ${channels.join(' and ')}.` : (
            <>No chat is connected, so no message arrives yet. <Link to="/integrations/config" className={LINK_ACCENT}>Connect Slack, Discord or Teams</Link></>
          )}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-x-5">
        <Btn kind="quiet" glyph="none" size="sm" variant="link" className="text-fg underline" onClick={() => onAnswer(skipAnswer)}>Skip this</Btn>
        {open > 1 ? (
          <Btn kind="quiet" glyph="none" size="sm" variant="link" className="text-fg underline" onClick={onRest}>{open === SETUP_QUESTIONS.length ? 'Choose all five for me' : 'Choose the rest for me'}</Btn>
        ) : null}
      </div>
    </>
  )
}

/** Chosen shows as a tick and a filled box, so it never looks like "Suggested". */
function Tick({ on }: { on: boolean }) {
  return on ? <IconCheck className="setup-tick" /> : null
}

function Own({ question, own, start, onUse }: { question: SetupQuestion; own: NonNullable<SetupQuestion['own']>; start: string; onUse: (text: string) => void }) {
  const id = useId()
  const [text, setText] = useState(start || (own.type === 'colour' ? DEFAULT_PICK : ''))
  const [refused, setRefused] = useState(false)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const value = ownText(question, text)
    if (value) onUse(value)
    else setRefused(true)
  }
  return (
    <form onSubmit={submit} className="space-y-1.5" noValidate>
      <label htmlFor={id} className="block text-sm font-medium text-fg">{own.field}</label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={id}
          type={own.type === 'colour' ? 'color' : 'text'}
          value={text}
          maxLength={own.max}
          autoFocus
          aria-invalid={refused || undefined}
          aria-describedby={refused ? `${id}-no` : undefined}
          onChange={(e) => { setText(e.target.value); setRefused(false) }}
          className={`h-11 rounded-sm border border-edge bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${own.type === 'colour' ? 'w-16 p-1' : 'min-w-0 flex-1 px-3 text-base text-fg'}`}
        />
        <Btn kind="save" glyph="check" size="sm" variant="tonal" type="submit">{own.type === 'colour' ? 'Use this colour' : 'Use these words'}</Btn>
      </div>
      {refused ? <p id={`${id}-no`} role="alert" className="text-sm text-danger-foreground">Write at least one letter.</p> : null}
    </form>
  )
}

function End({ changes, focus, sending, problem, replaces, onSend, onAgain }: { changes: number; focus: boolean; sending: boolean; problem: string | null; replaces: boolean; onSend: () => void; onAgain: () => void }) {
  const ref = useHeadingFocus(focus)
  return (
    <>
      <div>
        <h4 ref={ref} tabIndex={-1} className="setup-title">{changes > 0 ? 'Look at the changes' : 'Nothing needs to change'}</h4>
        <p className="mt-0.5 text-sm text-fg-secondary">
          {changes > 0 ? 'You see each setting before and after, then press once.' : 'Your answers match how your app is set today.'}
        </p>
      </div>
      {changes > 0 && replaces ? <p className="text-sm text-fg-secondary">This takes the place of the plan that waits.</p> : null}
      {problem ? <Callout tone="danger" role="alert">{problem}</Callout> : null}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        {changes > 0 ? (
          <Btn kind="open" size="sm" variant="primary" loading={sending} disabled={sending} onClick={onSend}>{sending ? 'Getting them ready…' : 'See the changes'}</Btn>
        ) : null}
        <Btn kind="quiet" glyph="none" size="sm" variant="link" className="text-fg underline" disabled={sending} onClick={onAgain}>Start again</Btn>
      </div>
    </>
  )
}
