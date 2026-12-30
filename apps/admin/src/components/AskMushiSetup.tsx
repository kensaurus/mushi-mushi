/**
 * FILE: apps/admin/src/components/AskMushiSetup.tsx
 * PURPOSE: What a setup turn shows in Ask Mushi (ADR 0170): the plan to press, with its undo afterwards,
 *          the page of everything that stays with the person, and a way on when there is no plan.
 *
 * The plan is the approval page's own row (SetupPlanRow), read by its id. So a plan pressed, replaced
 * or expired elsewhere shows that here too, also in a chat opened again from History.
 *
 * Data: GET /v1/admin/approvals/:id, then approvals' own routes.
 */

import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { SetupPlanRow } from './SetupPlanRow'
import { Btn } from './ui'
import { IconArrowRight, IconCheck } from './icons'
import { ClarifyChips } from './ClarifyChips'
import { APPROVALS_PATH, approvalOutcomeText, type Approval } from '../lib/approvals'
import { SETUP_EXAMPLES, SETUP_QUESTIONS_PATH, SETUP_STAYS, type AskMushiSetup } from '../lib/askMushiSetup'
import { LINK_ACCENT } from '../lib/chipTone'
import { usePageData } from '../lib/usePageData'

interface Props {
  setup: AskMushiSetup
  /** A later message shows the same plan: once is enough. */
  planBelow: boolean
  /** How many plans came after: a newer one replaces this one, so it is read again. */
  newerPlans: number
  disabled: boolean
  /** The plan is on screen; while it waits, a new wish may replace it. */
  onPlanSeen: (id: string, waits: boolean) => void
  onWish: (wish: string) => void
  /** Send the wish of this answer again; `startOver` puts it in place of the plan on screen. */
  onAgain: (startOver?: boolean) => void
  /** It was no wish: the same words as an ordinary question. */
  onAsk: () => void
  /** A link was followed: on a phone the drawer covers the page it opens. */
  onLeave: () => void
}

export function AskMushiSetupAnswer({ setup, planBelow, newerPlans, disabled, onPlanSeen, onWish, onAgain, onAsk, onLeave }: Props) {
  const { status, approvalId, already, stays } = setup
  const noPlan = status === 'start' || status === 'no_answer' || status === 'unclear' || status === 'refused'
  return (
    <div className="flex w-full min-w-0 flex-col gap-2 px-2.5" data-testid={`ask-setup-${status}`}>
      {approvalId && !planBelow ? <Plan id={approvalId} wishAbove={status === 'plan'} newerPlans={newerPlans} onSeen={onPlanSeen} onLeave={onLeave} /> : null}
      {status === 'waiting' && approvalId && !planBelow ? (
        <Btn kind="quiet" glyph="none" size="sm" variant="link" className="self-start text-fg underline" disabled={disabled} onClick={() => onAgain(true)}>Replace it with my wish</Btn>
      ) : null}
      {already ? (
        <p className="flex items-start gap-1.5 text-sm text-fg">
          <IconCheck className="mt-0.5 size-4 shrink-0 text-ok" />
          <span className="min-w-0">Set already: {already.join(', ')}</span>
        </p>
      ) : null}
      {stays ? (
        <div>
          {status !== 'stays' ? <p className="text-sm text-fg">You do this yourself:</p> : null}
          <ul aria-label="What you do yourself">
            {stays.map((id) => <li key={id}><Way to={SETUP_STAYS[id].to} onLeave={onLeave}>{SETUP_STAYS[id].label}</Way></li>)}
          </ul>
        </div>
      ) : null}
      {status === 'start' || status === 'unclear' ? <ClarifyChips options={SETUP_EXAMPLES} onPick={onWish} disabled={disabled} /> : null}
      {status === 'no_answer' ? <Btn kind="bring" glyph="refresh" size="sm" variant="tonal" className="self-start" disabled={disabled} onClick={() => onAgain()}>Try again</Btn> : null}
      {status === 'unclear' ? <Btn kind="send" glyph="none" size="sm" variant="ghost" className="self-start" disabled={disabled} onClick={onAsk}>Ask it as a question</Btn> : null}
      {noPlan ? <Way to={SETUP_QUESTIONS_PATH} onLeave={onLeave}>Answer five questions, no AI</Way> : null}
    </div>
  )
}

function Way({ to, onLeave, children }: { to: string; onLeave: () => void; children: string }) {
  return (
    <Link to={to} onClick={onLeave} className={`inline-flex items-center gap-1.5 py-1 text-sm max-sm:min-h-10 ${LINK_ACCENT}`}>
      {children}
      <IconArrowRight className="size-3.5 shrink-0" />
    </Link>
  )
}

function Plan({ id, wishAbove, newerPlans, onSeen, onLeave }: { id: string; wishAbove: boolean; newerPlans: number; onSeen: (id: string, waits: boolean) => void; onLeave: () => void }) {
  const { data, error, reload } = usePageData<{ approval: Approval }>(`${APPROVALS_PATH}/${encodeURIComponent(id)}`, { deps: [newerPlans] })
  const plan = data?.approval
  const waits = plan ? plan.status === 'pending' : null
  useEffect(() => {
    if (waits !== null) onSeen(id, waits)
  }, [waits, id, onSeen])
  if (!plan) {
    return error ? (
      <div className="flex flex-wrap items-center gap-x-3">
        <p role="alert" className="text-sm text-fg">The plan could not be read. Nothing changed.</p>
        <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={reload}>Try again</Btn>
        <Way to={`/approvals?id=${encodeURIComponent(id)}`} onLeave={onLeave}>Waiting for your OK</Way>
      </div>
    ) : (
      <p role="status" className="min-h-24 text-sm text-fg-secondary">Reading the plan…</p>
    )
  }
  if (plan.result?.replaced === true) return <p className="text-sm text-fg-secondary">{approvalOutcomeText(plan)}</p>
  return (
    <ul className="border-y border-edge" data-testid="ask-setup-card">
      <SetupPlanRow approval={plan} wishAbove={wishAbove} focused={false} onDecided={() => reload()} />
    </ul>
  )
}
