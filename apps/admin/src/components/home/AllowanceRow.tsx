/**
 * FILE: apps/admin/src/components/home/AllowanceRow.tsx
 * PURPOSE: Home, one row: a team is near its monthly diagnoses, past them, or gets no more. The words and
 *          the rules are Billing's (lib/diagnosisAllowance.ts, lib/reportAllowance.ts), which follow the
 *          server's gates; with room left it is nothing.
 */

import { Link } from 'react-router-dom'
import { billingTeams } from '../../lib/billingTeams'
import { allowanceOfTeam } from '../../lib/diagnosisAllowance'
import { GUEST_ROLE } from '../../lib/orgPermissions'
import { reportsOfTeam } from '../../lib/reportAllowance'
import { usePageData } from '../../lib/usePageData'
import type { BillingResponse } from '../billing/types'
import { IconChevronRight } from '../icons'
import { useActiveOrgId } from '../OrgSwitcher'
import { StatusMark } from '../signal/StatusMark'

/** `projectId`: Home of that app, so the team that owns it, whichever team is open. Without it, the open team. */
export function AllowanceRow({ projectId }: { projectId?: string | null }) {
  const openTeam = useActiveOrgId()
  // The sidebar's plan badge asks for the same answer (useActivePlan), and it goes out with the shell's reads.
  const { data } = usePageData<BillingResponse>('/v1/admin/billing?view=plan')
  const { data: mine } = usePageData<{ organizations: Array<{ id: string; role: string }> }>('/v1/org', { scope: 'none' })
  const team = billingTeams(data?.projects ?? [], projectId ?? null).find((t) =>
    projectId ? t.apps.some((a) => a.project_id === projectId) : t.organizationId === openTeam,
  )
  // Somebody who is not on that team, or a guest, is not told its plan (BillingPage).
  const role = team?.organizationId ? mine?.organizations?.find((o) => o.id === team.organizationId)?.role : undefined
  if (!team || !role || role === GUEST_ROLE) return null

  const reports = reportsOfTeam(team)
  const teamDiagnoses = allowanceOfTeam(team, null)
  // An app on its own AI key goes on while the team's others are stopped (ADR 0063): nothing to say on its Home.
  const goesOn = teamDiagnoses?.state === 'paused' && team.apps.some((a) => a.project_id === projectId && a.byok_uncapped)
  const diagnoses = goesOn ? null : teamDiagnoses
  const lines = [
    // First: past this limit the report itself is lost, not only its diagnosis.
    reports && { tone: reports.tone, title: reports.chipLabel, text: reports.narrative },
    diagnoses && { tone: diagnoses.tone, title: diagnoses.title, text: diagnoses.state === 'near' ? null : diagnoses.text },
  ]
  const line = lines.find((l) => l?.tone === 'danger') ?? lines.find((l) => l?.tone === 'warn')
  if (!line) return null
  return (
    <Link to="/billing" className="notice flex min-h-11 items-center gap-2 text-sm text-fg" data-tone={line.tone} data-testid="home-allowance">
      <StatusMark status={line.tone === 'danger' ? 'failed' : 'slow'} size={12} />
      <span className="min-w-0 flex-1 text-pretty">
        <span className="font-medium">{line.title}</span>
        {line.text ? <span className="block text-fg-secondary">{line.text}</span> : null}
      </span>
      <IconChevronRight size={14} className="shrink-0 text-fg-muted" />
    </Link>
  )
}
