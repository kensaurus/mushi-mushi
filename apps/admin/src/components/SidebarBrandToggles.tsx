/**
 * FILE: apps/admin/src/components/SidebarBrandToggles.tsx
 * PURPOSE: The Admin / Tester portal toggle (icons, sliding pill).
 */

import { Link, useLocation } from 'react-router-dom'
import { checkEnv } from '../lib/env'
import { IconEye, IconShield } from './icons'
import { MicroSegmentCell, MicroSegmentedTrack } from './sidebar/MicroSegmentedTrack'
import { MICRO_SEG, microSegActive } from './sidebar/SidebarMicroChrome'
import { Tooltip } from './ui'

const PORTALS = [
  { id: 'admin' as const, to: '/dashboard', label: 'Admin', hint: 'Admin console', Icon: IconShield },
  { id: 'tester' as const, to: '/tester', label: 'Tester', hint: 'Tester portal', Icon: IconEye },
] as const

function isTesterPath(pathname: string) {
  return pathname === '/tester' || pathname.startsWith('/tester/')
}

export function SidebarBrandToggles() {
  const { pathname } = useLocation()
  const onTester = isTesterPath(pathname)
  const env = checkEnv()

  if (env.mode === 'self-hosted') {
    return (
      <p className="mt-1 font-mono text-3xs text-fg-secondary font-semibold">
        {onTester ? 'Tester' : 'Admin'}
      </p>
    )
  }

  return (
    <div className="mt-1 w-full min-w-0 space-y-0.5" data-tour-id="mode-toggle">
      <MicroSegmentedTrack
        trackId="sidebar-portal"
        role="radiogroup"
        aria-label="Portal"
        data-active-portal={onTester ? 'tester' : 'admin'}
      >
        {PORTALS.map((p) => {
          const active = p.id === 'tester' ? onTester : !onTester
          return (
            <MicroSegmentCell key={p.id} active={active}>
              {/* mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas) */}
              <Tooltip content={p.hint} side="auto" nowrap={false} className="flex h-full w-full min-h-[1.375rem] self-stretch">
                <Link
                  to={p.to}
                  role="radio"
                  aria-checked={active}
                  aria-current={active ? 'page' : undefined}
                  aria-label={p.label}
                  className={`${MICRO_SEG} ${microSegActive(active)} h-full w-full`}
                >
                  <p.Icon aria-hidden />
                </Link>
              </Tooltip>
            </MicroSegmentCell>
          )
        })}
      </MicroSegmentedTrack>
    </div>
  )
}
