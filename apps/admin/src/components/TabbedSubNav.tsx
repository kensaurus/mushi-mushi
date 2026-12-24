/**
 * FILE: apps/admin/src/components/TabbedSubNav.tsx
 * PURPOSE: Wave T (2026-04-23) — reusable tab strip used by the future
 *          collapsed PDCA pages (/plan, /do, /check, /act, /quality,
 *          /connections). The primitive is shipped under the
 *          `VITE_ADVANCED_IA_V2` feature flag and is currently imported only
 *          by the Inbox + any new merged pages; the legacy 24-route surface
 *          is untouched by default.
 *
 *          Why tabs + router redirects instead of nested routers?
 *            - `react-router` v7 handles hash fragments cleanly, so
 *              `/quality#judge` ↔ `/judge` stays a single mental model.
 *            - Each tab is a `<Link>` (not a button): middle-click,
 *              cmd-click, and right-click "Open in new tab" all work
 *              because the underlying route is a real URL.
 *            - No IA state in React context — every state transition is
 *              a URL transition, which keeps back/forward trivially
 *              correct and makes screenshots reproducible.
 *
 *          Usage:
 *            <TabbedSubNav
 *              ariaLabel="Quality sub-nav"
 *              tabs={[
 *                { to: '/quality#judge', label: 'Judge', match: (l) => l.hash === '#judge' },
 *                { to: '/quality#prompts', label: 'Prompts' },
 *                { to: '/quality#weekly', label: 'Weekly digest' },
 *              ]}
 *            />
 */

import type { ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useEdgeFade } from '../lib/useEdgeFade'
import { StripScrollFrame } from './ui/strip-scroll'
import { TAB_ACTIVE_CLASS, TAB_CLASS, TAB_IDLE_CLASS, TAB_ROOM } from '../lib/appChrome'
import { tabIcons } from './ui/titleIcons'

interface TabbedSubNavTab {
  to: string
  label: string
  /** Optional counter rendered as a small chip after the label (e.g. "3"). */
  badge?: number | string
  /** What the counter counts, read aloud and shown on hover ("22 jobs the test machine stopped"). Defaults to "N items". */
  badgeLabel?: string
  /** Optional custom match function — called with the react-router Location
   *  object. Defaults to exact pathname match + hash (if the `to` includes
   *  one); most consumers can leave it unset. */
  match?: (location: { pathname: string; hash: string; search: string }) => boolean
}

export interface TabbedSubNavProps {
  /** Accessible name for the landmark region. Keep under 40 chars. */
  ariaLabel: string
  tabs: ReadonlyArray<TabbedSubNavTab>
  /** Optional slot at the right edge of the strip (e.g. filter pill). */
  trailing?: ReactNode
  /** Inside a spaced stack (PAGE_CONTENT_STACK): no bottom margin of its own, or the gap doubles. */
  flush?: boolean
}

export function TabbedSubNav({ ariaLabel, tabs, trailing, flush = false }: TabbedSubNavProps) {
  const location = useLocation()
  // The shared strip behaviour (lib/useEdgeFade, ui/strip-scroll): a fade and an arrow at each
  // edge with more past it, and the active tab scrolled into view (walk r9 NEW 8: /ci?view=settings
  // at 390 px opened with Settings off screen).
  const activeTo = tabs.find((tab) => (tab.match ?? defaultMatch(tab.to))({ pathname: location.pathname, hash: location.hash, search: location.search }))?.to ?? null
  const fade = useEdgeFade<HTMLUListElement>(tabs.length, { selected: activeTo })
  const icons = tabIcons(tabs.map((tab) => tab.label))
  return (
    <nav
      aria-label={ariaLabel}
      data-tabbed-sub-nav
      className={`${flush ? '' : 'mb-5 '}flex items-center justify-between gap-3 border-b border-edge`}
    >
      {/* overflow-x-auto alone also lets the strip scroll a pixel vertically (the active tab's -mb-px), which drew a stray scrollbar (2026-11-06). */}
      {/* At 390px "Speed and cost" wrapped to three lines, Settings was cut off and a native
          scrollbar with arrows showed (2026-11-07): tabs stay one line, the strip still swipes. */}
      <StripScrollFrame fade={fade}>
      <ul ref={fade.ref} data-more={fade.more || undefined} className={`${TAB_ROOM} flex min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${fade.className}`} role="tablist">
        {tabs.map((tab, i) => {
          const isActive = (tab.match ?? defaultMatch(tab.to))({
            pathname: location.pathname,
            hash: location.hash,
            search: location.search,
          })
          return (
            <li key={tab.to} role="presentation" className="shrink-0">
              <Link
                to={tab.to}
                role="tab"
                aria-selected={isActive}
                aria-current={isActive ? 'page' : undefined}
                data-tabbed-sub-nav-tab={tab.to}
                data-active={isActive || undefined}
                className={`${TAB_CLASS} ${isActive ? TAB_ACTIVE_CLASS : TAB_IDLE_CLASS}`}
              >
                {icons?.[i]}
                {tab.label}
                {tab.badge !== undefined && (
                  <span
                    aria-label={tab.badgeLabel ?? `${tab.badge} items`}
                    title={tab.badgeLabel}
                    className={[
                      'inline-flex items-center justify-center rounded-full text-2xs font-semibold',
                      'min-w-[1.25rem] h-5 px-1.5',
                      isActive ? 'bg-surface-overlay text-fg' : 'text-fg-muted',
                    ].join(' ')}
                  >
                    {tab.badge}
                  </span>
                )}
              </Link>
            </li>
          )
        })}
      </ul>
      </StripScrollFrame>
      {trailing && <div className="pb-1">{trailing}</div>}
    </nav>
  )
}

function defaultMatch(to: string): (loc: { pathname: string; hash: string }) => boolean {
  const [path, hash] = to.split('#')
  return (loc) => {
    if (loc.pathname !== path) return false
    if (!hash) return !loc.hash
    return loc.hash === `#${hash}`
  }
}
