/**
 * FILE: apps/admin/src/components/sidebar/NavRailLink.tsx
 * PURPOSE: One row of the collapsed sidebar rail.
 *
 * Split out of Layout.tsx so the rail's accessibility contract (name in
 * `aria-label`, explanation in a real `aria-describedby` target, count never
 * announced only as colour) can be asserted in a unit test — Layout itself
 * needs auth + a dozen fetching hooks to mount.
 *
 * Layout behaviour this preserves: the badge OVERLAYS the glyph instead of
 * sitting beside it. The pre-refactor compact branch dropped the expanded
 * sidebar's `ml-auto` badge node into a `justify-center` flex row, which
 * rendered `[icon][gap][dot][3]` and pushed the icon off optical centre.
 */

import type { ComponentPropsWithRef, ComponentType } from 'react'
import { Link } from 'react-router-dom'
import { CHIP_TONE, COUNT_TONE } from '../../lib/chipTone'
import type { JourneyStepId } from '../../lib/navRegistry'
import { Tooltip } from '../ui'
import { NavRailFlyout } from './NavRailFlyout'

/**
 * Stable DOM id for a rail control's screen-reader description. The flyout is
 * portaled and only exists while visible, so the description has to live
 * inside the control itself for `aria-describedby` to always resolve.
 */
export function railDescriptionId(key: string): string {
  const slug = key.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '')
  return `rail-desc-${slug || 'root'}`
}

/** Counts are capped so a runaway number can never widen the 44px tile.
 *  @internal exported for the tests */
export function railBadgeText(count: number): string {
  return count > 99 ? '99+' : String(count)
}

export interface NavRailLinkProps {
  to: string
  label: string
  description: string
  icon: ComponentType<{ className?: string }>
  active: boolean
  /** The step it opens, for its colour. */
  step?: JourneyStepId | null
  /** Feature-gated for this plan — shows an "Upgrade" kicker in the flyout. */
  gated?: boolean
  /** What waits behind it. Only Home has one (ADR 0176). */
  badge?: { count: number; label: string } | null
  onNavigate?: () => void
}

type TileProps = Omit<ComponentPropsWithRef<typeof Link>, 'to' | 'children' | 'className'>

/** The row itself: the icon, its word under it, and the count over the icon's corner. */
export function NavRailTile({ to, label, description, icon: Icon, active, step, gated = false, badge = null, onNavigate, ...rest }: NavRailLinkProps & TileProps) {
  const descId = railDescriptionId(to)
  return (
    <Link
      {...rest}
      to={to}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      aria-label={label}
      aria-describedby={descId}
      data-menu-step={step ?? undefined}
      className={`nav-rail-item ${gated ? 'opacity-80' : ''}`}
    >
      <span className="nav-rail-glyph">
        <Icon className="nav-rail-icon" />
        {badge ? (
          <span aria-hidden="true" className={`nav-rail-badge ring-1 ring-surface-root ${COUNT_TONE.warn}`}>
            {railBadgeText(badge.count)}
          </span>
        ) : null}
      </span>
      <span className="nav-rail-word">{label}</span>
      {/* The flyout is never the only source of the explanation — AT reads
          this whether or not the tooltip is open. */}
      <span id={descId} className="sr-only">
        {description}
        {badge ? ` ${badge.label}.` : ''}
      </span>
    </Link>
  )
}

/** A page with no pages under it: pointing at it says what it is for. */
export function NavRailLink(props: NavRailLinkProps) {
  const { label, description, gated = false, badge } = props
  return (
    <Tooltip
      side="right"
      portal
      content={
        <NavRailFlyout
          title={label}
          description={description}
          status={badge?.label ?? null}
          kicker={gated ? { label: 'Upgrade', className: CHIP_TONE.brand } : null}
        />
      }
    >
      <NavRailTile {...props} />
    </Tooltip>
  )
}
