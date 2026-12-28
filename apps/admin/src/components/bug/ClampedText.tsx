/**
 * FILE: apps/admin/src/components/bug/ClampedText.tsx
 * PURPOSE: A model's text of any length in a small place: a few lines, and "Show all" only when something is cut.
 *          The width decides what is cut, so the box is measured and not the letters counted.
 */

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { inlineMarkdown } from '../../lib/inlineMarkdown'

export function ClampedText({ text, className = '' }: { text: string; className?: string }) {
  return <Clamped shut="line-clamp-4" className={`text-pretty wrap-break-word ${className}`}>{inlineMarkdown(text)}</Clamped>
}

/** The same for more than one paragraph. `shut` is the class that cuts it. */
export function Clamped({ shut, className = '', testId, children }: { shut: string; className?: string; testId?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [cut, setCut] = useState(false)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || open) return
    const read = () => setCut(el.scrollHeight > el.clientHeight + 1)
    read()
    if (typeof ResizeObserver === 'undefined') return
    const seen = new ResizeObserver(read)
    seen.observe(el)
    return () => seen.disconnect()
  }, [children, open])
  return (
    <>
      <div ref={ref} className={`${className} ${open ? '' : shut}`} data-testid={testId}>{children}</div>
      {cut ? (
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="tap text-sm font-medium text-fg underline decoration-edge underline-offset-2 hover:decoration-fg" data-testid="show-all">
          {open ? 'Show less' : 'Show all'}
        </button>
      ) : null}
    </>
  )
}
