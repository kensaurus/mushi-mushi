/**
 * FILE: apps/admin/src/components/settings/ChipLine.tsx
 * PURPOSE: A status sentence drawn as slim outlined chips (text walls round 3, owner 2026-12-15):
 *          "Last 7 days: 63 runs → 13 PRs → 4 mergeable …" read as a paragraph on every key. The
 *          chips show the numbers; the whole sentence stays the line's hover title and its
 *          screen-reader text, so nothing is lost.
 */

import type { ReactNode } from 'react'
import { InfoHint } from '../ui'

const CHIP = 'rounded-sm border border-edge-subtle px-1 text-2xs whitespace-nowrap'

export function ChipLine({
  text,
  chips,
  lead,
  className = '',
  'data-testid': testId,
}: {
  /** The full sentence: hover title and screen-reader copy. */
  text: string
  /** Each short fact; null and false are skipped. */
  chips: Array<ReactNode | null | false | undefined>
  /** A mark or a word before the chips (a StatusMark, "Off"). */
  lead?: ReactNode
  className?: string
  'data-testid'?: string
}) {
  return (
    <p className={`flex flex-wrap items-center gap-1 text-xs text-fg-secondary tabular-nums ${className}`} title={text} data-testid={testId}>
      <span className="sr-only">{text}</span>
      {lead ? <span aria-hidden="true" className="inline-flex items-center gap-1">{lead}</span> : null}
      {chips.filter((c) => c != null && c !== false).map((c, i) => (
        <span key={i} aria-hidden="true" className={CHIP}>
          {c}
        </span>
      ))}
    </p>
  )
}

/**
 * A settings row's purpose as two to four words with the full sentence in the (i) beside them
 * (text walls round 3). SettingsRow keeps a one-sentence purpose on screen; a row whose sentence
 * explains rather than instructs passes this node instead.
 */
export function PurposeTag({ tag, full, 'data-testid': testId }: { tag: string; full: string; 'data-testid'?: string }) {
  return (
    <span className="inline-flex items-center gap-1" data-testid={testId}>
      <span>{tag}</span>
      <InfoHint content={full} />
    </span>
  )
}
