/**
 * FILE: apps/admin/src/components/settings/SettingsRow.tsx
 * PURPOSE: The building blocks every Settings tab is made of, so each tab is
 *          one panel per topic holding a clean list of rows (ADR 0147):
 *
 *   SettingsList     one section per topic, rows divided by a hairline. Where there is room its name
 *                    stands in a column at the left, so a control stays near the name it belongs to
 *   SettingsRow      what it is and one 12 px line on the left, its control on
 *                    the right; a form that needs the room goes underneath
 *   Readout          a form's saved values in words, for who may not change them
 *   SettingValue     the saved choice in words, for someone who may not change it
 *   RowStatus        the shared ConnectionStatus chip plus the reason in
 *                    readable text
 *
 * SettingsFold and DeveloperDetails (closed groups) live in components/ui/DeveloperDetails.tsx.
 *
 * No panel inside a panel: rows are separated by a divider, never boxed, and
 * nothing stands before a row's name, so every name starts at the same place. A panel's icon stands
 * before its title, and a service's logo beside its value (ui/titleIcons).
 */

import type { ReactNode } from 'react'
import { Card, InfoHint } from '../ui'
import { PanelErrorBoundary } from '../PanelErrorBoundary'
import { panelIcon } from '../ui/titleIcons'
import { ConnectionStatus, type ConnectionState } from '../ui/ConnectionStatus'
import { StatusMark, StatusPill, type RunStatus } from '../signal/StatusMark'

/**
 * Rows with a hairline between them. On a phone a section is a panel to the screen's edges, so its
 * lines run to them and the 16 px stand in the row; on a wide screen the section has no edge to meet.
 */
const SETTINGS_ROWS = 'divide-y divide-rule-subtle phone:-mx-4 phone:[&>*]:px-4'

/** The panel's icon (ui/titleIcons), with the gap its title needs. */
function PanelGlyph({ title }: { title: string }) {
  const glyph = panelIcon(title)
  return glyph ? <span className="mr-1 inline-flex h-lh shrink-0 items-center" aria-hidden="true">{glyph}</span> : null
}

export function SettingsList({
  title,
  description,
  action,
  children,
  id,
}: {
  title: string
  /**
   * What this group is for. A plain string sits behind an (i) in the header:
   * every section opened with an intro sentence, eight on General and five
   * lines for Voice at 390 px, before the rows said it again (round-3 review
   * 2026-11-19). A node (already one line + its own (i)) sits beside the title.
   */
  description?: ReactNode
  action?: ReactNode
  children: ReactNode
  id?: string
}) {
  const hint = typeof description === 'string' ? description : null
  return (
    <Card id={id} className="@container scroll-mt-6">
      <div className="@4xl:flex @4xl:gap-8">
        <div className="mb-3 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 @4xl:mb-0 @4xl:w-52 @4xl:shrink-0 @4xl:content-start">
          {/* A name on two lines: its icon stands at the first, its (i) after the last word. */}
          <h2 className="section-title flex items-start gap-1">
            <PanelGlyph title={title} />
            <span className="min-w-0">
              {title}
              {hint ? <span className="ml-1 inline-flex align-middle"><InfoHint content={hint} /></span> : null}
            </span>
          </h2>
          {description && !hint ? <span className="text-xs text-fg-faint">{description}</span> : null}
          {action ? <div className="ml-auto flex max-w-full shrink-0 items-center gap-2 max-sm:flex-wrap max-sm:has-[>*+*]:ml-0 @4xl:mt-1 @4xl:ml-0 @4xl:flex-wrap">{action}</div> : null}
        </div>
        <div className={`${SETTINGS_ROWS} border-t border-rule-subtle phone:-mb-3 @4xl:min-w-0 @4xl:flex-1 @4xl:border-t-0 @4xl:[&>[data-settings-row]:first-child]:pt-0`}>
          {/* Rows that break say so under their own name; the other sections stay. */}
          <PanelErrorBoundary label={title} headed>{children}</PanelErrorBoundary>
        </div>
      </div>
    </Card>
  )
}

/**
 * A form's saved values in words, for someone who may not change them: each field's label and what is
 * saved, where the fields would be. An empty value reads "Not set", never a blank or a greyed box.
 */
