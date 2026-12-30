/**
 * FILE: apps/admin/src/components/entry/EntryPage.tsx
 * PURPOSE: The frame of every page a person meets before the console, or beside it: sign in, reset,
 *          confirm, invitation, setup, and the pages that approve a terminal or an editor. The name
 *          on top, then one white panel that answers three questions in this order: what is this
 *          (`title`), what happens (`lead`), what do I press (`children`). `foot` is for ways out.
 *
 *          The panel is the console's own (ADR 0147), so these pages follow its colours in light and
 *          dark. The frame is its own scroller: the app shell clips the page, and a panel taller
 *          than a phone was cut off at the top.
 *
 *          On a phone there is no panel (ADR 0158): the form is the page, white to every edge, from
 *          the top, with 16 px left and right. `actions` then stand at the foot, under the thumb.
 */

import { useEffect, useState, type ReactNode } from 'react'
import brandMark from '../../assets/brand/mushi-mark.webp'
import { usePhone } from '../../lib/phone'
import { SERVER_NAME } from '../../lib/serverName'
import { Card } from '../ui'
import { Sign } from '../signal/Sign'

interface EntryPageProps {
  /** The page's one heading: what this is, or what happened. */
  title?: ReactNode
  /** One or two short sentences under it. */
  lead?: ReactNode
  children?: ReactNode
  /** What to press, last. On a phone it stays at the foot of the screen. */
  actions?: ReactNode
  /** Beside the heading: the field guide, small. */
  figure?: ReactNode
  /** Between the name and the panel: a greeting, a warning about how the person got here. */
  above?: ReactNode
  /** Under the panel: ways out. */
  foot?: ReactNode
  /** Under the name: what Mushi Mushi is, for someone who never saw it. */
  tagline?: ReactNode
  /** Off on a page that speaks for somebody else's app. */
  brand?: boolean
  width?: 'form' | 'wide'
  /** What happened needs to be read out: a failure (`alert`) or a result (`status`). */
  announce?: 'alert' | 'status'
  /** Before the heading of a page that says what happened: still going on, done, not done. */
  mark?: keyof typeof MARK
  /** The page stands inside the console, which has the page's <main> and its scroller. */
  framed?: boolean
  'data-testid'?: string
}

const SPINNER = 'shrink-0 rounded-full border-2 border-edge border-t-fg motion-safe:animate-spin'
const MARK = {
  busy: <span aria-hidden="true" className={`size-5 ${SPINNER}`} />,
  ok: <Sign char="✓" textless className="size-4 text-ok" />,
  no: <Sign char="✕" textless className="size-4 text-danger" />,
} as const

const WIDTH = { form: 'max-w-md', wide: 'max-w-xl' } as const

/**
 * What to press. On a phone it stays at the foot of the screen, edge to edge, over the home bar, and the
 * report launcher keeps clear of it; elsewhere it is where it stands, its buttons side by side.
 */
export function EntryFoot({ children, afterText = false, fill = true, row = false, className = '' }: {
  children: ReactNode
  /** On a page that grants something: the buttons stay after what is granted, so nobody approves it unread. */
  afterText?: boolean
  /** The buttons share the panel's width on a wide screen too. */
  fill?: boolean
  /** Two short buttons stand side by side on a phone, the first one wider. */
  row?: boolean
  className?: string
}) {
  const phone = usePhone()
  const sticks = afterText ? '' : 'phone:sticky phone:bottom-0 phone:z-10 phone:-mx-4 phone:mt-auto phone:bg-surface-raised phone:px-4 phone:pt-2 phone:pb-[var(--safe-3-bottom)]'
  return (
    <div
      data-launcher-clear={phone && !afterText ? 'foot' : undefined}
      className={`flex gap-2 ${row ? 'max-sm:[&>*:first-child]:flex-1' : 'max-sm:flex-col'} sm:flex-wrap sm:items-center ${fill ? 'sm:[&>*]:flex-auto' : ''} ${sticks} ${className}`}
    >
      {children}
    </div>
  )
}

