/**
 * FILE: apps/admin/src/components/onboarding/SetupOutline.tsx
 * PURPOSE: The person's app as it will be, drawn from their answers (ADR 0170): the report button in its
 *          corner with its words and colour, and a sign for each of the other settings. A dashed outline
 *          is still as today; a solid one with a tick is chosen, and says what it was.
 *
 * Nothing in it can be pressed. The app's name, today's settings and the connected chats are real; the
 * page behind the button is grey lines, because Mushi Mushi has not seen the app. The button is drawn
 * after the widget's own (packages/web/src/styles.ts, .mushi-trigger): change them together.
 */

import type { CSSProperties, ReactNode } from 'react'
import { BrandIcon } from '../ui/BrandIcon'
import { IconLock } from '../icons'
import { SETUP_QUESTIONS, setupAfter, setupChanges, setupSays, type QuestionId, type SetupAnswers, type SetupValues } from '../../lib/setupQuestions'

const INK = 'fill-none stroke-ground-ink'
const PAPER = 'fill-ground-paper stroke-ground-ink'

/** The four small pictures, 36 by 36. */
function Glyph({ id, values }: { id: Exclude<QuestionId, 'words'>; values: SetupValues }) {
  const corner = String(values['button.corner'])
  return (
    <svg viewBox="0 0 36 36" className="setup-glyph" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      {id === 'colour' ? (
        <>
          <circle cx={18} cy={18} r={13} className="setup-accent-fill stroke-ground-ink" />
          <path d="M18 5a13 13 0 0 1 0 26z" className={values['button.theme'] === 'dark' ? 'fill-ground-ink stroke-ground-ink' : PAPER} />
        </>
      ) : id === 'corner' ? (
        <>
          <path d="M4 6h28v24H4z" className={PAPER} />
          {(['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const).map((c) => (
            <circle
              key={c}
              cx={c.endsWith('left') ? 10 : 26}
              cy={c.startsWith('top') ? 12 : 24}
              r={c === corner ? 3.6 : 2.6}
              className={c === corner ? 'fill-ground-ink' : INK}
              strokeWidth={1.5}
              strokeDasharray={c === corner ? undefined : '2 2.4'}
            />
          ))}
        </>
      ) : id === 'picture' ? (
        <>
          <path d="M4 5h28v18H4z" className={PAPER} />
          <path d="m5 22 8-9 6 6 4-4 8 7M5 29h26M5 33.5h17" className={INK} />
        </>
      ) : (
        <>
          <path d="M8 26c3-3 2-7 3-12a7 7 0 0 1 14 0c1 5 0 9 3 12z" className={PAPER} />
          <path d="M15 29.5a3 3 0 0 0 6 0M18 7V4" className={INK} />
        </>
      )}
    </svg>
  )
}

