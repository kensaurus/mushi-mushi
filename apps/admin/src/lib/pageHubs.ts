/**
 * FILE: apps/admin/src/lib/pageHubs.ts
 * PURPOSE: Pages that did one job from several angles are views of one page
 *          now (Plan 021 Phase 3, owner 2026-10-06), switched with `?view=`:
 *
 *            Apps (/portfolio)  — Apps, Overview, User activity, Users & funnels, Weekly insights, Growth
 *            Mushi health (/health) — Mushi's AI & jobs, Code size, Schema changes, Unusual spikes
 *            Team (/team)       — Members, Billing, AI spend, Audit log, Single sign-on, Compliance, Storage
 *            Fixes (/fixes)     — Queue, All attempts, Pull requests, Pipeline, Timeline
 *                                 (ADR 0075 batch 2: Fixes is the one merge queue; To-do,
 *                                 /inbox, opens the Queue, which lists what needs you)
 *
 *          Every retired route redirects to its view with the query kept, so
 *          old links, bookmarks and server-sent URLs keep working.
 *
 *          Home (/dashboard) is one page with no views (ADR 0069): its five
 *          former views live under Apps, and `/dashboard?view=<id>` redirects
 *          there (homeViewRedirect).
 */

import type { FeatureFlag } from './useEntitlements'

export interface HubView {
  id: string
  label: string
  /** The route this view replaced; it redirects to `<hub>?view=<id>`. */
  legacyPath: string | null
  /** Other old addresses of this view that redirect the same way (`/todo`, `/prs`). */
  aliases?: readonly string[]
  operatorOnly?: boolean
  requiresFeature?: FeatureFlag
}

export interface PageHub {
  path: string
  /** Shown as the switcher's accessible name. */
  title: string
  views: readonly HubView[]
  /** Query params that belong to one view; switching views drops them. */
  viewParams?: readonly string[]
  /**
   * The views are the page's top line, at one height in every view (ADR 0153), instead of a tall title
   * with the views under it: changing view never moves the page. Not for a hub whose views need a title.
   */
  viewsOnTop?: boolean
}

export const APPS_HUB: PageHub = {
  path: '/portfolio',
  title: 'Apps view',
  views: [
    { id: 'all', label: 'All apps', legacyPath: null },
    // Every app's GitHub, Sentry, fix agent and Screens, each problem with its one fix (owner, 2026-12-01).
    { id: 'connections', label: 'Connections', legacyPath: null },
    // The ids Home used (`/dashboard?view=users`), so old links redirect as they are.
    { id: 'apps', label: 'Overview', legacyPath: '/overview' },
    { id: 'users', label: 'User activity', legacyPath: '/activity' },
    { id: 'funnels', label: 'Users & funnels', legacyPath: '/analytics' },
    { id: 'insights', label: 'Weekly insights', legacyPath: '/intelligence' },
    { id: 'growth', label: 'Growth', legacyPath: '/growth', operatorOnly: true },
  ],
}

export const HEALTH_HUB: PageHub = {
  path: '/health',
  title: 'Mushi Mushi health view',
  views: [
    { id: 'integrations', label: 'Mushi Mushi’s AI & jobs', legacyPath: null },
    { id: 'code', label: 'App weight', legacyPath: '/code-health' },
    { id: 'schema', label: 'Database changes', legacyPath: '/drift' },
    { id: 'spikes', label: 'Sudden jumps', legacyPath: '/anomalies' },
    // ADR 0092: automatic safety stops, kill switches and the behaviour trend.
    { id: 'safety', label: 'Safety stops', legacyPath: null },
    // ADR 0161: small changes that keep the behaviour, in one pull request per run.
    { id: 'upkeep', label: 'Code clean-up', legacyPath: null },
    // ADR 0162's finds, on a page of their own since ADR 0166.
    { id: 'checks', label: 'Wasted check time', legacyPath: null },
  ],
}

export const TEAM_HUB: PageHub = {
  path: '/team',
  viewsOnTop: true,
  title: 'Team view',
  views: [
    // On every plan (2026-12-05): the team name and the roster live here, and a Free team could
    // not rename itself while this view was locked. Inviting stays a Studio feature: the page's
    // own lock, and the server's requireFeature('teams') on POST invitations.
    { id: 'members', label: 'Members', legacyPath: '/organization/members' },
    { id: 'billing', label: 'Billing', legacyPath: '/billing' },
    { id: 'spend', label: 'AI spend', legacyPath: '/cost' },
    // Every plan keeps an audit log (ADR 0090); the server limits it to owners and admins.
    { id: 'audit', label: 'Activity log', legacyPath: '/audit' },
    { id: 'sso', label: 'Single sign-on', legacyPath: '/sso', requiresFeature: 'sso' },
    { id: 'compliance', label: 'Compliance', legacyPath: '/compliance', requiresFeature: 'soc2' },
    { id: 'storage', label: 'Storage', legacyPath: '/storage' },
  ],
}

/**
 * Fixes is the one merge queue (ADR 0075, batch 2). The Queue reads top to
 * bottom: Needs you, Working on it, Done. The other views are the detail the
 * four old pages held. A view's own filters (`status`, `tab`, `cause`, …)
 * belong to that view, so switching views drops them (`viewParams`).
 */
