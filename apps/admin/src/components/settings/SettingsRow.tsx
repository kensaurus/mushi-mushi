/**
 * FILE: apps/admin/src/components/settings/SettingsRow.tsx
 * PURPOSE: The building blocks every Settings tab is made of, so each tab is
 *          one card holding a clean list of rows (docs/DESIGN-SYSTEM.md,
 *          "Console pages"):
 *
 *   SettingsList     one card per topic, rows divided by a hairline
 *   SettingsRow      icon · name · one-line purpose · status · the one action,
 *                    with an optional body (form fields) underneath
 *   RowStatus        the shared ConnectionStatus chip plus the reason in
 *                    readable text
 *   DeveloperDetails a collapsed disclosure at the bottom of a page for
 *                    endpoints and raw values; remembers if it was opened
 *
 * No card inside a card: rows are separated by a divider, never boxed.
 */

import type { ReactNode } from 'react'
import { DisclosurePanel, InfoHint, Section } from '../ui'
import { ConnectionStatus, type ConnectionState } from '../ui/ConnectionStatus'
import { StatusPill, type RunStatus } from '../signal/StatusMark'
import { usePersistentState } from '../../lib/usePersistentState'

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
   * 2026-11-19). A node (already one line + its own (i)) still renders inline.
   */
  description?: ReactNode
  action?: ReactNode
  children: ReactNode
  id?: string
}) {
  const hint = typeof description === 'string' ? description : null
  return (
    <div id={id} className={id ? 'scroll-mt-6' : undefined}>
      <Section
        title={title}
        action={
          hint || action ? (
            <>
              {hint ? <InfoHint content={hint} /> : null}
              {action}
            </>
          ) : undefined
        }
      >
        {description && !hint ? <p className="-mt-1 mb-1 text-sm text-fg-muted">{description}</p> : null}
        <div className="divide-y divide-edge-subtle">{children}</div>
      </Section>
    </div>
  )
}

export interface RowStatusValue {
  state: ConnectionState
  label?: string
  detail?: string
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

export function RowStatus({ status }: { status: RowStatusValue }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      {(() => {
        const mark = rowStatusMark(status)
        return mark ? (
          <StatusPill status={mark.status} label={mark.label || undefined} />
        ) : (
          <ConnectionStatus state={status.state} label={status.label} expiresAt={status.expiresAt} />
        )
      })()}
      {status.detail ? (
        <span className="line-clamp-1 text-sm text-fg-secondary" title={typeof status.detail === 'string' ? status.detail : undefined}>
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
  icon,
  title,
  purpose,
  tag,
  status,
  action,
  children,
}: {
  id?: string
  /** A BrandIcon for a service, or a console icon for a Mushi setting. */
  icon?: ReactNode
  title: ReactNode
  /** One plain-English line: what this does for you. */
  purpose?: ReactNode
  /**
   * Two to four words that name the row's job; the purpose then sits in the (i) (text walls rounds 3
   * and 5, owner 2026-12-15): without it a row whose purpose moved there showed nothing under its title.
   */
  tag?: string
  status?: RowStatusValue | ReactNode
  /** The one obvious action. */
  action?: ReactNode
  /** Fields or details that belong to this row. */
  children?: ReactNode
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
    // ADR 0099: a settings row is two columns from lg up (what it is on the
    // left, its controls on the right), so a page of settings reads as one
    // ruled form instead of a tall stack.
    <div id={id} className="scroll-mt-6 py-2.5 lg:flex lg:items-start lg:gap-8">
      <div className="flex min-w-0 items-start gap-2.5 lg:w-80 lg:shrink-0">
        {icon ? (
          <span
            // The row's title already names the service.
            aria-hidden="true"
            className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center text-fg-muted [&>svg]:h-4 [&>svg]:w-4"
          >
            {icon}
          </span>
        ) : null}
        <div className="min-w-0 flex-1">
          {/* A plain purpose sits in the (i) beside the title (text walls round 2, owner 2026-12-15); a node (a link, a value) stays a line. */}
          {/* A long purpose sits in the (i) beside the title (text walls round 2); a short one stays a line.
              The row keeps one control either way, as before (ADR 0069 control budget). */}
          <h3 className="flex items-center gap-1 text-sm font-medium text-fg">
            {title}
            {longPurpose ? <InfoHint content={purpose as string} /> : null}
          </h3>
          {/* The (i)'s accessible name carries the long purpose to screen readers; no second copy.
              Its short tag stays on screen, so the row still says what it is for. */}
          {longPurpose ? (
            tag ? <p className="mt-0.5 text-sm text-fg-muted" data-testid="settings-row-tag">{tag}</p> : null
          ) : purpose ? (
            <RowPurpose purpose={purpose} />
          ) : null}
          {statusNode ? <div className="mt-1">{statusNode}</div> : null}
        </div>
      </div>
      {action || children ? (
        <div className={`mt-2 min-w-0 flex-1 space-y-2.5 lg:mt-0 ${icon ? 'max-lg:pl-7.5' : ''}`}>
          {action ? <div className="flex flex-wrap items-center gap-2 lg:justify-end">{action}</div> : null}
          {children}
        </div>
      ) : null}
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
  if (typeof purpose !== 'string') return <p className="mt-0.5 text-sm text-fg-muted">{purpose}</p>
  const { lead, more } = splitPurpose(purpose)
  return (
    <p className="mt-0.5 flex items-start gap-1 text-sm text-fg-muted" data-testid="settings-row-purpose">
      <span className="min-w-0">{lead}</span>
      {more ? <span className="mt-0.5 shrink-0"><InfoHint content={more} /></span> : null}
    </p>
  )
}

/**
 * Endpoints, ids and raw values a developer may want, out of everyone
 * else's way. Collapsed until opened; remembers the choice per project.
 */
export function DeveloperDetails({
  storageKey,
  projectId,
  children,
}: {
  storageKey: string
  projectId?: string | null
  children: ReactNode
}) {
  const [open, setOpen] = usePersistentState(`${storageKey}:dev-details-open`, false, {
    projectId,
    validate: (v): v is boolean => typeof v === 'boolean',
  })
  return (
    <DisclosurePanel
      title={<span>Developer details</span>}
      // The hint hides on a phone: next to the title it centred and wrapped onto 3 lines (2026-11-18).
      trailing={<span className="hidden text-xs font-normal text-fg-muted sm:inline">Endpoints and raw values</span>}
      open={open}
      onOpenChange={setOpen}
    >
      {children}
    </DisclosurePanel>
  )
}
