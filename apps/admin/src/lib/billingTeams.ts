/**
 * FILE: apps/admin/src/lib/billingTeams.ts
 * PURPOSE: Team → Billing draws one panel per team. A plan, its spend cap, its invoices and its
 *          diagnoses belong to the team (one subscription per organization), but the API lists apps,
 *          so the page used to repeat all of it once per app.
 */

import type { BillingProject } from '../components/billing/types'

export interface BillingTeam {
  /** The team's id, or the app's own when it has none (an older API). */
  key: string
  organizationId: string | null
  /** The app the team's payment calls name: the open one, else the team's first. */
  app: BillingProject
  apps: BillingProject[]
}

/** Apps grouped by team, in list order, the team of the open app first. Pure. */
export function billingTeams(projects: readonly BillingProject[], activeProjectId: string | null): BillingTeam[] {
  const teams = new Map<string, BillingTeam>()
  for (const p of projects) {
    const key = p.organization_id ?? p.project_id
    const team = teams.get(key)
    if (!team) teams.set(key, { key, organizationId: p.organization_id ?? null, app: p, apps: [p] })
    else {
      team.apps.push(p)
      if (p.project_id === activeProjectId) team.app = p
    }
  }
  const all = [...teams.values()]
  const open = (t: BillingTeam) => t.apps.some((a) => a.project_id === activeProjectId)
  return [...all.filter(open), ...all.filter((t) => !open(t))]
}
