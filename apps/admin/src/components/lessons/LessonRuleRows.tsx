/**
 * FILE: apps/admin/src/components/lessons/LessonRuleRows.tsx
 * PURPOSE: Rules in use as dense rows (console UX overhaul, 2026-11-19; they were tall cards):
 *
 *   ▲ Critical  Never call the payments API without an idempotency key…  [More]   Seen 12× ▇▇▇░   ⋯  ›
 *                                                                                  Last seen 3d
 *
 *   - severity is a glyph and its word (the glyph alone below 1024 px; critical ▲ red, warning ◆ amber, note ■ blue);
 *   - "Seen N×" names the count; the bar beside it is that count on one scale for the whole list;
 *   - "Last seen" names the age (when a report last reinforced the rule);
 *   - the rule is clamped to 2 lines with "More" to expand in place; › opens the full detail;
 *   - a lesson no owner or admin has approved says "Waiting for approval" and offers Approve:
 *     agents don't see it until then (ADR 0089). With `selected`, an owner or admin ticks
 *     waiting rows and approves them together from the bar above the list.
 */

import { useState } from 'react'
import { Btn, RelativeTime } from '../ui'
import { IconChevronRight } from '../icons'
import { BarCell } from '../signal/BarCell'
import { MoreActionsMenu } from '../signal/MoreActionsMenu'
import { StatusGlyph, type SignalTone } from '../signal/StatusGlyph'
import { StatusMark } from '../signal/StatusMark'

export interface LessonRuleRow {
  id: string
  rule_text: string
  anti_pattern: string | null
  severity: 'info' | 'warn' | 'critical'
  frequency: number
  last_reinforced_at: string
  retired_at: string | null
  /** Null: waiting for an owner or admin; agents don't see it. */
  approved_at?: string | null
}

/** Active and not approved yet. */
export function lessonWaitsForApproval(row: Pick<LessonRuleRow, 'approved_at' | 'retired_at'>): boolean {
  return !row.retired_at && !row.approved_at
}

/**
 * The row's second action, named for what it does (2026-12-04: a waiting lesson
 * offered "Retire", as if it had been in use): Reject a waiting lesson, Retire
 * an approved one, Restore a retired one.
 */
export function lessonRemoveVerb(row: Pick<LessonRuleRow, 'approved_at' | 'retired_at'>): 'Reject' | 'Retire' | 'Restore' {
  if (row.retired_at) return 'Restore'
  return lessonWaitsForApproval(row) ? 'Reject' : 'Retire'
}

/** @internal Exported for tests. A rule's severity as a glyph tone and a word. */
export function lessonSeverity(severity: string): { tone: SignalTone; word: string } {
  if (severity === 'critical') return { tone: 'danger', word: 'Critical' }
  if (severity === 'warn') return { tone: 'warn', word: 'Warning' }
  return { tone: 'info', word: 'Note' }
}

/** @internal Exported for tests. The shared top of the "seen N×" bars (at least 1). */
export function seenScale(rows: ReadonlyArray<{ frequency: number }>): number {
  return Math.max(1, ...rows.map((r) => (Number.isFinite(r.frequency) ? r.frequency : 0)))
}

