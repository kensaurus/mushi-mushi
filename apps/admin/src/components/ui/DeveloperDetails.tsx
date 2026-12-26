/**
 * FILE: apps/admin/src/components/ui/DeveloperDetails.tsx
 * PURPOSE: The closed group a page keeps for what most people never open:
 *
 *   SettingsFold      a closed group: its name, what it holds, Show
 *   DeveloperDetails  a SettingsFold for endpoints, ids and raw values; it
 *                     remembers per project whether it was opened
 *
 * Settings and the bug page share it (console review 2026-12-18, P1): the bug
 * page's identifiers sit here, folded, instead of as dark code blocks.
 */

import type { ReactNode } from 'react'
import { Btn } from './forms'
import { Card } from './layout'
import { panelIcon } from './titleIcons'
import { usePersistentState } from '../../lib/usePersistentState'

/** A closed group of settings most people never open: its name, what it holds, and Show. */
export function SettingsFold({
  id,
  title,
  holds,
  open,
  onToggle,
  bodyId,
  toggleTestId,
  children,
}: {
  id?: string
  title: string
  holds: readonly string[]
  open: boolean
  onToggle: () => void
  bodyId?: string
  toggleTestId?: string
  /** What it holds, when that belongs in this panel; leave it out when the group opens as panels of its own. */
  children?: ReactNode
}) {
  return (
    <Card id={id} className="@container scroll-mt-6">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        {/* What it holds stands where the rows of the sections above stand (SettingsList). */}
        <div className="min-w-0 flex-1 @4xl:flex @4xl:items-center @4xl:gap-8">
          <h2 className="flex items-center gap-2 @4xl:w-52 @4xl:shrink-0 text-sm font-semibold text-fg">
            {panelIcon(title)}
            {title}
          </h2>
          {holds.length > 0 ? <div className="max-w-sm text-xs text-fg-faint @4xl:max-w-reading">{holds.join(', ')}</div> : null}
        </div>
        <Btn kind="open" glyph="down" size="sm" variant="ghost" aria-expanded={open} aria-controls={bodyId} aria-label={`${open ? 'Hide' : 'Show'} ${title}`} onClick={onToggle} data-testid={toggleTestId}>
          {open ? 'Hide' : 'Show'}
        </Btn>
      </div>
      {open && children ? <div className="mt-3 border-t border-rule-subtle pt-3 phone:-mx-4 phone:px-4">{children}</div> : null}
    </Card>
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
    <SettingsFold title="Developer details" holds={[]} open={open} onToggle={() => setOpen(!open)}>
      {children}
    </SettingsFold>
  )
}
