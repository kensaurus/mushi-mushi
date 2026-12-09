/**
 * FILE: apps/admin/src/components/OrgSwitcher.tsx
 * PURPOSE: Header dropdown for the active organization/team context.
 */

import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { usePageData } from '../lib/usePageData'
import {
  ACTIVE_ORG_QUERY_PARAM,
  clearActiveOrg,
  getActiveOrgIdSnapshot,
  isValidOrgId,
  setActiveOrgIdSnapshot,
} from '../lib/activeOrg'
import {
  ACTIVE_PROJECT_QUERY_PARAM,
  ACTIVE_PROJECT_STORAGE_KEY,
  getActiveProjectIdFromUrl,
} from '../lib/activeProject'
import { knownProjectTeam } from '../lib/crossTeamProject'
import { accountPlanChipLabel } from '../lib/accountPlan'
import { useEntitlements } from '../lib/useEntitlements'
import { checkEnv, type InstanceMode } from '../lib/env'
import { useActivePlan } from '../lib/useActivePlan'
import { useCreateOrganization } from '../lib/useCreateOrganization'
import { headerDropdownPanelClass } from '../lib/appChrome'
import { HeaderContextChip, HeaderContextChipSkeleton } from './ui/chrome'
import { IconMembers } from './icons'
import { asUserRetry } from '../lib/userRetry'

export interface OrganizationSummary {
  id: string
  slug: string
  name: string
  plan_id: string
  /** Catalog name from the team plan resolver. Wins over the stored id. */
  plan_display_name?: string | null
  role: string
  is_personal?: boolean
  /**
   * Org-level billing posture from `organizations.billing_mode`.
   * When `'complimentary'` the team pill renders "admin" instead of the
   * underlying `plan_id` so internal staff / sponsored orgs don't read as
   * paying customers in the global header.
   */
  billing_mode?: 'stripe' | 'complimentary'
}

/**
 * Render the right-hand chip on each org row. Complimentary orgs get a
 * distinct "comp" label that overrides the raw `plan_id` so a comp Pro org
 * never reads as "Pro" in the header. It used to say "admin", which next to
 * the team name read as the user's role and made the team switcher look like
 * a user menu. Returned as a plain string so the caller stays in control of
 * layout / wrapping.
 */
/** pricing_plans.display_name for the ids a team can be on (the raw id read "free_cloud"). */
const PLAN_NAMES: Record<string, string> = {
  free_cloud: 'Free',
  hobby: 'Free',
  starter: 'Starter',
  indie: 'Builder',
  pro: 'Studio',
  enterprise: 'Enterprise',
}

/**
 * Header plan chip. The badge is the selected team's entitlement. The active
 * app's billing plan is a separate label, and only when the two names differ.
 * A self-hosted install has no hosted plan to compare.
 * @internal Exported for tests only.
 */
export function headerTeamBadge(input: {
  org: OrganizationSummary
  mode?: InstanceMode
  /** This team's resolved entitlement. Null until that read is for this team. */
  entitlement: { displayName: string; complimentary: boolean } | null
  /** The active app's billing plan, labeled on its own when it differs. */
  app: { displayName: string; complimentary: boolean } | null
}): { badge: string; appLabel: string | null; comparison: string | null } {
  const mode = input.mode ?? checkEnv().mode
  const complimentary = input.entitlement?.complimentary === true || input.org.billing_mode === 'complimentary'
  const teamLabel = input.entitlement
    ? complimentary
      ? accountPlanChipLabel(input.entitlement.displayName, true)
      : mode === 'self-hosted'
        ? 'Self-hosted'
        : accountPlanChipLabel(input.entitlement.displayName, false)
    : orgPillLabel(input.org, mode)
  const appLabel = input.app ? accountPlanChipLabel(input.app.displayName, input.app.complimentary) : null
  const differs = Boolean(appLabel && appLabel !== teamLabel && teamLabel !== 'Self-hosted')
  return {
    badge: teamLabel,
    appLabel: differs ? appLabel : null,
    comparison: differs ? `This team is on ${teamLabel}. This app is on ${appLabel}.` : null,
  }
}

/**
 * A self-hosted install bills nothing and lifts every plan limit (ADR 0063),
 * so a hosted plan name ("Free") there reads as a paywall; it says
 * "Self-hosted" instead.
 * @internal Exported for tests only.
 */
