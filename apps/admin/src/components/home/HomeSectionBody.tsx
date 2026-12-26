/**
 * FILE: apps/admin/src/components/home/HomeSectionBody.tsx
 * PURPOSE: One way for every Home section to say "could not read" (a read
 *          failed) and "not connected yet" (with the button that connects
 *          it), so no section shows an empty box or a 0 it never counted.
 */

import { useEntitlements } from '../../lib/useEntitlements'
import type { ReactNode } from 'react'
import { Btn } from '../ui'
import type { HomeSection } from '../../lib/projectHome'
import { semanticBannerTone } from '../../lib/tokens'
import { homeConnectHref } from '../../lib/homeConnectHref'

interface Props<T> {
  section: HomeSection<T>
  /** What the section is about, for the error line ("the release"). */
  what: string
  /** Text shown above the connect button when not connected. */
  notConnectedText: string
  children: (data: T) => ReactNode
}

export function HomeSectionBody<T>({ section, what, notConnectedText, children }: Props<T>) {
  const { canEditProject } = useEntitlements()
  if (section.status === 'error') {
    return (
      <p role="alert" className={`rounded-md border px-3 py-2 text-sm ${semanticBannerTone('danger')}`}>
        Could not read {what} just now. Refresh to try again.
        {section.error ? <span className="mt-0.5 block font-mono text-2xs opacity-80 break-all" data-meta>{section.error}</span> : null}
      </p>
    )
  }
  if (section.status === 'not_connected') {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* One plain line: a dashed box inside the card was a card in a card (sweep 2026-11-18). */}
        <p className="min-w-0 flex-1 text-sm text-fg-muted">{notConnectedText}</p>
        {section.connect && canEditProject && (
          <Btn kind="open" size="sm" variant="ghost" to={homeConnectHref(section.connect)}>
            {section.connect.label}
          </Btn>
        )}
      </div>
    )
  }
  if (section.data == null) return <p className="text-sm text-fg-muted">Nothing to show for {what} yet.</p>
  return <>{children(section.data)}</>
}
