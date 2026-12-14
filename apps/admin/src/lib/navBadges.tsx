/**
 * FILE: apps/admin/src/lib/navBadges.tsx
 * PURPOSE: Central map from sidebar nav paths to count/health badges.
 *          Keeps Layout.tsx free of per-route imperative blocks.
 *
 * `resolveNavBadge` returns the badge *data*; `renderNavBadge` renders it for
 * the expanded sidebar. The collapsed icon rail needs the same numbers in a
 * different shape (an overlay pill on the glyph plus a prose line inside the
 * hover flyout), so it reads the spec directly via `navBadgeStatus` instead of
 * re-deriving counts — one switch, two presentations.
 */

import type { ReactNode } from 'react'
import { IntegrationHealthDot } from '../components/IntegrationHealthDot'
import { SidebarBudgetIndicator } from '../components/SidebarBudgetIndicator'
import { SidebarHealthDot } from '../components/SidebarHealthDot'
import { SidebarNavCount } from '../components/SidebarNavCount'
import {
  anomaliesNavBadge,
  auditNavBadge,
  billingNavBadge,
  codeHealthNavBadge,
  complianceNavBadge,
  contentQualityNavBadge,
  costsNavBadge,
  dashboardNavBadge,
  driftNavBadge,
  exploreNavBadge,
  fullstackAuditNavBadge,
  graphNavBadge,
  healthStatsNavBadge,
  integrationsNavBadge,
  intelligenceNavBadge,
  inventoryNavBadge,
  iterateNavBadge,
  lessonsNavBadge,
  mcpNavBadge,
  onboardingNavBadge,
  promptLabNavBadge,
  qaCoverageNavBadge,
  queryNavBadge,
  releasesNavBadge,
  repoStatsNavBadge,
  researchNavBadge,
  rewardsNavBadge,
  settingsNavBadge,
  skillsNavBadge,
  ssoNavBadge,
  storageNavBadge,
  usersNavBadge,
  workersNavBadge,
} from './extendedNavMeta'
import {
  membersNavBadge,
  projectsNavBadge,
  type WorkspaceNavBadge,
} from './workspaceNavMeta'
import {
  toneForBacklog,
  toneForFailed,
  type HealthTone,
  type NavCounts,
} from './useNavCounts'

/**
 * Which nav-meta slices each path's badge reads. Mirrors the
 * `resolveNavBadge` switch below. `layoutHeroFromStats` used to read this
 * same map for the route hero; it had no caller and was removed, so nothing
 * here is kept for a hero. Paths whose badge only uses the per-item counters
 * need no slice. `projects` and `members` stay: those stats routes fill the
 * badge counters (`projectCount`, `pendingInvites`, …), not `slices.*`.
 * `navSlicesForPaths` always asks for `dashboard` (Home badge and
 * `healthIssues`), so `/health` does not repeat it. Layout sends the union
 * for the visible sidebar (the nine core pages plus enabled Labs), not the
 * open page.
 */
const PATH_SLICES: Readonly<Record<string, readonly string[]>> = {
  '/onboarding': ['onboarding'],
  '/connect': ['onboarding'],
  '/dashboard': ['dashboard'],
  '/content': ['contentQuality'],
  '/projects': ['projects'],
  '/organization/members': ['members'],
  '/rewards': ['rewards'],
  '/billing': ['billing'],
  '/audit': ['audit'],
  '/fullstack-audit': ['fullstackAudit'],
  '/code-health': ['codeHealth'],
  '/qa-coverage': ['qaCoverage'],
  '/lessons': ['lessons'],
  '/drift': ['drift'],
  '/releases': ['releases'],
  '/intelligence': ['intelligence'],
  '/explore': ['explore'],
  '/anomalies': ['anomalies'],
  '/iterate': ['iterate'],
  '/research': ['research'],
  '/prompt-lab': ['promptLab'],
  '/inventory': ['inventory'],
  '/graph': ['graph'],
  '/fixes': ['fixes'],
  '/repo': ['repo'],
  '/health': ['health'],
  '/skills': ['skills'],
  '/integrations/config': ['integrations'],
  '/mcp': ['mcp'],
  '/settings': ['settings'],
  '/cost': ['costs'],
  '/sso': ['sso'],
  '/compliance': ['compliance'],
  '/storage': ['storage'],
  '/pipeline': ['workers'],
  '/query': ['query'],
}