export function EntryPage({ title, lead, children, actions, figure, above, foot, tagline, brand = true, width = 'form', announce, mark, framed = false, 'data-testid': testId }: EntryPageProps) {
  const page = (
    <div data-entry-page="" className={`flex w-full flex-col gap-4 ${WIDTH[width]} max-sm:max-w-none phone:gap-2`}>
      {brand || tagline ? (
        <div className={`text-center ${(framed && !SERVER_NAME) || !brand ? 'phone:hidden' : ''}`}>
          {brand ? (
            <p className="flex items-center justify-center gap-2 text-base font-semibold text-fg phone:h-12 phone:justify-start">
              <img src={brandMark} alt="" width={28} height={28} className="size-7" draggable={false} />
              Mushi Mushi
              {SERVER_NAME ? <span className="min-w-0 wrap-anywhere font-normal text-fg-secondary" data-testid="server-name">{SERVER_NAME}</span> : null}
            </p>
          ) : null}
          {tagline ? <p className="mt-1 text-sm text-fg-secondary phone:hidden">{tagline}</p> : null}
        </div>
      ) : null}
      {above}
      <Card data-testid={testId} className="phone:flex phone:flex-1 phone:flex-col">
        <div className="flex flex-col gap-4 py-2 phone:flex-1 phone:gap-3 phone:pb-0">
          {title || lead ? (
            <div className="flex items-center gap-3">
              <div role={announce} className="min-w-0 flex-1 space-y-1.5">
                {title ? (
                  <h1 className="flex items-center gap-2 text-lg font-semibold leading-snug text-fg text-balance max-sm:text-xl">
                    {mark ? MARK[mark] : null}
                    <span className="min-w-0">{title}</span>
                  </h1>
                ) : null}
                {lead ? <div className="text-sm leading-relaxed text-fg-secondary">{lead}</div> : null}
              </div>
              {figure}
            </div>
          ) : null}
          {children}
          {actions ? <EntryFoot>{actions}</EntryFoot> : null}
        </div>
      </Card>
      {foot}
    </div>
  )
  if (framed) return <div data-page-surface="panels"
    // mushi-mushi-allowlist: part of the screen height, so the panel stands in the middle of a framed page
    className="flex min-h-[60dvh] items-center-safe justify-center phone:min-h-0">{page}</div>
  return (
    <div data-page-surface="panels" className="h-full min-h-0 flex-1 overflow-y-auto">
      <main className="flex min-h-full items-center-safe justify-center p-4 phone:items-stretch phone:pt-[var(--safe-top)] phone:pb-0">{page}</main>
    </div>
  )
}

/** How long a person waits before the page says that it takes longer than usual. */
const SLOW_AFTER_MS = 8_000

/** The page is waiting for an answer: what for, and after a while that it still is. */
export function EntryWaiting({ text, ...frame }: { text: string } & Pick<EntryPageProps, 'framed' | 'brand'>) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <EntryPage {...frame}>
      <div role="status" className="space-y-1.5">
        <p className="flex items-center gap-2 text-sm text-fg">
          <span aria-hidden="true" className={`size-4 ${SPINNER}`} />
          {text}
        </p>
        {slow ? <p className="text-sm text-fg-secondary">This takes longer than usual. Check your connection; the page goes on by itself.</p> : null}
      </div>
    </EntryPage>
  )
}

export interface EntryFact {
  label: string
  value: ReactNode
}

/** Who, which, until when: one line each, so a person can check them before pressing the button. */
export function EntryFacts({ items, 'data-testid': testId }: { items: readonly EntryFact[]; 'data-testid'?: string }) {
  return (
    <dl className="divide-y divide-rule-subtle border-y border-rule-subtle text-sm" data-testid={testId}>
      {items.map((item) => (
        <div key={item.label} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 py-2">
          <dt className="shrink-0 text-fg-secondary">{item.label}</dt>
          <dd className="min-w-0 wrap-anywhere font-medium text-fg">{item.value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** What to do, in order. Each step holds its own part of the page, so nothing is said twice. */
export function EntrySteps({ steps }: { steps: readonly { title: ReactNode; body?: ReactNode }[] }) {
  return (
    <ol className="space-y-5">
      {steps.map((step, i) => (
        <li key={i} className="flex gap-2 text-sm">
          <span className="w-5 shrink-0 font-semibold tabular-nums text-fg-secondary">{i + 1}.</span>
          <div className="min-w-0 flex-1 space-y-3">
            <div className="font-semibold text-fg">{step.title}</div>
            {step.body}
          </div>
        </li>
      ))}
    </ol>
  )
}
