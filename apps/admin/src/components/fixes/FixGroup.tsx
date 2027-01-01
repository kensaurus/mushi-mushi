/**
 * FILE: apps/admin/src/components/fixes/FixGroup.tsx
 * PURPOSE: One part of the fix queue under its heading (ADR 0169): a filled line with a picture, the number and
 *          what it counts. Ink is your move, blue is being fixed, green has shipped. The heading stays while its
 *          rows scroll. The same on Fixes and in the lists over all apps on a phone.
 */

import type { ReactNode } from 'react'
import { StateMark } from '../bug/StateMark'
import { IconUser } from '../icons'

export type FixGroupTone = 'you' | 'fixing' | 'shipped' | 'plain'

const MARK: Readonly<Record<FixGroupTone, ReactNode>> = {
  you: <span className="fix-group-person"><IconUser size={16} /></span>,
  fixing: <StateMark place="fixing" className="h-5 w-11" />,
  shipped: <StateMark place="live" className="h-5 w-11" />,
  plain: null,
}

export function FixGroup({ tone, title, count, words, mark, after, children, 'data-testid': testId }: {
  tone: FixGroupTone
  /** The part's whole name, for screen readers. */
  title: string
  /** "20+" where the rest was not counted; null where nothing is there, and `words` says so. */
  count: number | string | null
  /** After the number: "need you". */
  words: string
  /** In place of the tone's own picture. */
  mark?: ReactNode
  after?: ReactNode
  children?: ReactNode
  'data-testid'?: string
}) {
  return (
    <section aria-label={title} data-testid={testId}>
      <h3 className="fix-group" data-tone={count === null ? 'plain' : tone}>
        {count === null ? null : <>{mark ?? MARK[tone]}<span className="ground-figure">{count}</span></>}
        {' '}<span className="ground-word">{words}</span>
        {after}
      </h3>
      {children}
    </section>
  )
}

/** "1 needs you", "3 need you". */
export const needYou = (n: number | string) => (n === 1 ? 'needs your decision' : 'need your decision')

/** "2 fixes being written". Not "being fixed": that is every bug whose fix is under way, the ones that wait for you too,
 *  and it stands in the line over this list (ADR 0176). */
export const beingWritten = (n: number | string) => (n === 1 ? 'fix being written' : 'fixes being written')