/** Slices needed to badge `paths` (visible sidebar items, not the open page). */
export function navSlicesForPaths(paths: readonly string[]): string[] {
  const out = new Set<string>(['dashboard'])
  for (const path of paths) {
    for (const key of PATH_SLICES[path.split('?')[0] ?? path] ?? []) out.add(key)
  }
  return [...out].sort()
}

export interface NavBadgeExtras {
  /** Open critical bugs, any age (server _shared/open-bugs.ts, snapshot `open_critical`). */
  openCriticalBugs: number
  /**
   * Held fixes nobody read since they shipped (GET …/held-fixes?view=counts, the read Home shares:
   * lib/useSignOffCounts.tsx); null or absent while unknown or for someone who cannot decide them.
   */
  signOffsWaiting?: number | null
}

/**
 * What a nav path wants to say about itself right now.
 * - `count`    neutral inventory number (no tone, no dot)
 * - `health`   tone + optional count — something may need attention
 * - `budget`   /cost spend bar (spike) or call-count inventory
 * - `integration` self-fetching integration health dot (owns its own state)
 */
export type NavBadgeSpec =
  | { kind: 'count'; count: number; label: string }
  | {
      kind: 'health'
      tone: HealthTone
      count: number
      label: string
      hideWhenZero?: boolean
    }
  | {
      kind: 'budget'
      spendSpike24h: boolean
      calls24h: number
      spend24hUsd: number
      label: string
    }
  | { kind: 'integration' }

/**
 * Collapse a slice badge into a spec. Only an attention badge with a real
 * count shows: the sidebar counts what a visit to the page lets you clear
 * (owner, 2026-11-28: "many of the side bar show 99+ pills which is really
 * unhelpful"). Inventory totals (indexed files, releases, stories, calls,
 * members) stay on their pages; in the sidebar they read as work to do.
 */
function sliceBadgeSpec(badge: WorkspaceNavBadge | null): NavBadgeSpec | null {
  if (!badge || badge.mode !== 'attention' || badge.count <= 0) return null
  return {
    kind: 'health',
    tone: badge.tone ?? 'warn',
    count: badge.count,
    label: badge.label,
    hideWhenZero: true,
  }
}

/**
 * Above this a number stops helping: "99+" says only "a lot" and reads as an
 * alarm that never clears. Past it the badge is a dot in the same tone, and
 * the exact count stays in its label (tooltip and screen readers).
 */
const SIDEBAR_COUNT_MAX = 99

function capForSidebar(spec: NavBadgeSpec | null): NavBadgeSpec | null {
  if (!spec) return null
  if (spec.kind === 'count') return spec.count > SIDEBAR_COUNT_MAX ? null : spec
  if (spec.kind === 'health' && spec.count > SIDEBAR_COUNT_MAX) {
    return { ...spec, count: 0, hideWhenZero: false }
  }
  return spec
}

export function resolveNavBadge(
  path: string,
  navCounts: NavCounts,
  extras: NavBadgeExtras,
): NavBadgeSpec | null {
  if (!navCounts.ready) return null
  return capForSidebar(resolveUncapped(path, navCounts, extras))
}

