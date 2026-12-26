/**
 * FILE: apps/admin/src/components/content-quality/Readings.tsx
 * PURPOSE: What was measured about one piece, each on its own ruler: the app's score, the users' stars, how many
 *          like it. A mark says where it stands between the worst and the best. No line for "too low" is drawn:
 *          the app that sent the piece sets that limit, and Mushi Mushi does not know it.
 */

import type { ReactNode } from 'react'

const clamp = (n: number) => Math.min(100, Math.max(0, n))

/** The rulers under each other, so equal places mean equal shares. */
export function Readings({ children }: { children: ReactNode }) {
  return <ul className="flex max-w-reading flex-col gap-2">{children}</ul>
}

export function Reading({ label, value, max = 1, words, why = false }: {
  label: string
  value: number
  max?: number
  /** The value as people say it: "23%", "2.1 of 5". */
  words?: string
  /** This reading is what put the piece on the list. */
  why?: boolean
}) {
  const at = clamp((value / max) * 100)
  // A tick for each star; for a share the two ends and the middle.
  const ticks = max > 1 ? Array.from({ length: max + 1 }, (_, i) => (i / max) * 100) : [0, 50, 100]
  return (
    <li className="flex items-center gap-3 text-sm" data-testid="content-reading" data-why={why || undefined}>
      <span className={`w-24 shrink-0 ${why ? 'font-semibold text-fg' : 'text-fg-secondary'}`}>{label}</span>
      <span className="relative h-5 min-w-0 flex-1" aria-hidden="true">
        <span className="absolute inset-x-0 top-1/2 border-t border-edge" />
        {ticks.map((t) => <span key={t} className="absolute top-1/2 h-2 -translate-y-1/2 border-l border-edge" style={{ left: `${t}%` }} />)}
        <span className="absolute top-1/2 size-3 -translate-1/2 rounded-full bg-fg ring-2 ring-surface-raised" style={{ left: `${at}%` }} data-reading-mark="" />
      </span>
      <span className={`w-20 shrink-0 text-right tabular-nums text-fg ${why ? 'font-semibold' : ''}`}>{words ?? `${Math.round(at)}%`}</span>
    </li>
  )
}