export const FIXES_HUB: PageHub = {
  path: '/fixes',
  viewsOnTop: true,
  title: 'Fixes view',
  views: [
    // To-do retired into the Queue; `/todo` was never a route but people type it (live walk 2026-12-01: a 404).
    { id: 'queue', label: 'Queue', legacyPath: null, aliases: ['/inbox', '/todo', '/to-do'] },
    { id: 'attempts', label: 'All attempts', legacyPath: null },
    { id: 'prs', label: 'Pull requests', legacyPath: '/repo', aliases: ['/prs', '/pull-requests'] },
    // Shown as "Progress": the steps a fix goes through. "Pipeline" was jargon (live walk 2026-12-01).
    { id: 'pipeline', label: 'Progress', legacyPath: '/pipeline' },
    { id: 'timeline', label: 'Timeline', legacyPath: '/timeline' },
    // "Shipped past a hold" (review r3 P0-2) is the top-level Sign-offs page since the owner's North
    // Star UI spec (2026-12-14, §3.4); FixesHubPage sends `?view=holds` links there.
  ],
  viewParams: ['tab', 'status', 'cause', 'report', 'stage', 'group', 'fix', 'expand', 'highlight', 'bug', 'show'],
}

const PAGE_HUBS: readonly PageHub[] = [APPS_HUB, HEALTH_HUB, TEAM_HUB, FIXES_HUB]

/**
 * `/fixes` links from before the Queue (server banners, Slack, ⌘K) carry
 * the attempts list's own filters: `?status=failed`, `?tab=attempts`,
 * `?report=`, `?fix=` or a `#fix-<id>` hash. They open All attempts, where
 * those filters live, instead of the Queue.
 */
export function fixesLegacyView(search: string, hash = ''): string | null {
  const params = new URLSearchParams(search)
  if (params.get('view')) return null
  const attemptsLink =
    params.has('status') || params.has('cause') || params.has('report') || params.has('fix') ||
    params.has('expand') || params.has('highlight') ||
    params.get('tab') === 'attempts' || params.get('tab') === 'pipeline' ||
    // `#fix-<id>`, a bare `#<id>`, and the Automation anchors (`#fixes-stopped`, `#merge-queue`).
    /^#(fix-)?[0-9a-f-]{8,64}$/i.test(hash) || /^#(fixes-|merge-queue)/.test(hash)
  return attemptsLink ? 'attempts' : null
}

export interface HubViewer {
  isOperator: boolean
  isSuperAdmin: boolean
  has: (flag: FeatureFlag) => boolean
}

export function visibleViews(hub: PageHub, viewer: HubViewer): HubView[] {
  return hub.views.filter(
    (v) =>
      (!v.operatorOnly || viewer.isOperator) &&
      (!v.requiresFeature || viewer.has(v.requiresFeature) || viewer.isSuperAdmin),
  )
}

/** Unknown, missing or not-allowed views fall back to the hub's first view. */
export function resolveHubView(hub: PageHub, raw: string | null, viewer: HubViewer): string {
  const views = visibleViews(hub, viewer)
  return views.find((v) => v.id === raw)?.id ?? views[0]?.id ?? hub.views[0].id
}

/**
 * A view the URL asks for that the viewer's plan does not include. The hub
 * shows it as "Available on <plan>" instead of quietly opening its first
 * view: `?view=sso` used to render Members (console journeys 2026-10-27).
 * Operator-only views still fall back, since they are not for sale.
 */
export function lockedHubView(hub: PageHub, raw: string | null, viewer: HubViewer): HubView | null {
  const view = hub.views.find((v) => v.id === raw)
  if (!view?.requiresFeature || view.operatorOnly) return null
  return visibleViews(hub, viewer).some((v) => v.id === view.id) ? null : view
}

/**
 * `/activity?project=x` → `/portfolio?project=x&view=users`, keeping every other param and the
 * `#anchor` (r8 #48: `/pipeline?…#whats-stuck` landed at the top of Fix progress without it).
 */
export function hubRedirectTarget(hub: PageHub, viewId: string, search: string, hash = ''): string {
  const params = new URLSearchParams(search)
  if (viewId === hub.views[0].id) params.delete('view')
  else params.set('view', viewId)
  const qs = params.toString()
  const anchor = hash && hash !== '#' ? (hash.startsWith('#') ? hash : `#${hash}`) : ''
  return `${qs ? `${hub.path}?${qs}` : hub.path}${anchor}`
}

/**
 * The label of the hub view a URL opens, when it is not the hub's first view
 * ("Billing" for `/team?view=billing`), else null. The browser tab said just
 * "Team" on all seven Team views (console audit 2026-11-21).
 */
export function hubViewLabel(pathname: string, search: string): string | null {
  const hub = PAGE_HUBS.find((h) => h.path === pathname)
  if (!hub) return null
  const raw = new URLSearchParams(search).get('view')
  const view = hub.views.find((v) => v.id === raw)
  return view && view.id !== hub.views[0].id ? view.label : null
}

/** Every retired route (and alias) with its hub and view, for the router and the tests. */
export function legacyHubRoutes(): Array<{ path: string; hub: PageHub; viewId: string }> {
  return PAGE_HUBS.flatMap((hub) =>
    hub.views.flatMap((v) => [...(v.legacyPath ? [v.legacyPath] : []), ...(v.aliases ?? [])].map((path) => ({ path, hub, viewId: v.id }))),
  )
}

/**
 * Where `/dashboard?view=<id>` opens now: the Apps view with that id, query
 * kept (ADR 0069). Null for Home itself (`today`, no view, an unknown id).
 */
export function homeViewRedirect(search: string): string | null {
  const view = new URLSearchParams(search).get('view')
  if (!view || !APPS_HUB.views.some((v, i) => i > 0 && v.id === view)) return null
  return hubRedirectTarget(APPS_HUB, view, search)
}
