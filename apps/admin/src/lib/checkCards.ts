/**
 * FILE: apps/admin/src/lib/checkCards.ts
 * PURPOSE: The checks page's rules without its looks: which check comes first, and the one sentence about
 *          them.
 */

import type { BuiltNavItem } from './buildNav'
import type { CheckCardState, CheckCardView } from './checkCardStatus'
import { pluralizeWithCount } from './format'
import type { PageStatusTone } from '../components/ui/page-status'

export interface CheckCard {
  path: string
  item: BuiltNavItem
  view: CheckCardView | null
}

/** Worst first: what failed, then what has findings, then what is unknown, then the rest. */
const STATE_RANK: Record<CheckCardState, number> = {
  failed: 0,
  findings: 1,
  unavailable: 2,
  not_checked: 3,
  not_set_up: 4,
  watching: 5,
  pass: 6,
}

/** Cards worst first; a card still loading keeps its place at the end. */
export function sortCheckCards(cards: readonly CheckCard[]): CheckCard[] {
  return cards
    .map((card, index) => ({ card, index }))
    .sort((a, b) => {
      const ra = a.card.view ? STATE_RANK[a.card.view.state] : 7
      const rb = b.card.view ? STATE_RANK[b.card.view.state] : 7
      return ra - rb || a.index - b.index
    })
    .map((x) => x.card)
}

/** One sentence (the page context summary, and the page's own line when no check needs you): what needs you first, then what is fine. */
export function checksStatus(cards: readonly CheckCard[]): { tone: PageStatusTone; sentence: string } {
  const ready = cards.filter((c) => c.view)
  const failed = ready.filter((c) => c.view!.state === 'failed')
  const findings = ready.filter((c) => c.view!.state === 'findings')
  const pass = ready.filter((c) => c.view!.state === 'pass').length
  const notSetUp = ready.filter((c) => c.view!.state === 'not_set_up').length
  const red = [...failed, ...findings]
  const rest = [
    pass > 0 ? `${pass} ${pass === 1 ? 'passes' : 'pass'}` : null,
    notSetUp > 0 ? `${notSetUp} not set up` : null,
  ].filter(Boolean)
  const restText = rest.length > 0 ? ` ${rest.join(', ')}.` : ''
  const unread = ready.filter((c) => c.view!.state === 'unavailable').length
  if (red.length === 0) {
    // A check Mushi could not read is not a pass: never "nothing needs you" over it.
    if (unread > 0) {
      return {
        tone: 'warn',
        sentence: `Mushi Mushi could not read ${unread === cards.length ? 'your checks' : pluralizeWithCount(unread, 'check')} right now, so ${unread === 1 ? 'its' : 'their'} state is unknown. Reload in a minute.${restText}`,
      }
    }
    if (ready.length < cards.length) return { tone: 'neutral', sentence: 'Reading your checks…' }
    return { tone: pass > 0 ? 'ok' : 'neutral', sentence: `No check needs you right now.${restText}` }
  }
  const names = red.slice(0, 3).map((c) => `${c.item.label} (${c.view!.chip.toLowerCase()})`)
  const more = red.length > 3 ? ` and ${red.length - 3} more` : ''
  return {
    tone: failed.length > 0 ? 'danger' : 'warn',
    sentence: `${pluralizeWithCount(red.length, 'check')} ${red.length === 1 ? 'needs' : 'need'} you: ${names.join(', ')}${more}.${restText}`,
  }
}
