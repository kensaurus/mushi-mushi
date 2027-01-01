/**
 * FILE: apps/admin/src/lib/homeFirst.ts
 * PURPOSE: What needs you, in one order, decided in one place (ADR 0167, 0168, 0176). The picture over Home says the
 *          first, the list under it the rest, and "Needs you" in the menu names the same things on every other page.
 *          Order: failing code checks (no fix can be trusted until they pass), the person's own gates (security first),
 *          a root cause with a one-click fix, the rest by what it costs, a root cause with steps, and what waits in
 *          another app last.
 */

import type { PageLead } from './pageContext'
import type { FixFirstItem, NeedsYouItem } from './projectHome'

/** Rows of Needs you before the list ends. */
const NEEDS_YOU_LIMIT = 5

export type HomeTask =
  | { from: 'gates' | 'needs_you'; id: string; item: NeedsYouItem }
  | { from: 'fix_first'; id: string; cause: FixFirstItem }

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

export const isElsewhere = (task: HomeTask): boolean => ELSEWHERE.has(task.id)

/** Failing code checks: `ci_red` is Home's row, `ci` the reason on All apps (lib/appSignals). */
const CODE_CHECKS: ReadonlySet<string> = new Set(['ci_red', 'ci'])

/** Sorts failing code checks before everything else, for Home, the menu and All apps alike (ADR 0176). */
export const checksFirst = (a: { id: string }, b: { id: string }): number => Number(CODE_CHECKS.has(b.id)) - Number(CODE_CHECKS.has(a.id))

/** Everything that needs you, in the order to do it. */
export function homeTasks({ gates, causes, items }: HomeTasks): HomeTask[] {
  const gate = (item: NeedsYouItem): HomeTask => ({ from: 'gates', id: item.id, item })
  const cause = (c: FixFirstItem): HomeTask => ({ from: 'fix_first', id: c.key, cause: c })
  const oneClick = (c: FixFirstItem) => c.fix?.kind === 'one_click'
  return [
    ...gates.filter((g) => !ELSEWHERE.has(g.id)).map(gate),
    ...causes.filter(oneClick).map(cause),
    ...items.slice(0, NEEDS_YOU_LIMIT).map((item): HomeTask => ({ from: 'needs_you', id: item.id, item })),
    ...causes.filter((c) => !oneClick(c)).map(cause),
    ...gates.filter((g) => ELSEWHERE.has(g.id)).map(gate),
  ].sort(checksFirst)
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
  const all = homeTasks(tasks)
  const first = all[0]
  if (!first) return null
  const others = othersLine(all.length - 1)
  if (first.from === 'fix_first') {
    const { cause } = first
    const fix = cause.fix
    if (fix?.kind !== 'one_click') return null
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