export function LessonRuleRows<T extends LessonRuleRow>({
  rows,
  retiring,
  canEdit,
  onRetire,
  onOpen,
  approving = null,
  onApprove,
  canApprove = canEdit,
  selected,
  onToggleSelect,
  appOf,
}: {
  rows: readonly T[]
  retiring: string | null
  canEdit: boolean
  onRetire: (row: T) => void
  onOpen: (row: T) => void
  approving?: string | null
  onApprove?: (row: T) => void
  /** Owners and admins only; everyone else reads that the lesson waits. */
  canApprove?: boolean
  /** Waiting rows ticked for "Approve selected"; with onToggleSelect, waiting rows get a checkbox. */
  selected?: ReadonlySet<string>
  onToggleSelect?: (row: T) => void
  /** All apps: the app each lesson belongs to, shown above its rule. */
  appOf?: (row: T) => string | null
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const max = seenScale(rows)
  // The bar's "Approve all" is the page's main action; it is not there for one waiting lesson, so that row has it.
  const approveWeight = rows.filter(lessonWaitsForApproval).length === 1 ? 'primary' : 'ghost'
  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  return (
    <ul className="list-none divide-y divide-rule-subtle border-t border-rule-subtle p-0" data-testid="lesson-rule-rows">
      {rows.map((r) => {
        const sev = lessonSeverity(r.severity)
        const open = expanded.has(r.id)
        const waiting = lessonWaitsForApproval(r)
        return (
          <li key={r.id} className={`-mx-2 flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1 px-2 py-2 lg:flex-nowrap ${waiting ? 'bg-warn-muted' : 'hover:bg-surface-hover'}`} data-testid="lesson-rule-row" data-severity={r.severity} data-waiting={waiting ? 'true' : undefined}>
            {selected && onToggleSelect && canApprove ? (
              waiting ? (
                <input
                  type="checkbox"
                  className="mt-1 h-3.5 w-3.5 shrink-0 rounded-sm border-edge bg-surface-raised accent-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                  checked={selected.has(r.id)}
                  onChange={() => onToggleSelect(r)}
                  aria-label={`Select to approve: ${r.rule_text.slice(0, 80)}`}
                  data-testid="lesson-select"
                />
              ) : (
                <span className="w-3.5 shrink-0" aria-hidden="true" />
              )
            ) : null}
            <span className="mt-0.5 inline-flex shrink-0 items-center gap-1.5 text-sm font-medium text-fg lg:w-20" title={sev.word}>
              <StatusGlyph tone={r.retired_at ? 'off' : sev.tone} label={sev.word} />
              <span aria-hidden="true" className="max-lg:hidden">{sev.word}</span>
            </span>
            <div className="min-w-0 flex-1 basis-40 lg:basis-auto">
              {appOf && appOf(r) ? (
                <p className="text-xs font-semibold text-fg-secondary" data-testid="lesson-app">
                  {appOf(r)}
                </p>
              ) : null}
              <div className="flex max-w-3xl items-end gap-x-3">
              <p className={`min-w-0 text-sm font-medium text-fg ${open ? 'whitespace-pre-line' : 'line-clamp-2'}`} data-testid="lesson-rule-text">
                {r.rule_text}
              </p>
              {r.rule_text.length > 140 || r.anti_pattern ? (
                <button
                  type="button"
                  className="tap shrink-0 text-sm font-medium text-fg-secondary underline decoration-dotted underline-offset-2 hover:text-fg"
                  aria-expanded={open}
                  onClick={() => toggle(r.id)}
                >
                  {open ? 'Less' : 'More'}
                </button>
              ) : null}
              </div>
              {waiting ? (
                <p className="mt-0.5 flex items-center gap-1.5 text-sm font-semibold text-warn-foreground" data-testid="lesson-waiting">
                  <StatusMark status="waiting" />
                  {canApprove ? 'Waiting for approval.' : 'Waiting for an owner or admin to approve.'}{" Agents don't see it yet."}
                </p>
              ) : null}
              {open && r.anti_pattern ? <p className="mt-0.5 text-sm text-fg-secondary">Avoid: {r.anti_pattern}</p> : null}
            </div>
            {/* Below 1024 px the facts and the buttons take a line of their own: beside the rule they pushed the page 52 px sideways. */}
            <div className="flex shrink-0 items-start gap-3 max-lg:w-full max-lg:flex-wrap max-lg:items-center max-lg:justify-end phone:gap-0.5">
            {/* How often and how long ago stand under each other, so the row is as high as its rule. */}
            <span className="flex shrink-0 flex-col items-end gap-0.5 max-lg:mr-auto max-lg:items-start max-lg:pl-6">
              <span className="inline-flex" title={`Seen ${r.frequency} ${r.frequency === 1 ? 'time' : 'times'}. A longer bar was seen more often.`}>
                <BarCell value={r.frequency} max={max} text={<span className="text-sm font-semibold">Seen <span className="ground-figure">{r.frequency}×</span></span>} tone="info" widthClass="w-14" />
              </span>
              <span className="text-sm whitespace-nowrap text-fg-secondary tabular-nums" title="When a report last reinforced this rule">
                Last seen <RelativeTime value={r.last_reinforced_at} />
              </span>
            </span>
            {waiting && onApprove && canApprove ? (
              <Btn kind="save"
                size="sm"
                variant={approveWeight}
                className="shrink-0"
                disabled={approving === r.id}
                loading={approving === r.id}
                title="Let agents read this lesson."
                onClick={() => onApprove(r)}
              >
                Approve
              </Btn>
            ) : null}
            {/* Retiring is rare: it waits in ⋯, so seven red buttons do not outshout seven rules (ADR 0147). */}
            {canEdit ? <MoreActionsMenu
              label={r.rule_text.slice(0, 60)}
              testId="lesson-row-more"
              actions={[
                {
                  key: 'remove',
                  label: lessonRemoveVerb(r),
                  danger: !r.retired_at,
                  busy: retiring === r.id,
                  title: r.retired_at ? 'Use this rule again' : waiting ? 'Agents never read this lesson' : 'Stop using this rule',
                  onSelect: () => onRetire(r),
                },
              ]}
            /> : null}
            <button
              type="button"
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-sm border border-edge-subtle bg-surface-raised text-fg-secondary hover:bg-surface-overlay hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 phone:size-11 phone:border-0 phone:bg-transparent"
              aria-label="Open rule details"
              onClick={() => onOpen(r)}
            >
              <IconChevronRight size={16} />
            </button>
            </div>
          </li>
        )
      })}
    </ul>
  )
}
