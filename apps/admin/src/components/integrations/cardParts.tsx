/**
 * FILE: apps/admin/src/components/integrations/cardParts.tsx
 * PURPOSE: What every connection card shares: its head, the word of an icon button on a phone, and
 *          where the keyboard focus goes after Pause and Resume.
 */

import { useEffect, useRef, type ReactNode, type RefObject } from 'react'

/**
 * A card's head: its state with the next step, then its other buttons at the right, or under it on a
 * narrow card. The drawer's title shows the logo and the name, so here the name is only spoken.
 */
export function CardHead({
  name,
  status,
  statusRef,
  raw,
  note,
  children,
}: {
  name: string
  status: ReactNode
  statusRef?: RefObject<HTMLDivElement | null>
  /** The check's own message, as a tooltip. */
  raw?: string
  /** What else is known about the connection: the workspace, what the tool is for. */
  note?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
      <div className="min-w-0 flex-1 basis-64 space-y-1">
        <h3 className="sr-only">{name}</h3>
        <div ref={statusRef} title={raw}>{status}</div>
        {note}
      </div>
      <div className="flex max-w-full flex-wrap items-center gap-2">{children}</div>
    </div>
  )
}

/** The word of an icon button on a phone, where no tooltip says it. */
export function PhoneWord({ children }: { children: string }) {
  return <span className="sm:hidden">{children}</span>
}

/**
 * Pause and Resume sit in different places, so the pressed button is gone (or has become "Test now")
 * once the change is saved. The focus goes to the one that undoes it, unless the person moved on.
 * Mark the Pause button with `data-pause`; Resume is the button of the status row.
 */
export function usePauseFocus(paused: boolean, onPress: () => void) {
  const card = useRef<HTMLDivElement>(null)
  const statusRow = useRef<HTMLDivElement>(null)
  const pressed = useRef(false)
  useEffect(() => {
    if (!pressed.current) return
    pressed.current = false
    const at = document.activeElement
    if (at && at !== document.body && !statusRow.current?.contains(at)) return
    const next = paused ? statusRow.current?.querySelector('button') : card.current?.querySelector<HTMLButtonElement>('button[data-pause]')
    next?.focus()
  }, [paused])
  return {
    card,
    statusRow,
    press: () => {
      pressed.current = true
      onPress()
    },
  }
}
