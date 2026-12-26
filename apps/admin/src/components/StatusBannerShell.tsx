/**
 * Shared posture banner shell — Reports, Fixes, and other PDCA pages.
 */

import type { ReactNode } from 'react'
import { SpringChromeEnter } from './motion/SpringChromeEnter'
import { StatusGlyph, type SignalTone } from './signal/StatusGlyph'
import { useInsideCard } from '../lib/insideCard'
import { useHandOffBannerAction, usePageStatusShown } from '../lib/pageStatusPresence'

export type StatusBannerTone = 'info' | 'brand' | 'danger' | 'warn' | 'ok' | 'neutral'

// One look for every banner: its sign and its words on the page's own ground, like `PageStatus`. The line
// under it is the next section's. No coloured rule at the left and no tint (owner's drawing, 2026-12-25).
const BANNER_SHELL: Record<StatusBannerTone, { sign: SignalTone; title: string }> = {
  info: { sign: 'info', title: 'text-fg' },
  brand: { sign: 'info', title: 'text-fg' },
  danger: { sign: 'danger', title: 'text-danger-foreground' },
  warn: { sign: 'warn', title: 'text-warn-foreground' },
  ok: { sign: 'ok', title: 'text-fg' },
  // Nothing known yet, or no longer: neither good nor bad.
  neutral: { sign: 'off', title: 'text-fg' },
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
  const insideCard = useInsideCard()
  const steppedAside = tone === 'ok' && pageStatusShown
  // Its button (Refresh, View catalog…) moves to the status block, not away.
  useHandOffBannerAction(action, steppedAside)
  if (steppedAside) return null
  const shell = BANNER_SHELL[tone]
  return (
    <SpringChromeEnter className={insideCard ? '' : 'layout-section'}>
    <div
      data-tone={tone}
      data-status-banner=""
      className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex min-w-0 items-start gap-2">
        <StatusGlyph tone={shell.sign} className={`mt-1 ${pulseDot ? 'motion-safe:animate-pulse' : ''}`} />
        <div className="min-w-0">
          <p className={`text-sm font-medium ${shell.title}`}>{title}</p>
          {/* A sentence, not a chip: InlineProof's grey pill sat behind every banner subtitle. */}
          {subtitle ? <p className="text-sm text-fg-secondary">{subtitle}</p> : null}
        </div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
    </SpringChromeEnter>
  )
}
