/**
 * Shared posture banner shell — Reports, Fixes, and other PDCA pages.
 */

import type { ReactNode } from 'react'
import { SpringChromeEnter } from './motion/SpringChromeEnter'
import { useHandOffBannerAction, usePageStatusShown } from '../lib/pageStatusPresence'

export type StatusBannerTone = 'info' | 'brand' | 'danger' | 'warn' | 'ok'

// ADR 0099: a banner is a 2 px rule in its tone at the start of the line, not
// a framed box: the colour says how urgent it is, the page stays one surface.
const BANNER_SHELL: Record<StatusBannerTone, { rule: string; dot: string; title: string }> = {
  info: { rule: 'border-info', dot: 'bg-info', title: 'text-info' },
  brand: { rule: 'border-brand', dot: 'bg-brand', title: 'text-brand' },
  danger: { rule: 'border-danger', dot: 'bg-danger', title: 'text-danger' },
  warn: { rule: 'border-warn', dot: 'bg-warn', title: 'text-warn' },
  ok: { rule: 'border-ok', dot: 'bg-ok', title: 'text-ok' },
}

export function StatusBannerShell({
  tone,
  title,
  subtitle,
  action,
  pulseDot,
}: {
  tone: StatusBannerTone
  title: ReactNode
  subtitle?: ReactNode
  action?: ReactNode
  pulseDot?: boolean
}) {
  // An "all good" banner over the page's status sentence said the same thing
  // twice; problems (warn, danger) and running work (brand) still show.
  const pageStatusShown = usePageStatusShown()
  const steppedAside = tone === 'ok' && pageStatusShown
  // Its button (Refresh, View catalog…) moves to the status block, not away.
  useHandOffBannerAction(action, steppedAside)
  if (steppedAside) return null
  const shell = BANNER_SHELL[tone]
  return (
    <SpringChromeEnter>
    <div
      className={`flex flex-col gap-3 border-l-2 py-1.5 pl-3 sm:flex-row sm:items-center sm:justify-between ${shell.rule}`}
    >
      <div className="flex min-w-0 items-start gap-2">
        <span
          className={`mt-0.5 h-2 w-2 shrink-0 rounded-full ${shell.dot} ${pulseDot ? 'motion-safe:animate-pulse' : ''}`}
          aria-hidden
        />
        <div className="min-w-0 space-y-1">
          <p className={`text-xs font-medium ${shell.title}`}>{title}</p>
          {/* A sentence, not a chip: InlineProof's grey pill sat behind every banner subtitle. */}
          {subtitle ? <p className="text-2xs text-fg-muted">{subtitle}</p> : null}
        </div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
    </SpringChromeEnter>
  )
}
