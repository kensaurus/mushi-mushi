/**
 * FILE: apps/admin/src/components/billing/BillingOverviewPanel.tsx
 * PURPOSE: The Summary view of Team → Billing: one panel per team, the open team first.
 */

import type { ReactNode } from 'react'
import { NoAppState } from '../NoAppState'
import { Link } from 'react-router-dom'
import { Card } from '../ui'
import { TeamBillingPanel } from './TeamBillingPanel'
import type { BillingProject, PlanCatalog } from './types'
import type { BillingTeam } from '../../lib/billingTeams'
import type { useSetupStatus } from '../../lib/useSetupStatus'
import { HelpNote } from '../ui/HelpNote'

/** The caller's teams from GET /v1/org: a name and a role for each. */
export type TeamRoles = ReadonlyMap<string, { name: string; role: string }>

export interface BillingOverviewPanelProps {
  teams: BillingTeam[]
  /** Empty when the team list could not be read: then nothing is locked and the server decides. */
  roles: TeamRoles
  plans: PlanCatalog[]
  actioning: string | null
  pickerFor: string | null
  onTogglePicker: (team: BillingTeam) => void
  onPickPlan: (projectId: string, planId: string, billingInterval: 'monthly' | 'annual') => void
  onManage: (projectId: string) => void
  onReload: () => void
  activeProject: BillingProject | null
  setup: ReturnType<typeof useSetupStatus>
  /** The Seats meter's limit (members stats), for the open team's entitlements. */
  seatLimit?: number | null
  seatLimitKnown?: boolean
  /** The open team's meters. */
  meters: ReactNode
  /** The banner above speaks about the open team's allowance. */
  allowanceSaidAbove?: boolean
}

export function BillingOverviewPanel({
  teams,
  roles,
  plans,
  actioning,
  pickerFor,
  onTogglePicker,
  onPickPlan,
  onManage,
  onReload,
  activeProject,
  setup,
  seatLimit = null,
  seatLimitKnown = false,
  meters,
  allowanceSaidAbove = false,
}: BillingOverviewPanelProps) {
  return (
    <>
      {teams.length === 0 ? (
        <NoAppState fallback="none" purpose="see its usage and billing" />
      ) : (
        <div className="space-y-3">
          {teams.map((team) => {
            const open = activeProject != null && team.apps.includes(activeProject)
            const org = team.organizationId ? roles.get(team.organizationId) : undefined
            return (
              <TeamBillingPanel
                key={team.key}
                team={team}
                name={org?.name ?? null}
                role={org?.role ?? null}
                plans={plans}
                actioning={actioning}
                pickerOpen={team.apps.some((a) => a.project_id === pickerFor)}
                onTogglePicker={() => onTogglePicker(team)}
                onPickPlan={(planId, billingInterval) => onPickPlan(team.app.project_id, planId, billingInterval)}
                onManage={() => onManage(team.app.project_id)}
                onReload={onReload}
                // The members stats and the meters are the open team's; another team's are not known here.
                seatLimit={open ? seatLimit : null}
                seatLimitKnown={open && seatLimitKnown}
                meters={open ? meters : undefined}
                allowanceSaidAbove={open && allowanceSaidAbove}
              />
            )
          })}
        </div>
      )}

      {/* The SDK connectivity panel ("App has not checked in recently ·
          Stale", amber, while it said "Normal for low-traffic apps") is not
          a billing fact: Connect → SDK health shows check-in state, and the
          app card links there when the app sent no reports (review 2026-11-18). */}

      {activeProject && !setup.getStep('sentry_connected')?.complete && (
        // Its own panel on the page (ADR 0147): a loose ruled block read as part of the last app card.
        <Card className="mt-3 flex items-start gap-3">
          <HelpNote className="min-w-0 flex-1 text-xs font-semibold text-fg" lead="Richer bug context with Sentry">
            Connect Sentry to pull stack traces, breadcrumbs, and Seer AI summaries directly into each triage diagnosis — so Cursor gets more context without you copying anything.
          </HelpNote>
          <Link to="/integrations/config" className="shrink-0">
            <span className="text-xs font-medium text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity">
              Connect →
            </span>
          </Link>
        </Card>
      )}
    </>
  )
}
