/**
 * Shared posture banner shell — Reports, Fixes, and other PDCA pages.
 */

import type { ReactNode } from 'react'
import { SpringChromeEnter } from './motion/SpringChromeEnter'
import { StatusGlyph, type SignalTone } from './signal/StatusGlyph'
import { useHandOffBannerAction, usePageStatusShown } from '../lib/pageStatusPresence'

export type StatusBannerTone = 'info' | 'brand' | 'danger' | 'warn' | 'ok' | 'neutral'

// A 2 px rule in its tone inside a section (ADR 0099); on the page itself, a panel tinted only when it
// needs someone (`.notice`, ADR 0147).
const BANNER_SHELL: Record<StatusBannerTone, { rule: string; sign: SignalTone; title: string }> = {
  info: { rule: 'border-info', sign: 'info', title: 'text-fg' },
  brand: { rule: 'border-brand', sign: 'info', title: 'text-fg' },
  danger: { rule: 'border-danger', sign: 'danger', title: 'text-danger-foreground' },
  warn: { rule: 'border-warn', sign: 'warn', title: 'text-warn-foreground' },
  ok: { rule: 'border-ok', sign: 'ok', title: 'text-fg' },
  // Nothing known yet, or no longer: neither good nor bad.
  neutral: { rule: 'border-edge', sign: 'off', title: 'text-fg' },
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
      data-tone={tone}
      className={`notice flex flex-col gap-3 border-l-2 py-1.5 pl-3 phone:pl-4 sm:flex-row sm:items-center sm:justify-between ${shell.rule}`}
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
