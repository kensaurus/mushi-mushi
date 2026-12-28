/**
 * FILE: apps/admin/src/components/home/TaskCell.tsx
 * PURPOSE: The filled cell a task on Home starts with (ADR 0169): how many wait, or a sign where nothing was
 *          counted. Red is broken now, blue is an update, the rest is sage. The words beside it say the same, so
 *          the cell is not read out.
 */

import type { FixFirstItem, NeedsYouItem } from '../../lib/projectHome'
import { StatusGlyph, type SignalTone } from '../signal/StatusGlyph'

/** What is broken at this moment, not only waiting. */
const BROKEN: ReadonlySet<string> = new Set(['ci_red', 'site_broken'])

/** How much it costs to leave it: the server's own impact order, as the shared mark. */
export function needTone(item: Pick<NeedsYouItem, 'id' | 'impact'>): SignalTone {
  if (item.impact >= 90 || BROKEN.has(item.id)) return 'danger'
  return item.impact >= 60 || item.id.startsWith('gate_') ? 'warn' : 'info'
}

export const CAUSE_TONE: Record<FixFirstItem['severity'], SignalTone> = { critical: 'danger', warn: 'warn', info: 'info' }

/** What a count means, where the server sends the count alone: "need you" is not "stuck", which the picture counts. */
export const NEED_DETAIL: Readonly<Record<string, string>> = { fixes_need_you: 'A fix to review, or a decision only you can make.' }

const number = (n: number) => n.toLocaleString('en-US')

/**
 * The number the cell shows, and the row's words without it. Null for a count that nothing beside it explains: a
 * number alone says nothing. `heard`: what a screen reader is told in place of the cell.
 */
export function needCount({ count, unit, text, detail }: Pick<NeedsYouItem, 'count' | 'unit' | 'text' | 'detail'>): { shown: string | null; text: string; heard: string | null } {
  if (count == null) return { shown: null, text, heard: null }
  const n = number(count)
  if (text.startsWith(`${n} `)) return { shown: n, text: text.slice(n.length + 1), heard: `${n} ` }
  if (unit) return { shown: n, text, heard: `${n} ${unit}: ` }
  return { shown: detail?.startsWith(`${n} `) ? n : null, text, heard: null }
}

export function TaskCell({ tone, shown = null, id }: { tone: SignalTone; shown?: string | null; id?: string }) {
  return (
    <span className="task-cell" data-tone={tone} data-testid="task-cell" aria-hidden="true">
      {shown !== null ? <span className="ground-figure">{shown}</span>
        : id && BROKEN.has(id) ? <Stroke d="M4 4l12 12M16 4 4 16" />
        : id === 'sdk_upgrade' ? <Stroke d="M4 13l6-6 6 6" />
        : <StatusGlyph tone={tone} className="size-4!" />}
    </span>
  )
}

const Stroke = ({ d }: { d: string }) => (
  <svg viewBox="0 0 20 20" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={3.2} strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
)
