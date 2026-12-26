/**
 * FILE: apps/admin/src/components/home/SitemapCard.tsx
 * PURPOSE: A small map of the app's busiest pages (last 7 days of visits,
 *          open bugs, the live-site watch's broken pages), as
 *          a two-level tree with a badge for visits, bugs and broken pages.
 *          Plain list markup: no canvas, works at phone width. The full
 *          picture (moves between pages, findings) is /journeys.
 */

import { Link } from 'react-router-dom'
import { Badge, Section } from '../ui'
import type { HomeSection, HomeSitemap, SitemapNode } from '../../lib/projectHome'
import { CountVisitsSwitchedOff } from '../CountVisitsOffNotice'
import { HomeSectionBody } from './HomeSectionBody'
import { VISIT_NAMES } from '../../lib/numberNames'

const INDENT = ['pl-0', 'pl-4', 'pl-8'] as const

export function SitemapCard({ section, visitsOffFor = null }: { section: HomeSection<HomeSitemap>; /** The app, when its visits are switched off. */ visitsOffFor?: string | null }) {
  return (
    <Section
      title="Pages"
      id="home-sitemap"
      action={
        <Link to="/journeys" className="text-sm text-fg-secondary hover:text-fg hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">
          Open the journey map
        </Link>
      }
    >
      <HomeSectionBody
        section={section}
        what="your pages"
        notConnectedText="No page visits, bug reports or site checks yet. The SDK or the live-site watch fills this map."
      >
        {(map) => {
          const rows = countedPages(map)
          return (
            <>
              <ul className="space-y-0.5" data-testid="home-sitemap" aria-label="Your app's busiest pages">
                {rows.map((p) => (
                  <PageRow key={p.path} page={p} />
                ))}
              </ul>
              <p className="mt-2 text-2xs text-fg-faint" data-meta>
                {rows.length} of {Math.max(map.totalPages, rows.length)} pages, by {visitsOffFor ? '' : `${VISIT_NAMES.pageViews7d}${map.sampled ? ' (from the latest 5,000 page views)' : ''}, `}open bugs and broken pages.
                {visitsOffFor ? <> <CountVisitsSwitchedOff what="Page views" projectId={visitsOffFor} /></> : null}
              </p>
            </>
          )
        }}
      </HomeSectionBody>
    </Section>
  )
}

function hasOwnSignal(p: SitemapNode): boolean {
  return p.views > 0 || p.bugs > 0 || p.broken
}

/**
 * @internal Exported for tests.
 * The rows the card lists are the rows its footer counts (scorecard 2026-12-02: five rows
 * over "3 of 3 pages"). Tree heads with nothing of their own are left out, and depth is
 * kept relative to the shallowest row that remains so the indent still reads as a tree.
 */
export function countedPages(map: HomeSitemap): SitemapNode[] {
  const rows = map.pages.filter(hasOwnSignal)
  const top = rows.reduce((min, p) => Math.min(min, p.depth), Number.POSITIVE_INFINITY)
  return rows.map((p) => ({ ...p, depth: p.depth - (Number.isFinite(top) ? top : 0) }))
}

function PageRow({ page: p }: { page: SitemapNode }) {
  return (
    <li className={`${INDENT[Math.min(p.depth, 2)]} min-w-0`}>
      <div className={`flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-sm py-1 ${p.depth > 0 ? 'border-l border-edge-subtle pl-2' : ''}`}>
        <span className="min-w-0 max-w-full truncate font-mono text-xs text-fg" title={p.path}>
          {p.path === '/' ? 'Home (/)' : p.path}
        </span>
        <span className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 tabular-nums">
          {p.views > 0 && <span className="text-sm text-fg-secondary">{p.views.toLocaleString('en-US')} {p.views === 1 ? 'page view' : 'page views'}</span>}
          {p.bugs > 0 && (
            <Link to="/reports?status=open" aria-label={`${p.bugs} open ${p.bugs === 1 ? 'bug' : 'bugs'} on ${p.path}`}>
              <Badge tone="warn">
                {p.bugs} open {p.bugs === 1 ? 'bug' : 'bugs'}
              </Badge>
            </Link>
          )}
          {p.broken && (
            <Link to="/inventory?tab=discovery" aria-label={`${p.path} is broken`}>
              <Badge tone="danger">Broken</Badge>
            </Link>
          )}
        </span>
      </div>
    </li>
  )
}

