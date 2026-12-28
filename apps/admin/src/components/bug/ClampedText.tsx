/**
 * FILE: apps/admin/src/components/bug/ClampedText.tsx
 * PURPOSE: A model's text of any length in a small place: a few lines, and "Show all" only when something is cut.
 *          The width decides what is cut, so the box is measured and not the letters counted.
 */

import { useLayoutEffect, useRef, useState } from 'react'
import { inlineMarkdown } from '../../lib/inlineMarkdown'

export function ClampedText({ text, className = '' }: { text: string; className?: string }) {
  const ref = useRef<HTMLParagraphElement>(null)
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
  }, [text, open])
  return (
    <>
      <p ref={ref} className={`text-pretty wrap-break-word ${open ? '' : 'line-clamp-4'} ${className}`}>{inlineMarkdown(text)}</p>
      {cut ? (
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="tap text-sm font-medium text-fg underline decoration-edge underline-offset-2 hover:decoration-fg" data-testid="show-all">
          {open ? 'Show less' : 'Show all'}
        </button>
      ) : null}
    </>
  )
}
