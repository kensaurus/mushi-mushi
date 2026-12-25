/**
 * FILE: apps/admin/src/components/ReadOnlyLine.tsx
 * PURPOSE: The one line a viewer reads where a page leaves out the buttons that change something. The
 *          server refuses a viewer's changes, so the page doesn't offer them; the line says why, and
 *          who can help. Nothing for anyone who may change the app, or while the role is unknown.
 */

import { useEntitlements } from '../lib/useEntitlements'
import { IconLock } from './icons'

export const READ_ONLY_LINE = 'You can look at this app, not change it. An owner or admin of your team can give you access.'

/** The line itself, for a page that knows the role from its own data (the app list). */
export function ReadOnlyNote({ className = '' }: { className?: string }) {
  return (
    <p className={`flex items-start gap-1.5 text-sm text-fg-secondary ${className}`} data-testid="read-only-line">
      <span className="mt-0.5 shrink-0" aria-hidden="true"><IconLock size={14} /></span>
      {READ_ONLY_LINE}
    </p>
  )
}

export function ReadOnlyLine() {
  const { canEditProject } = useEntitlements()
  return canEditProject ? null : <ReadOnlyNote />
}
