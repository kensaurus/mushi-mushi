/**
 * FILE: apps/admin/src/components/settings/SidebarPagesPanel.tsx
 * PURPOSE: Settings › Display & sidebar, "Choose sidebar pages" (ADR 0148; it was Labs). One switch
 *          per optional page (lib/sidebarPages.ts): on lists the page under its parent in the
 *          sidebar, off hides that row. Every page stays reachable from ⌘K and by link.
 *          Saved to your account as you switch, so there is no Save and other browsers get the
 *          same pages.
 *
 *          The headings are the sidebar's own (registry `navGroup`: "Bugs › Reporters"), so a page
 *          is in the same group here as in the sidebar. A page this account may not open (an
 *          operator page for a builder) has no switch: its row could never show (owner review
 *          2026-12-18, the Labs list leaked SQL query and Processing jobs to builders).
 *
 *          A compact grid (owner, 2026-11-18): the groups side by side, one tight row per page
 *          (switch, name, an Open link).
 */

import { Link } from 'react-router-dom'
import { Toggle } from '../ui'
import { IconArrowRight } from '../icons'
import { SIGNAL_ICON_LINK } from '../signal/AlertCards'
import { HelpNote } from '../ui/HelpNote'
import { SettingsList } from './SettingsRow'
import { OPTIONAL_PAGES, useSidebarPages } from '../../lib/sidebarPages'
import { NAV_GROUPS, NAV_PARENTS, NAV_REGISTRY, type NavRegistryEntry } from '../../lib/navRegistry'
import { useEntitlements } from '../../lib/useEntitlements'

interface Row {
  id: string
  entry: NavRegistryEntry
}

/** The switch groups for this viewer, in sidebar order, each headed as the sidebar heads it. */
function groupsFor(viewer: { isOperator: boolean; isSuperAdmin: boolean }): Array<{ id: string; heading: string; rows: Row[] }> {
  const byPath = new Map(NAV_REGISTRY.map((e) => [e.path, e] as const))
  const rows: Row[] = OPTIONAL_PAGES.flatMap((p) => {
    const entry = byPath.get(p.path)
    if (!entry) return []
    if (entry.operatorOnly && !viewer.isOperator) return []
    if (entry.superAdmin && !viewer.isSuperAdmin) return []
    return [{ id: p.id, entry }]
  })
  return NAV_GROUPS.flatMap((g) => {
    const inGroup = rows.filter((r) => r.entry.navGroup === g.id)
    if (inGroup.length === 0) return []
    // Sidebar order: the group's own order first, as the sidebar lists it.
    const order = g.order ?? []
    const rank = (r: Row) => (order.includes(r.entry.path) ? order.indexOf(r.entry.path) : order.length)
    const parent = NAV_PARENTS[g.parent].title
    return [{ id: g.id, heading: g.title ? `${parent} › ${g.title}` : parent, rows: [...inGroup].sort((a, b) => rank(a) - rank(b)) }]
  })
}

export function SidebarPagesPanel() {
  const { isShown, setShown } = useSidebarPages()
  const { isOperator, isSuperAdmin } = useEntitlements()
  const groups = groupsFor({ isOperator, isSuperAdmin })

  return (
    <div data-testid="settings-sidebar-pages">
      <SettingsList title="Choose sidebar pages">
        <div className="py-3">
          <HelpNote className="mb-3 text-xs text-fg-faint" lead="Switch a page off to hide it from the sidebar.">
            It still opens from ⌘K and by link.
          </HelpNote>
          {/* The query sits on this wrapper; the grid inside reads it (a container never matches its own @min-*). */}
          <div className="@container">
            <div className="grid grid-cols-1 gap-x-6 gap-y-3 @2xl:grid-cols-2 @5xl:grid-cols-3">
              {groups.map((group) => (
                <section key={group.id} aria-labelledby={`sidebar-group-${group.id}`} className="min-w-0">
                  <h3 id={`sidebar-group-${group.id}`} className="mb-1 border-b border-rule-subtle pb-1 text-xs font-semibold text-fg-secondary">
                    {group.heading}
                  </h3>
                  <ul className="divide-y divide-rule-subtle">
                    {group.rows.map(({ id, entry }) => {
                      const on = isShown(id)
                      return (
                        <li key={id} id={`sidebar-page-${id}`} className="flex min-w-0 items-center gap-2 py-1">
                          <Toggle ariaLabel={`${entry.label} in the sidebar`} checked={on} onChange={(next) => setShown(id, next)} />
                          {/* The description is the name's tooltip and screen-reader text: a description per
                              row made this tab a wall (text walls round 3, owner 2026-12-15). */}
                          <span className="min-w-0 flex-1 leading-tight" title={entry.paletteDescription}>
                            <span className="block truncate text-sm font-medium text-fg">{entry.label}</span>
                            {/* Only a hidden row says so: most pages are shown, and "In sidebar" on each was a wall. */}
                            {!on && <span className="block text-3xs font-semibold text-fg-muted">Hidden from the sidebar</span>}
                            <span className="sr-only">{entry.paletteDescription}</span>
                          </span>
                          <Link
                            to={entry.path}
                            className={`${SIGNAL_ICON_LINK} h-6 w-6 shrink-0`}
                            aria-label={`Open ${entry.label}`}
                            title={`Open ${entry.label}`}
                            data-testid={`sidebar-page-open-${id}`}
                          >
                            <IconArrowRight size={12} />
                          </Link>
                        </li>
                      )
                    })}
                  </ul>
                </section>
              ))}
            </div>
          </div>
        </div>
      </SettingsList>
    </div>
  )
}
