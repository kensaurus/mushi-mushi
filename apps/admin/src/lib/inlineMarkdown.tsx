/**
 * FILE: apps/admin/src/lib/inlineMarkdown.tsx
 * PURPOSE: The two marks a diagnosis writes inside a sentence, **bold** and `code`, drawn instead of
 *          printed. Everything stays React text, so model output can never become HTML.
 */

import type { ReactNode } from 'react'

export function inlineMarkdown(text: string): ReactNode[] {
  const out: ReactNode[] = []
  const re = /\*\*([^*\n]+)\*\*|`([^`\n]+)`/g
  let last = 0
  let i = 0
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0
    if (at > last) out.push(text.slice(last, at))
    if (m[1] !== undefined) out.push(<strong key={i++} className="font-semibold text-fg">{m[1]}</strong>)
    else out.push(<code key={i++} className="rounded-sm bg-surface-raised px-1 font-mono">{m[2]}</code>)
    last = at + m[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}