function Tick() {
  return (
    <svg viewBox="0 0 16 16" className="size-3.5 shrink-0" aria-hidden="true">
      <circle cx={8} cy={8} r={8} className="fill-accent" />
      <path d="m4.5 8.3 2.3 2.3 4.6-5" className="fill-none stroke-ground-paper" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function Hills() {
  return (
    <svg className="setup-land" viewBox="0 0 1000 214" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0 90C90 30 170 40 260 80S440 20 560 60s190-60 290-30 110 30 150 40V250H0Z" className="fill-ground-far" />
      <path d="M0 130c120-40 220 10 330-10s220-40 340 0 210-50 330-20V250H0Z" className="fill-ground-near" />
      <path d="M0 178c200 10 330-6 520 2s320 6 480-4V250H0Z" className="fill-ground-soil" />
      <path d="M0 178c200 10 330-6 520 2s320 6 480-4v13c-160 10-300 12-480 4S200 199 0 191Z" className="fill-ground-grass" />
      <path d="M0 178c200 10 330-6 520 2s320 6 480-4" className={INK} strokeWidth={3} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

const CHATS = ['Slack', 'Discord', 'Teams']

export function SetupOutline({ appName, now, answers, current, channels }: {
  appName: string
  now: SetupValues
  answers: SetupAnswers
  /** The question on screen: its place in the drawing is marked. */
  current: QuestionId | null
  /** The chats that get this app's alerts today. */
  /** The connected chats; null when the server did not say. */
  channels: readonly string[] | null
}) {
  const after = setupAfter(now, answers)
  const changes = setupChanges(now, answers).length
  const place = (id: QuestionId): { state: string; note: string } => {
    const [was, is] = [setupSays(id, now), setupSays(id, after)]
    if (was !== is || JSON.stringify(setupChanges(now, { [id]: answers[id] })) !== '[]') return { state: 'new', note: is === was ? 'Changed' : `Was: ${was}` }
    return answers[id] ? { state: 'same', note: 'As now, no change' } : { state: 'open', note: `Now: ${was}` }
  }
  const name = (id: QuestionId, text: string): ReactNode => (
    <span className="setup-place-name">
      {place(id).state === 'new' ? <Tick /> : null}
      {text}
    </span>
  )
  const sign = (id: Exclude<QuestionId, 'words'>, text: string) => {
    const { state, note } = place(id)
    return (
      <div className="setup-sign" data-state={state} data-current={current === id || undefined}>
        {name(id, text)}
        <Glyph id={id} values={after} />
        {state === 'new' ? <span className="setup-new wrap-anywhere">{setupSays(id, after)}</span> : null}
        <span className="setup-now wrap-anywhere">{note}</span>
      </div>
    )
  }
  const words = String(after['button.label'] ?? '')
  const colour = after['button.colour'] === 'auto' ? undefined : String(after['button.colour'])
  const button = place('words')
  const says = SETUP_QUESTIONS.map((q) => `${q.id === 'words' ? 'button' : q.tab.toLowerCase()} ${setupSays(q.id, after)}`).join(', ')
  return (
    <div
      role="img"
      aria-label={`Drawing of ${appName} with your answers: ${says}.`}
      className="setup-scene"
      // The app's own colour is not known here: the drawing takes a neutral blue for it until one is chosen.
      style={colour ? ({ '--setup-accent': colour } as CSSProperties) : undefined}
      data-testid="setup-outline"
    >
      <p className="setup-scene-title">Your app, when this is done</p>
      <div className="setup-stand">
        <Hills />
        <div className="setup-board">
          <div className="setup-board-face">
            <div className="setup-app-bar"><span className="truncate">{appName}</span></div>
            <div className="setup-lines"><i /><i /><i /></div>
            <div className="setup-button-place" data-corner={String(after['button.corner'])} data-state={button.state} data-current={current === 'words' || undefined} key={`${words}|${String(after['button.corner'])}`}>
              {name('words', 'The button')}
              <span className="setup-report" data-words={words ? '' : undefined} style={{ colorScheme: after['button.theme'] === 'dark' ? 'dark' : 'light' }}>{words || '\u{1F41B}'}</span>
              <span className="setup-now wrap-anywhere">{button.note}</span>
            </div>
          </div>
          <div className="setup-legs"><i /><i /></div>
        </div>
        <div className="setup-signs">
          <div className="setup-pole">{sign('colour', 'Colour')}<i />{sign('picture', 'Picture note')}<i /></div>
          <div className="setup-pole">{sign('corner', 'Corner')}<i />{sign('alerts', 'Alerts')}<i /></div>
        </div>
      </div>
      <div className="setup-soil">
        <span><b data-testid="setup-count">{changes}</b> {changes === 1 ? 'setting' : 'settings'} ready to change</span>
        {channels ? (
          <span className="setup-chats">
            {channels.length > 0 ? 'Alerts go to' : <><IconLock className="size-4" /> You connect</>}
            {CHATS.filter((c) => channels.length === 0 || channels.includes(c)).map((c) => <span key={c} className="setup-plate"><BrandIcon brand={c} size={19} decorative /></span>)}
          </span>
        ) : null}
      </div>
    </div>
  )
}
