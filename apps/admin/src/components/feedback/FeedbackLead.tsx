/**
 * FILE: apps/admin/src/components/feedback/FeedbackLead.tsx
 * PURPOSE: The first part of Help & support: the answer that waits for you, with the page's filled button,
 *          or in one line how your messages stand.
 */

import { pluralizeWithCount } from '../../lib/format'
import { NoAppState } from '../NoAppState'
import { ProblemRows } from '../problems/ProblemRows'
import { StatusGlyph } from '../signal/StatusGlyph'
import { Btn, RelativeTime } from '../ui'
import type { FeedbackStats } from './types'

/** Open messages the team wrote back on; the page's first action is then to read the newest. */
export const answerWaits = (stats: FeedbackStats): boolean => stats.awaitingReply > 0 && stats.topPriority === 'reply' && stats.topTicketId !== null

function standing({ activeTickets: open, shippedTickets: shipped }: FeedbackStats): string {
  const now = open === 0 ? 'None of your messages is open.' : `${pluralizeWithCount(open, 'message')} ${open === 1 ? 'is' : 'are'} open. The team answers here and by mail.`
  return shipped > 0 ? `${now} ${shipped} shipped.` : now
}

export function FeedbackLead({ stats, onRead }: { stats: FeedbackStats; onRead: (ticketId: string) => void }) {
  if (!stats.hasAnyProject) return <NoAppState layout="banner" fallback="none" purpose="tell us which app a bug or idea is about" />
  // With nothing sent the page is one empty state, which says so.
  if (stats.totalTickets === 0) return null
  if (answerWaits(stats)) {
    const others = stats.awaitingReply - 1
    return (
      <div data-first-section="">
        <ProblemRows
          testId="feedback-answer"
          problems={[
            {
              id: 'answer',
              tone: 'info',
              title: stats.topTicketSubject ? `The team answered: ${stats.topTicketSubject}` : 'The team answered your message',
              detail: (
                <>
                  {stats.latestReplyAt ? <RelativeTime value={stats.latestReplyAt} /> : null}
                  {others > 0 ? ` · ${others} more ${others === 1 ? 'answer' : 'answers'} below` : null}
                </>
              ),
              action: (variant) => (
                <Btn kind="open" size="md" variant={variant} onClick={() => onRead(stats.topTicketId!)}>
                  Read the answer
                </Btn>
              ),
            },
          ]}
        />
      </div>
    )
  }
  return (
    <p className="flex items-start gap-2 text-sm text-fg-secondary" data-first-section="" data-testid="feedback-standing">
      <StatusGlyph tone={stats.activeTickets > 0 ? 'info' : 'ok'} className="mt-1" />
      {standing(stats)}
    </p>
  )
}
