/**
 * FILE: apps/admin/src/lib/orgSettingsRoute.ts
 * PURPOSE: `/org/:slug/settings/*` used to render whichever team was active
 *          in the header and ignore both the slug and the sub-path, so a
 *          shared link opened the wrong team. This resolves the link to the
 *          canonical members URL for the named team.
 */

type MembersTab = 'roster' | 'invites' | 'setup' | 'keys'

const SUB_PATH_TAB: Record<string, MembersTab> = {
  '': 'roster',
  members: 'roster',
  roster: 'roster',
  invites: 'invites',
  invitations: 'invites',
  setup: 'setup',
  general: 'setup',
  billing: 'setup',
  // Lead 2026-12-05: /org/<slug>/settings/keys opens the team's AI keys (a team with no apps has no other page for them).
  keys: 'keys',
  'ai-keys': 'keys',
}

export type OrgSettingsLinkResolution =
  | { kind: 'redirect'; to: string; orgId: string }
  | { kind: 'unknown-team'; slug: string }

export function resolveOrgSettingsLink(
  slug: string,
  subPath: string | undefined,
  orgs: ReadonlyArray<{ id: string; slug?: string | null }>,
): OrgSettingsLinkResolution {
  const org = orgs.find((o) => o.slug === slug)
  if (!org) return { kind: 'unknown-team', slug }
  const first = (subPath ?? '').split('/')[0]?.toLowerCase() ?? ''
  const tab = SUB_PATH_TAB[first] ?? 'roster'
  const params = new URLSearchParams({ org: org.id })
  if (tab !== 'roster') params.set('tab', tab)
  return { kind: 'redirect', to: `/organization/members?${params.toString()}`, orgId: org.id }
}

/** The part of Team members a `?tab=` link opens now that its four tabs are one page: an element id, or null for the top. */
export function membersSectionForTab(tab: string | null): string | null {
  return tab === 'invites' ? 'invites' : tab === 'setup' ? 'team-rules' : tab === 'keys' ? 'ai-keys' : null
}
