/**
 * FILE: apps/admin/src/components/sidebar/nav-rail.test.tsx
 * PURPOSE: Contract tests for the collapsed sidebar rail.
 *
 * Pinned here: the rail's accessibility wiring. An icon-only rail has no visible text,
 *     so the name must be on `aria-label` and the explanation must live in a
 *     real in-DOM `aria-describedby` target — the flyout is portaled and only
 *     exists while hovered, so it can never be the sole source.
 *
 * Uses renderToStaticMarkup like the other admin .tsx tests — no DOM-testing
 * dependency, and the vitest surface stays narrow per vitest.config.ts.
 */

import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { NavRailLink, railBadgeText, railDescriptionId } from './NavRailLink'
import { NavRailFlyout } from './NavRailFlyout'
import { NAV_REGISTRY } from '../../lib/navRegistry'

function StubIcon({ className }: { className?: string }) {
  return <svg className={className} data-testid="icon" />
}

function renderRail(props: Partial<Parameters<typeof NavRailLink>[0]> = {}) {
  return renderToStaticMarkup(
    <MemoryRouter>
      <NavRailLink
        to="/reports"
        label="Reports"
        description="Triage inbound bug reports — grouped, scored, ranked."
        icon={StubIcon}
        active={false}
        badge={null}
        {...props}
      />
    </MemoryRouter>,
  )
}

describe('rail a11y contract', () => {
  it('puts the name on aria-label and the explanation in a resolvable describedby target', () => {
    const html = renderRail()
    const descId = railDescriptionId('/reports')

    expect(html).toContain('aria-label="Reports"')
    expect(html).toContain(`aria-describedby="${descId}"`)
    // The referenced element must actually exist in the same markup.
    expect(html).toContain(`id="${descId}"`)
    expect(html).toContain('Triage inbound bug reports')
  })

  it('does not rely on the flyout for the description (tooltip is closed at rest)', () => {
    const html = renderRail()
    // Tooltip only mounts its content on hover/focus, so nothing with
    // role=tooltip is present — yet the description is still in the DOM.
    expect(html).not.toContain('role="tooltip"')
    expect(html).toContain('sr-only')
    expect(html).toContain('Triage inbound bug reports')
  })

  it('marks the current route with aria-current', () => {
    expect(renderRail({ active: true })).toContain('aria-current="page"')
    expect(renderRail({ active: false })).not.toContain('aria-current')
  })

  it('folds live count prose into the described-by text, not just the badge colour', () => {
    const html = renderRail({
      badge: { count: 3, label: '3 open critical bugs' },
    })
    expect(html).toContain('3 open critical bugs')
    // The visual pill itself is decorative — the prose above carries it.
    expect(html).toContain('aria-hidden="true"')
  })
})

describe('rail badge rendering', () => {
  it('caps counts so a runaway number cannot widen the 44px tile', () => {
    expect(railBadgeText(3)).toBe('3')
    expect(railBadgeText(99)).toBe('99')
    expect(railBadgeText(100)).toBe('99+')
    expect(railBadgeText(12_345)).toBe('99+')
  })

  it('renders a numeric pill when there is a count', () => {
    const html = renderRail({
      badge: { count: 12, label: '12 things need you' },
    })
    expect(html).toContain('nav-rail-badge')
    expect(html).toContain('>12<')
  })

  it('applies the 99+ cap through the component, not just the helper', () => {
    const html = renderRail({
      badge: { count: 240, label: '240 untriaged reports' },
    })
    expect(html).toContain('>99+<')
    expect(html).not.toContain('>240<')
    // The uncapped number still reaches assistive tech via the description.
    expect(html).toContain('240 untriaged reports')
  })

  it('renders no badge element when nothing needs attention', () => {
    expect(renderRail({ badge: null })).not.toContain('nav-rail-badge')
  })
})

describe('railDescriptionId', () => {
  // The slug is lossy by construction — `/a/b`, `/a-b`, and `/a?b` all
  // collapse to the same id. That is acceptable because the input is the
  // fixed NAV_REGISTRY path set, which is asserted collision-free below;
  // it is NOT a general-purpose unique-id function.
  it('produces a stable id from a path', () => {
    expect(railDescriptionId('/reports')).toBe('rail-desc-reports')
    expect(railDescriptionId('/organization/members')).toBe('rail-desc-organization-members')
    expect(railDescriptionId('/integrations/config')).toBe('rail-desc-integrations-config')
    // Query-bearing and root paths must still yield a valid id.
    expect(railDescriptionId('/skills?tab=catalog')).toBe('rail-desc-skills-tab-catalog')
    expect(railDescriptionId('/')).toBe('rail-desc-root')
  })
})

  // The comment above claims the real registry is collision-free. Assert it,
  // rather than leaving that as a promise: a future path that slugifies onto
  // an existing one would give two rail items the same aria-describedby
  // target, and the wrong description would be announced.
  it('yields a unique id for every path in the real nav registry', () => {
    const paths = NAV_REGISTRY.map((entry) => entry.path)
    const ids = paths.map(railDescriptionId)
    const dupes = ids.filter((id, i) => ids.indexOf(id) !== i)
    expect(dupes).toEqual([])
    expect(ids).toHaveLength(paths.length)
  })

describe('NavRailFlyout', () => {
  it('renders title, description, live status, and hint', () => {
    const html = renderToStaticMarkup(
      <NavRailFlyout
        title="Reports"
        description="Triage inbound bug reports."
        status="3 open critical bugs"
        kicker={{ label: 'P', className: 'chip' }}
        hint="Press [ to expand"
      />,
    )
    expect(html).toContain('Reports')
    expect(html).toContain('Triage inbound bug reports.')
    expect(html).toContain('3 open critical bugs')
    expect(html).toContain('Press [ to expand')
    expect(html).toContain('>P<')
  })

  it('gives the title a larger step than the body so hierarchy is real', () => {
    const html = renderToStaticMarkup(
      <NavRailFlyout title="Reports" description="Body copy." />,
    )
    expect(html).toContain('text-xs font-semibold')
    expect(html).toContain('text-2xs leading-relaxed')
  })

  it('omits optional rows entirely when not supplied', () => {
    const html = renderToStaticMarkup(<NavRailFlyout title="Reports" />)
    expect(html).not.toContain('border-t')
    expect(html).toContain('Reports')
  })

  it('stays inline-level — Tooltip renders content inside a <span role=tooltip>', () => {
    const html = renderToStaticMarkup(
      <NavRailFlyout title="Reports" description="Body." status="All clear" />,
    )
    expect(html).not.toMatch(/<(div|p|h[1-6])[\s>]/)
  })
})