export function Readout({ items }: { items: ReadonlyArray<readonly [label: string, value: ReactNode] | null | false> }) {
  return (
    <dl className="space-y-1 text-sm" data-testid="settings-readout">
      {items
        .filter((x): x is readonly [string, ReactNode] => Boolean(x))
        .map(([label, value]) => (
          <div key={label} className="flex flex-wrap justify-between gap-x-4">
            <dt className="text-fg-secondary">{label}</dt>
            <dd className="min-w-0 text-right font-medium break-words whitespace-pre-line text-fg">{value === '' || value == null ? 'Not set' : value}</dd>
          </div>
        ))}
    </dl>
  )
}

/** The saved words that are a state: each gets its mark, so a list of them is read without reading. */
const VALUE_MARK: Readonly<Record<string, RunStatus>> = { On: 'passed', Off: 'idle', 'Not set': 'idle' }
const IS_FIGURE = /^\$?\d[\d.,]*%?$/

/**
 * A saved choice in words: what a viewer sees in place of a control that would not move for them. It is
 * one step larger than the row's name, a number in the console's figures: the value is what they came for.
 */
export function SettingValue({ children, 'data-testid': testId = 'setting-value' }: { children: ReactNode; 'data-testid'?: string }) {
  const words = typeof children === 'number' ? String(children) : typeof children === 'string' ? children : null
  if (words && IS_FIGURE.test(words)) {
    return <span className="ground-figure text-fg" data-testid={testId}>{words}</span>
  }
  const mark = words ? VALUE_MARK[words] : undefined
  return (
    <span className={`text-base font-semibold [&>code]:text-sm [&>code]:font-medium ${mark ? 'inline-flex items-center gap-1.5' : ''} ${mark === 'idle' ? 'text-fg-secondary' : 'text-fg'}`} data-testid={testId}>
      {mark ? <StatusMark status={mark} size={14} /> : null}
      {children}
    </span>
  )
}

export interface RowStatusValue {
  state: ConnectionState
  label?: string
  detail?: string
  /** The last good check is too old to count: ○ "Not checked", not ✕. */
  stale?: boolean
  expiresAt?: string | null
  /** Draw this mark instead of the state's (a replaced key is grey ⊘, not red ✕). */
  mark?: RunStatus
}

/**
 * The mark a row draws. A configured connection nobody tested reads grey
 * "not checked", never a green ✓ (round-2 review 2026-11-18: "✓ Connected ·
 * not checked yet"); a caller's own mark wins.
 * @internal Exported for tests.
 */
export function rowStatusMark(status: RowStatusValue): { status: RunStatus; label: string } | null {
  if (status.mark) return { status: status.mark, label: status.label ?? '' }
  if (status.state === 'checking' && !status.label) return { status: 'idle', label: 'Connected · not checked yet' }
  return null
}

function RowStatus({ status }: { status: RowStatusValue }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      {(() => {
        const mark = rowStatusMark(status)
        return mark ? (
          <StatusPill status={mark.status} label={mark.label || undefined} />
        ) : (
          <ConnectionStatus state={status.state} label={status.label} stale={status.stale} expiresAt={status.expiresAt} />
        )
      })()}
      {status.detail ? (
        <span className="text-xs text-fg-faint" title={typeof status.detail === 'string' ? status.detail : undefined}>
          {/* "Verified 19h ago · last used 4m ago" is two facts, drawn as two (text walls round 4). */}
          {typeof status.detail === 'string' && status.detail.includes(' · ')
            ? status.detail.split(' · ').map((part, i) => (
                <span key={i}>
                  {i > 0 ? <span className="text-fg-faint"> · </span> : null}
                  <span className="tabular-nums">{part}</span>
                </span>
              ))
            : status.detail}
        </span>
      ) : null}
    </div>
  )
}