export function orgPillLabel(org: OrganizationSummary, mode: InstanceMode = checkEnv().mode): string {
  // plan_display_name is the billing read (resolveOrgPlan). The stored
  // plan_id lags a new subscription and used to say Free beside Studio.
  const name = org.plan_display_name || PLAN_NAMES[org.plan_id] || org.plan_id
  // "Studio · free", not "comp": the abbreviation read as a code (journey
  // walk, 2026-11-28). "free" keeps a comp team from reading as paid.
  if (org.billing_mode === 'complimentary') return accountPlanChipLabel(name, true)
  if (mode === 'self-hosted') return 'Self-hosted'
  return accountPlanChipLabel(name, false)
}

/** "owner" → "Owner": a role is a word in a sentence, not a code. */
function roleWord(role: string): string {
  if (!role) return 'Member'
  return role.charAt(0).toUpperCase() + role.slice(1)
}

export function OrgSwitcher() {
  const { plan: activePlan } = useActivePlan()
  const entitlements = useEntitlements()
  const orgsQuery = usePageData<{ organizations: OrganizationSummary[] }>('/v1/org', {
    scope: 'none',
  })
  const { data, loading } = orgsQuery
  const [searchParams, setSearchParams] = useSearchParams()
  const [open, setOpen] = useState(false)
  // Inline "create new team" affordance — same pattern as ProjectSwitcher
  // so users discover it in the same shape across the header.
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const newNameInputRef = useRef<HTMLInputElement | null>(null)
  const { create: createOrg, creating: submitting } = useCreateOrganization({
    onCreated: () => {
      setNewName('')
      setCreating(false)
      setOpen(false)
      orgsQuery.reload()
    },
  })
  const containerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (loading || !data?.organizations?.length) return
    const fromUrl = searchParams.get(ACTIVE_ORG_QUERY_PARAM)
    const fromStorage = getActiveOrgIdSnapshot()
    if (fromUrl && !isValidOrgId(fromUrl)) {
      const next = new URLSearchParams(searchParams)
      next.delete(ACTIVE_ORG_QUERY_PARAM)
      setSearchParams(next, { replace: true })
      clearActiveOrg()
      // Let the effect re-run against the cleaned URL instead of falling
      // through with the stale `fromUrl` (same shape as ProjectSwitcher).
      return
    }
    // A `?project=` known to live in one of the user's teams decides the
    // team: a link that carries both an old `?org=` and another team's
    // project would otherwise pull the team back and 404 every panel.
    const urlProject = getActiveProjectIdFromUrl()
    const projectTeam = urlProject ? knownProjectTeam(urlProject) : null
    const projectTeamKnown =
      projectTeam && data.organizations.some((o) => o.id === projectTeam) ? projectTeam : null
    const candidate =
      projectTeamKnown ?? (fromUrl && isValidOrgId(fromUrl) ? fromUrl : null) ?? fromStorage
    const known = data.organizations.find((o) => o.id === candidate)
    if (known) {
      if (fromStorage !== known.id) setActiveOrgIdSnapshot(known.id)
      if (fromUrl && fromUrl !== known.id) {
        const next = new URLSearchParams(searchParams)
        next.set(ACTIVE_ORG_QUERY_PARAM, known.id)
        setSearchParams(next, { replace: true })
      }
      return
    }
    setActiveOrgIdSnapshot(data.organizations[0].id)
  }, [loading, data, searchParams])

  // Outside click closes; Esc closes and gives focus back to the chip (owner 2026-12-06, overlays).
  useEffect(() => {
    if (!open) return
    function onClick(event: MouseEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      setOpen(false)
      containerRef.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')?.focus()
    }
    document.addEventListener('mousedown', onClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  // Auto-focus inline name input when "+ New team" is clicked. Defer to
  // next tick because the input only renders after `creating` flips true.
  useEffect(() => {
    if (creating) {
      requestAnimationFrame(() => newNameInputRef.current?.focus())
    } else {
      setNewName('')
    }
  }, [creating])

  if (loading) {
    return <HeaderContextChipSkeleton label="Loading team" />
  }
  if (!data) {
    // No answer and nothing cached: a failed `/v1/org` must not read as
    // "you have no team" (B1, 2026-10-20) — offer a retry instead.
    return orgsQuery.error ? (
      <HeaderContextChip
        label="Teams unavailable"
        trailing={<span className="text-fg-faint">Retry</span>}
        onClick={() => asUserRetry(orgsQuery.reload)}
        title={`Could not load your teams: ${orgsQuery.error}. Click to retry.`}
      />
    ) : (
      <HeaderContextChipSkeleton label="Loading team" />
    )
  }
  const orgs = data.organizations ?? []
  // Empty-state branch — previously the switcher returned `null` when a
  // user had zero org memberships. That stranded brand-new signups whose
  // personal-org trigger hadn't fired yet: with no switcher rendered
  // there was no in-product way to discover "+ New team", and the
  // POST /v1/admin/projects 400 ("You need to be an owner or admin of
  // an organization to create a project") had no recovery path in the
  // UI. The signup trigger added in 20260520300000_personal_org_on_signup
  // makes this state almost impossible going forward; the api edge
  // function's lazy-bootstrap fallback closes the rest of the gap. We
  // keep this branch as a third line of defense so a future regression
  // never silently dead-ends the user again.
  if (orgs.length === 0) {
    return (
      <div ref={containerRef} className="relative">
        {creating ? (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (!newName.trim() || submitting) return
              void createOrg(newName)
            }}
            className="inline-flex items-center gap-1.5 rounded-sm border border-edge-subtle bg-surface-raised/60 px-1.5 py-1"
          >
            <input
              ref={newNameInputRef}
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  setCreating(false)
                }
              }}
              placeholder="Team name"
              maxLength={120}
              className="w-32 min-w-0 rounded-sm border border-edge bg-surface-root px-2 py-0.5 text-2xs text-fg placeholder:text-fg-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
              aria-label="New team name"
            />
            <button
              type="submit"
              disabled={!newName.trim() || submitting}
              className="rounded-sm bg-brand px-2 py-0.5 text-2xs font-semibold text-brand-fg hover:bg-brand-hover disabled:opacity-50 disabled:cursor-not-allowed motion-safe:transition-opacity"
            >
              {submitting ? '…' : 'Create'}
            </button>
          </form>
        ) : (
          <HeaderContextChip
            variant="accent"
            label={
              <>
                <span aria-hidden className="text-sm leading-none">+</span>
                <span>Create team</span>
              </>
            }
            onClick={() => setCreating(true)}
            title="You don't have any organizations yet — create your first team or workspace to start a project."
          />
        )}
      </div>
    )
  }

  const fromUrlOrg = searchParams.get(ACTIVE_ORG_QUERY_PARAM)
  const activeId =
    (fromUrlOrg && isValidOrgId(fromUrlOrg) ? fromUrlOrg : null) ??
    getActiveOrgIdSnapshot() ??
    orgs[0].id
  const active = orgs.find((o) => o.id === activeId) ?? orgs[0]
  const teamEntitlement =
    entitlements.loaded &&
    entitlements.organizationId &&
    entitlements.organizationId.toLowerCase() === active.id.toLowerCase()
      ? { displayName: entitlements.planName, complimentary: active.billing_mode === 'complimentary' }
      : null
  const teamBadge = headerTeamBadge({
    org: active,
    entitlement: teamEntitlement,
    app: activePlan
      ? { displayName: activePlan.displayName, complimentary: activePlan.isComplimentary }
      : null,
  })
  const contextTitle =
    active.billing_mode === 'complimentary'
      ? `Team: ${active.name} (complimentary, feature set tracks the ${active.plan_display_name ?? active.plan_id} tier)`
      : `Team: ${active.name}`
  const chipTitle = teamBadge.comparison ? `${contextTitle}. ${teamBadge.comparison}` : contextTitle
  const chipLabel = teamBadge.comparison
    ? `${contextTitle} — switch team. ${teamBadge.comparison}`
    : `Team: ${active.name} — switch team`

  function pick(id: string) {
    setActiveOrgIdSnapshot(id)
    const next = new URLSearchParams(searchParams)
    next.set(ACTIVE_ORG_QUERY_PARAM, id)
    // Dropping the pinned project when the team changes mirrors Supabase's
    // org switcher: the project switcher re-resolves against the new team's
    // project set instead of keeping a project from the previous org selected.
    next.delete(ACTIVE_PROJECT_QUERY_PARAM)
    try {
      window.localStorage.removeItem(ACTIVE_PROJECT_STORAGE_KEY)
    } catch {
      // storage-disabled — URL param clear is enough
    }
    setSearchParams(next, { replace: true })
    setOpen(false)
  }

  return (
    <div ref={containerRef} className="relative">
      <HeaderContextChip
        kicker="Team"
        // Icon instead of the uppercase TEAM word — same meaning, ~55px less
        // header spend, and the word still reaches screen readers via title.
        icon={<IconMembers />}
        badgeHiddenBelowXl
        label={active.name}
        badge={
          <span className="hidden xl:inline-flex h-4 max-w-[12rem] items-center gap-1.5 truncate border-l border-edge-subtle pl-1.5 text-2xs font-medium text-fg-muted">
            <span data-testid="team-plan-badge">{teamBadge.badge}</span>
            {teamBadge.appLabel ? <span data-testid="app-plan-badge">App · {teamBadge.appLabel}</span> : null}
          </span>
        }
        badgeTone={active.billing_mode === 'complimentary' ? 'brand' : 'neutral'}
        title={chipTitle}
        aria-label={chipLabel}
        data-testid="org-switcher-chip"
        trailing={
          <svg
            width="9"
            height="9"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden
            className="shrink-0"
          >
            <path d="M4 6l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        }
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
      />
      {open && (
        // One plain surface (owner 2026-12-06): the panel is the one scroller, role and plan are
        // ordinary muted text, the footer links are not a tinted band.
        <div
          // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
          className={`${headerDropdownPanelClass} w-72 max-h-[min(30rem,calc(100vh-5rem))] overflow-y-auto`}
          data-testid="org-switcher-panel"
        >
          <ul role="listbox" aria-label="Your teams">
            {orgs.map((org) => (
              <li key={org.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={org.id === active.id}
                  onClick={() => pick(org.id)}
                  className={`flex w-full max-sm:min-h-10 items-start justify-between gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-surface-overlay motion-safe:transition-opacity ${
                    org.id === active.id ? 'bg-surface-overlay/60 text-fg' : 'text-fg-secondary'
                  }`}
                >
                  <span className="min-w-0">
                    <span className="block truncate">{org.name}</span>
                    <span className="block truncate text-3xs text-fg-muted" data-testid="org-switcher-meta">
                      {roleWord(org.role)} · {org.id === active.id ? teamBadge.badge : orgPillLabel(org)}
                    </span>
                  </span>
                  {org.id === active.id && <span className="text-2xs text-brand">✓</span>}
                </button>
              </li>
            ))}
          </ul>
          <div className="sticky bottom-0 border-t border-edge-subtle bg-surface-raised">
            {/* "View team page" — shortcut into the org's members/settings
                surface so users don't have to hunt through the sidebar after
                opening this switcher. Closes the dropdown on click so the
                navigation feels intentional. */}
            <Link
              to="/organization/members"
              onClick={() => setOpen(false)}
              className="flex w-full max-sm:min-h-10 items-center justify-between gap-1.5 border-b border-edge-subtle px-2.5 py-1.5 text-left text-xs text-fg-secondary hover:bg-surface-overlay hover:text-fg motion-safe:transition-opacity focus-visible:outline-none focus-visible:bg-surface-overlay"
            >
              <span>View team page</span>
              <span aria-hidden className="text-fg-faint">→</span>
            </Link>
            <Link
              to="/portfolio"
              onClick={() => setOpen(false)}
              className="flex w-full max-sm:min-h-10 items-center justify-between gap-1.5 border-b border-edge-subtle px-2.5 py-1.5 text-left text-xs text-fg-secondary hover:bg-surface-overlay hover:text-fg motion-safe:transition-opacity focus-visible:outline-none focus-visible:bg-surface-overlay"
            >
              <span>All this team's apps</span>
              <span aria-hidden className="text-fg-faint">→</span>
            </Link>
            {creating ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  if (!newName.trim() || submitting) return
                  void createOrg(newName)
                }}
                className="flex items-center gap-1.5 p-1.5"
              >
                <input
                  ref={newNameInputRef}
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation()
                      setCreating(false)
                    }
                  }}
                  placeholder="New team name"
                  maxLength={120}
                  className="flex-1 min-w-0 rounded-sm border border-edge bg-surface-root px-2 py-1 text-xs text-fg placeholder:text-fg-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
                  aria-label="New team name"
                />
                <button
                  type="submit"
                  disabled={!newName.trim() || submitting}
                  className="rounded-sm bg-brand px-2 py-1 text-2xs font-semibold text-brand-fg hover:bg-brand-hover disabled:opacity-50 disabled:cursor-not-allowed motion-safe:transition-opacity"
                >
                  {submitting ? '…' : 'Create'}
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setCreating(true)}
                className="flex w-full max-sm:min-h-10 items-center gap-1.5 px-2.5 py-1.5 text-left text-xs text-brand hover:bg-surface-overlay motion-safe:transition-opacity focus-visible:outline-none focus-visible:bg-surface-overlay"
              >
                <span aria-hidden className="text-sm leading-none">+</span>
                <span>New team</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export function useActiveOrgId(): string | null {
  const [searchParams] = useSearchParams()
  return searchParams.get(ACTIVE_ORG_QUERY_PARAM) ?? getActiveOrgIdSnapshot()
}