function resolveUncapped(
  path: string,
  navCounts: NavCounts,
  extras: NavBadgeExtras,
): NavBadgeSpec | null {

  const { slices } = navCounts

  switch (path) {
    // Set up carries the remaining-steps count; Connect repeating it showed
    // a new account the same warning twice.
    case '/onboarding':
      return sliceBadgeSpec(onboardingNavBadge(slices.onboarding))
    case '/dashboard':
      return sliceBadgeSpec(dashboardNavBadge(slices.dashboard))
    case '/pipeline':
      return sliceBadgeSpec(workersNavBadge(slices.workers))
    case '/content':
      return sliceBadgeSpec(contentQualityNavBadge(slices.contentQuality))
    case '/projects': {
      const badge = projectsNavBadge({
        projectCount: navCounts.projectCount,
        neverIngestedCount: navCounts.neverIngestedCount,
        staleKeyCount: navCounts.staleKeyCount,
      })
      return sliceBadgeSpec(badge)
    }
    case '/organization/members': {
      if (navCounts.memberCount == null && navCounts.pendingInvites === 0) return null
      const badge = membersNavBadge({
        memberCount: navCounts.memberCount ?? 0,
        pendingInvites: navCounts.pendingInvites,
      })
      return sliceBadgeSpec(badge)
    }
    case '/rewards':
      return sliceBadgeSpec(rewardsNavBadge(slices.rewards))
    case '/billing':
      return sliceBadgeSpec(billingNavBadge(slices.billing))
    case '/audit':
      return sliceBadgeSpec(auditNavBadge(slices.audit))
    case '/fullstack-audit':
      return sliceBadgeSpec(fullstackAuditNavBadge(slices.fullstackAudit))
    case '/code-health':
      return sliceBadgeSpec(codeHealthNavBadge(slices.codeHealth))
    case '/qa-coverage':
      return sliceBadgeSpec(qaCoverageNavBadge(slices.qaCoverage))
    case '/lessons':
      return sliceBadgeSpec(lessonsNavBadge(slices.lessons))
    case '/drift':
      return sliceBadgeSpec(driftNavBadge(slices.drift))
    case '/releases':
      return sliceBadgeSpec(releasesNavBadge(slices.releases))
    case '/intelligence':
      return sliceBadgeSpec(intelligenceNavBadge(slices.intelligence))
    case '/explore':
      return sliceBadgeSpec(exploreNavBadge(slices.explore))
    case '/anomalies':
      return sliceBadgeSpec(anomaliesNavBadge(slices.anomalies))
    case '/iterate':
      return sliceBadgeSpec(iterateNavBadge(slices.iterate))
    case '/research':
      return sliceBadgeSpec(researchNavBadge(slices.research))
    case '/prompt-lab':
      return sliceBadgeSpec(promptLabNavBadge(slices.promptLab))
    // The fallback gate checks the BADGE, not the spec. `sliceBadgeSpec` also
    // returns null for a zero count, so `?? fallback` would let a zero-count
    // slice badge fall through to the regression dot — which the pre-refactor
    // code never did (it only fell through when the badge itself was absent).
    // Both nav-badge builders currently guard every branch with `> 0`, so that
    // divergence is unreachable today; gating on the badge keeps it that way if
    // one ever gains a zero-count branch.
    case '/inventory': {
      const badge = inventoryNavBadge(slices.inventory)
      if (badge) return sliceBadgeSpec(badge)
      return {
        kind: 'health',
        tone: navCounts.regressedActions > 0 ? 'danger' : 'ok',
        count: navCounts.regressedActions,
        label:
          navCounts.regressedActions > 0
            ? `${navCounts.regressedActions} regressed inventory actions`
            : 'No regressed inventory actions',
        hideWhenZero: true,
      }
    }
    case '/graph': {
      const badge = graphNavBadge(slices.graph)
      if (badge) return sliceBadgeSpec(badge)
      return {
        kind: 'health',
        tone: navCounts.regressedActions > 0 ? 'danger' : 'ok',
        count: navCounts.regressedActions,
        label:
          navCounts.regressedActions > 0
            ? `${navCounts.regressedActions} regressed actions in the graph`
            : 'Graph healthy — no regressions',
        hideWhenZero: true,
      }
    }
    // The one "needs you" number (ADR 0075 batch 2): bugs whose status is
    // Needs you, Ready to review or Fix failed, from the server's Fixes queue.
    // Home and the Fixes queue show the same count. Fixes in flight need
    // nothing from you, so they never badge.
    case '/fixes': {
      const n = navCounts.fixesNeedsYou
      if (n <= 0) return null
      return {
        kind: 'health',
        tone: 'warn',
        count: n,
        label: `${n} ${n === 1 ? 'bug needs' : 'bugs need'} you`,
        hideWhenZero: true,
      }
    }
    // Spec §3.4: the count of Sign-offs waiting, from the same counts the page and Home show.
    case '/sign-offs': {
      const n = extras.signOffsWaiting ?? 0
      if (n <= 0) return null
      return {
        kind: 'health',
        tone: 'warn',
        count: n,
        label: `${n} held ${n === 1 ? 'fix' : 'fixes'} shipped past a hold, not read since`,
        hideWhenZero: true,
      }
    }
    case '/repo': {
      const sliceBadge = repoStatsNavBadge(slices.repo)
      if (sliceBadge) return sliceBadgeSpec(sliceBadge)
      if (navCounts.prsOpen <= 0) return null
      return {
        kind: 'health',
        tone: 'ok',
        count: navCounts.prsOpen,
        label: `${navCounts.prsOpen} PRs open awaiting review`,
      }
    }
    case '/health': {
      const sliceBadge = healthStatsNavBadge(slices.health)
      if (sliceBadge) return sliceBadgeSpec(sliceBadge)
      return {
        kind: 'health',
        tone: toneForFailed(navCounts.healthIssues),
        count: navCounts.healthIssues,
        label:
          navCounts.healthIssues > 0
            ? `${navCounts.healthIssues} integration${navCounts.healthIssues === 1 ? '' : 's'} reporting issues`
            : 'All integrations healthy',
        hideWhenZero: true,
      }
    }
    case '/skills':
      return sliceBadgeSpec(skillsNavBadge(slices.skills))
    case '/integrations/config': {
      // The self-fetching dot (two more requests) is only the fallback for a
      // missing slice; a slice with nothing to report means no badge.
      if (!slices.integrations) return { kind: 'integration' }
      return sliceBadgeSpec(integrationsNavBadge(slices.integrations))
    }
    case '/mcp':
      return sliceBadgeSpec(mcpNavBadge(slices.mcp))
    case '/settings':
      return sliceBadgeSpec(settingsNavBadge(slices.settings))
    case '/cost': {
      const costs = slices.costs
      const badge = costsNavBadge(costs)
      if (costs?.spendSpike24h) {
        return {
          kind: 'budget',
          spendSpike24h: true,
          calls24h: costs.calls24h,
          spend24hUsd: costs.spend24hUsd,
          label: badge?.label ?? 'LLM spend spike in last 24h',
        }
      }
      return sliceBadgeSpec(badge)
    }
    case '/sso':
      return sliceBadgeSpec(ssoNavBadge(slices.sso))
    case '/compliance':
      return sliceBadgeSpec(complianceNavBadge(slices.compliance))
    case '/storage':
      return sliceBadgeSpec(storageNavBadge(slices.storage))
    case '/query':
      return sliceBadgeSpec(queryNavBadge(slices.query))
    case '/users':
      return sliceBadgeSpec(
        usersNavBadge(
          navCounts.superAdminSignups7d != null || navCounts.superAdminChurn30d != null
            ? {
                signups7d: navCounts.superAdminSignups7d ?? 0,
                churn30d: navCounts.superAdminChurn30d ?? 0,
              }
            : null,
        ))
    case '/anti-gaming':
      return {
        kind: 'health',
        tone: toneForFailed(navCounts.flaggedDevices),
        count: navCounts.flaggedDevices,
        label:
          navCounts.flaggedDevices > 0
            ? `${navCounts.flaggedDevices} flagged ${navCounts.flaggedDevices === 1 ? 'device' : 'devices'} — review for abuse`
            : 'No flagged devices',
        hideWhenZero: true,
      }
    case '/reports':
      return {
        kind: 'health',
        tone:
          extras.openCriticalBugs > 0
            ? 'danger'
            : toneForBacklog(navCounts.untriagedBacklog),
        count:
          extras.openCriticalBugs > 0
            ? extras.openCriticalBugs
            : navCounts.untriagedBacklog,
        label:
          // Open critical bugs, not "critical reports (30d)": the badge said 2 in red for two
          // critical bugs both already fixed, while Home said none was waiting (2026-12-01).
          extras.openCriticalBugs > 0
            ? `${extras.openCriticalBugs} open critical ${extras.openCriticalBugs === 1 ? 'bug' : 'bugs'}`
            : `${navCounts.untriagedBacklog} untriaged ${navCounts.untriagedBacklog === 1 ? 'report' : 'reports'}${(navCounts.untriagedAutomated ?? 0) > 0 ? ` (+${navCounts.untriagedAutomated} from Mushi's checks)` : ''}`,
        hideWhenZero: true,
      }
    case '/judge':
      return {
        kind: 'health',
        tone: toneForFailed(navCounts.judgeDisagreements),
        count: navCounts.judgeDisagreements,
        label:
          navCounts.judgeDisagreements > 0
            ? `${navCounts.judgeDisagreements} classifier vs judge ${navCounts.judgeDisagreements === 1 ? 'disagreement' : 'disagreements'}`
            : 'Judge agrees with classifier',
        hideWhenZero: true,
      }
    case '/feedback':
      return {
        kind: 'health',
        tone: navCounts.feedbackWithReply > 0 ? 'warn' : 'idle',
        count: navCounts.feedbackWithReply,
        label:
          navCounts.feedbackWithReply > 0
            ? `${navCounts.feedbackWithReply} feedback ${navCounts.feedbackWithReply === 1 ? 'reply' : 'replies'} to read`
            : 'No new feedback replies',
        hideWhenZero: true,
      }
    // No badge for Reporter updates: its "unread" count is updates your bug
    // reporters have not opened in the widget yet. Nothing in the console
    // clears it, so it sat at 99+ for good (owner, 2026-11-28).
    case '/queue':
      return {
        kind: 'health',
        tone: toneForFailed(navCounts.queueFailed),
        count: navCounts.queueFailed,
        label:
          navCounts.queueFailed > 0
            ? `${navCounts.queueFailed} dead-letter / failed queue ${navCounts.queueFailed === 1 ? 'item' : 'items'}`
            : 'Queue clear — no stuck items',
        hideWhenZero: true,
      }
    default:
      return null
  }
}

/** Expanded sidebar + mobile drawer badge — inline, right-aligned. */
export function renderNavBadge(
  path: string,
  navCounts: NavCounts,
  extras: NavBadgeExtras,
): ReactNode {
  // Nothing until a count exists (lead 2026-12-06, owner's header review): grey skeleton pills
  // beside nav labels read as slop, and stayed for good when the counts read failed. A badge
  // appears once its count is known.
  if (!navCounts.ready) return null
  const spec = resolveNavBadge(path, navCounts, extras)
  if (!spec) return null
  switch (spec.kind) {
    case 'count':
      return <SidebarNavCount count={spec.count} label={spec.label} />
    case 'health':
      return (
        <SidebarHealthDot
          tone={spec.tone}
          count={spec.count}
          label={spec.label}
          hideWhenZero={spec.hideWhenZero}
        />
      )
    case 'budget':
      return (
        <SidebarBudgetIndicator
          spendSpike24h={spec.spendSpike24h}
          calls24h={spec.calls24h}
          spend24hUsd={spec.spend24hUsd}
          label={spec.label}
        />
      )
    case 'integration':
      return <IntegrationHealthDot />
  }
}

/**
 * Flattened view for the collapsed rail: what the overlay pill should show and
 * what prose the hover flyout should print underneath the description.
 * `count: null` means "status only, no number" (a bare tone dot).
 * Returns null when the path has nothing worth interrupting the rail for.
 */
export interface NavBadgeStatus {
  tone: HealthTone
  count: number | null
  label: string
}

export function navBadgeStatus(spec: NavBadgeSpec | null): NavBadgeStatus | null {
  if (!spec) return null
  switch (spec.kind) {
    case 'count':
      return spec.count > 0 ? { tone: 'idle', count: spec.count, label: spec.label } : null
    case 'health': {
      if (spec.hideWhenZero && spec.count <= 0) return null
      return {
        tone: spec.tone,
        count: spec.count > 0 ? spec.count : null,
        label: spec.label,
      }
    }
    case 'budget':
      if (spec.spendSpike24h) return { tone: 'warn', count: null, label: spec.label }
      return spec.calls24h > 0
        ? { tone: 'idle', count: spec.calls24h, label: spec.label }
        : null
    case 'integration':
      // Self-fetching component owns its own tone/label; the rail renders the
      // dot itself rather than a derived pill.
      return null
  }
}