export function SettingsRow({
  id,
  title,
  purpose,
  tag,
  note,
  status,
  action,
  children,
  below,
}: {
  id?: string
  title: ReactNode
  /** One plain-English line: what this does for you. */
  purpose?: ReactNode
  /**
   * Two to four words that name the row's job; the purpose then sits in the (i) (text walls rounds 3
   * and 5, owner 2026-12-15): without it a row whose purpose moved there showed nothing under its title.
   */
  tag?: string
  /** A second 12 px line: who may change it, or what the choice leaves out. */
  note?: ReactNode
  status?: RowStatusValue | ReactNode
  /** The control, at the row's right edge: a switch, a choice, a button. */
  action?: ReactNode
  /** Fields that belong to this row, in the column on the right. */
  children?: ReactNode
  /** A form or a list that needs the whole width, under the row. */
  below?: ReactNode
}) {
  // The purposes that already had an (i) (a lead sentence plus more): now wholly in it, no line on screen.
  // A row with a `tag` always shows the tag and keeps its purpose in the (i), short or long (text
  // walls round 5); without one, only a long purpose moves into the (i).
  const longPurpose = typeof purpose === 'string' && (Boolean(tag) || splitPurpose(purpose).more != null)
  const statusNode =
    status && typeof status === 'object' && 'state' in (status as RowStatusValue) ? (
      <RowStatus status={status as RowStatusValue} />
    ) : (
      (status as ReactNode)
    )
  return (
    // ADR 0147: the name and its one line on the left, the control at the right edge. Fields take a
    // column of one width, so they start and end at the same place down the panel.
    <div id={id} className="scroll-mt-6 py-3" data-settings-row="">
      <div className={children ? 'lg:flex lg:items-start lg:gap-6' : 'flex flex-wrap items-center gap-x-6 gap-y-2 max-sm:has-[[role=switch]]:flex-nowrap'}>
        <div className="min-w-0 flex-1 max-sm:basis-full">
          {/* A plain purpose sits in the (i) beside the title (text walls round 2, owner 2026-12-15); a node (a link, a value) stays a line.
              The row keeps one control either way, as before (ADR 0069 control budget). */}
          <h3 className="flex items-center gap-1 text-sm font-semibold text-fg">
            {title}
            {longPurpose ? <InfoHint content={purpose as string} /> : null}
          </h3>
          {/* The (i)'s accessible name carries the long purpose to screen readers; no second copy.
              Its short tag stays on screen, so the row still says what it is for. */}
          {longPurpose ? (
            tag ? <div className="max-w-md text-xs text-fg-faint" data-testid="settings-row-tag">{tag}</div> : null
          ) : purpose ? (
            <RowPurpose purpose={purpose} />
          ) : null}
          {note ? <div className="max-w-md text-xs text-fg-faint">{note}</div> : null}
          {statusNode ? <div className="mt-1 max-w-md">{statusNode}</div> : null}
        </div>
        {children ? (
          <div className="mt-2 min-w-0 space-y-2 lg:mt-0 lg:w-md lg:shrink-0">
            {action ? <div className="flex flex-wrap items-center gap-2 lg:justify-end">{action}</div> : null}
            {children}
          </div>
        ) : action ? (
          // A switch stays at the row's right edge on a phone too; a button or a choice takes the next line.
          <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2 max-sm:has-[[role=switch]]:shrink-0 sm:justify-end">{action}</div>
        ) : null}
      </div>
      {below ? <div className="mt-3 space-y-2.5 empty:hidden">{below}</div> : null}
    </div>
  )
}

/**
 * A row's purpose, one short line. Settings ran to 4,477px because many rows
 * carried two or three sentences; a longer purpose now shows its first
 * sentence and keeps the rest behind an (i) (fresh-eyes 2026-11-18).
 * @internal Exported for tests.
 */
export function splitPurpose(purpose: string): { lead: string; more: string | null } {
  const text = purpose.trim()
  // A sentence ends at . ! ? followed by a capital or digit, so "e.g. the" does not split.
  const m = /^(.+?[.!?])\s+([A-Z0-9"“(][\s\S]*)$/.exec(text)
  if (!m || text.length <= 90) return { lead: text, more: null }
  return { lead: m[1], more: m[2] }
}

function RowPurpose({ purpose }: { purpose: ReactNode }) {
  if (typeof purpose !== 'string') return <div className="max-w-md text-xs text-fg-faint">{purpose}</div>
  const { lead, more } = splitPurpose(purpose)
  return (
    <div className="flex max-w-md items-start gap-1 text-xs text-fg-faint" data-testid="settings-row-purpose">
      <span className="min-w-0">{lead}</span>
      {more ? <span className="shrink-0"><InfoHint content={more} /></span> : null}
    </div>
  )
}
