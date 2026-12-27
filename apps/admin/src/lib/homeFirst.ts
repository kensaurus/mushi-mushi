/**
 * FILE: apps/admin/src/lib/homeFirst.ts
 * PURPOSE: The one thing to do first on Home, decided in one place (ADR 0167, 0168). The ground over the page
 *          says it and the list under it starts with the second one. Order: the person's own gates (security
 *          first), then a root cause with a one-click fix, then the most costly thing that needs you, and what
 *          waits in another app last.
 */

import type { PageLead } from './pageContext'
import type { FixFirstItem, NeedsYouItem } from './projectHome'

/** Rows of Needs you before the list ends. */
export const NEEDS_YOU_LIMIT = 5

export type HomeFirst =
  | { from: 'gates' | 'needs_you'; id: string; item: NeedsYouItem }
  | { from: 'fix_first'; id: string; cause: FixFirstItem; fix: Extract<NonNullable<FixFirstItem['fix']>, { kind: 'one_click' }> }

export interface HomeTasks {
  gates: readonly NeedsYouItem[]
  causes: readonly FixFirstItem[]
  items: readonly NeedsYouItem[]
}

/**
 * Rows on a phone about another app. REGRESSION (2026-12-27): "2 bugs need you in Shop" took the headline of an
 * app with a critical bug of its own.
 */
const ELSEWHERE: ReadonlySet<string> = new Set(['gate_connections', 'gate_other_apps'])

export function homeFirst({ gates, causes, items }: HomeTasks): HomeFirst | null {
  const own = gates.find((g) => !ELSEWHERE.has(g.id))
  if (own) return { from: 'gates', id: own.id, item: own }
  const cause = causes[0]
  if (cause?.fix?.kind === 'one_click') return { from: 'fix_first', id: cause.key, cause, fix: cause.fix }
  if (items[0]) return { from: 'needs_you', id: items[0].id, item: items[0] }
  return gates[0] ? { from: 'gates', id: gates[0].id, item: gates[0] } : null
}

/** What waits: the bugs no agent can start on, or the written fixes (server: ROOT_CAUSE_OF_GROUP). */
export function waitingLine({ id, affects: n }: Pick<FixFirstItem, 'id' | 'affects'>): string | null {
  if (n === null || n <= 0) return null
  const what = id === 'autofix_agent_key' ? 'bug' : 'fix'
  return n === 1 ? `1 ${what} waits for this.` : `${n.toLocaleString('en-US')} ${what === 'fix' ? 'fixes' : 'bugs'} wait for this.`
}

/** "5 other things wait below.", or nothing when the first is all there is. */
function othersLine(n: number): string | null {
  return n > 0 ? `${n} other ${n === 1 ? 'thing waits' : 'things wait'} below.` : null
}

const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`)

/**
 * The first task as a sentence. Null for a task that comes with its own steps: they need the list's room, so
 * the list keeps the task whole.
 */
export function homeLead(tasks: HomeTasks, projectId: string, endLine: (iso: string) => string): { lead: PageLead; id: string } | null {
  const first = homeFirst(tasks)
  if (!first) return null
  const others = othersLine(tasks.gates.length + tasks.causes.length + Math.min(tasks.items.length, NEEDS_YOU_LIMIT) - 1)
  if (first.from === 'fix_first') {
    const { cause, fix } = first
    return { id: first.id, lead: { headline: sentence(cause.title), facts: [cause.detail ? sentence(cause.detail) : null, waitingLine(cause), others].filter(Boolean).join(' '), action: { label: fix.label, to: fix.to, projectId } } }
  }
  const { item } = first
  if (item.steps?.length) return null
  // A row whose number has its own column says it here in words: "3 findings."
  const counted = !item.say && item.unit && item.count != null ? `${item.count.toLocaleString('en-US')} ${item.unit}.` : null
  const facts = [item.say?.facts, counted, item.detail ? sentence(item.detail) : null, item.endsAt ? endLine(item.endsAt) : null, others].filter(Boolean).join(' ')
  return {
    id: first.id,
    lead: {
      headline: item.say?.headline ?? sentence(item.text),
      ...(facts ? { facts } : {}),
      ...(item.fact ? { fact: item.fact } : {}),
      action: { label: item.action.label, to: item.action.to, ...(item.action.external ? { external: true } : { projectId }) },
    },
  }
}
