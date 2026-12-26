/**
 * FILE: apps/admin/src/components/security/TenancySection.tsx
 * PURPOSE: Security › Findings: does each tenant's data stay with that tenant (the tenancy check,
 *          server tenancy.ts). One row for the model (the tenant column and its table, detected or
 *          confirmed), one mark per rule, and the facts the check shows but never files.
 *
 *          Tenancy findings are filed only after a person confirms the model here (console session,
 *          audited): until then the marks show what a confirmed model would file.
 */

import { useState } from 'react'
import { Btn, Section } from '../ui'
import { StatusMark, type RunStatus } from '../signal/StatusMark'
import { BarCell } from '../signal/BarCell'
import { Chip } from '../signal/Chip'
import { apiFetchMutate } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { useEntitlements } from '../../lib/useEntitlements'
import { TENANCY_MARK_LABEL, type TenancyChoice, type TenancyRun } from '../../lib/securityCheckView'

/** Rules whose finding is low (hygiene): drawn orange, not red. */
const LOW_RULES = new Set(['tenant_unique_global', 'tenant_fk_cross', 'tenant_no_index', 'tenant_no_root_fk'])

/**
 * The mark for the model row. Confirmed follows the saved choice, not the last run: right after
 * Confirm the last run still says "proposed" until the next scan. @internal Exported for tests.
 */
export function modelStatus(run: TenancyRun | null | undefined, choice?: TenancyChoice | null): RunStatus {
  if (!run || run.status === 'not_checked') return 'cancelled'
  if (run.status === 'none') return 'idle'
  return run.files || (choice && 'confirmed' in choice) ? 'passed' : 'waiting'
}

/** The model in two words, for the line that opens it and for the row itself. */
export function TenancyMark({ run, choice, withWord = false }: { run: TenancyRun; choice: TenancyChoice | null | undefined; withWord?: boolean }) {
  const status = modelStatus(run, choice)
  const word = status === 'passed' ? 'Confirmed' : status === 'waiting' ? 'Detected, not confirmed' : status === 'idle' ? 'No tenants' : 'Not checked'
  return <span className="inline-flex items-center gap-1.5"><StatusMark status={status} label={withWord ? undefined : word} />{withWord ? word : null}</span>
}

/** The facts shown as grey chips: count and the names behind it. @internal Exported for tests. */
export function tenancyFacts(run: TenancyRun | null | undefined): Array<{ id: string; text: string; names: string[] }> {
  const f = run?.summary?.facts
  if (!f) return []
  const rows: Array<{ id: string; text: string; names: string[] }> = [
    { id: 'kept', text: `${f.keptOnDelete} keep rows on delete`, names: [] },
    { id: 'slice', text: `${f.publicSlices?.length ?? 0} public by design`, names: f.publicSlices ?? [] },
    { id: 'role', text: `${f.roleGated?.length ?? 0} operator only`, names: f.roleGated ?? [] },
    { id: 'parent', text: `${f.reachedViaParent?.length ?? 0} via a parent row`, names: f.reachedViaParent ?? [] },
    { id: 'audit', text: `${f.keptByDesign?.length ?? 0} audit or archive`, names: f.keptByDesign ?? [] },
    { id: 'trigger', text: `${f.triggerGuarded?.length ?? 0} set by a trigger`, names: f.triggerGuarded ?? [] },
    { id: 'unjudged', text: `${f.notJudged.length} not judged`, names: f.notJudged },
    { id: 'server', text: `${f.serverOnlyKeys ?? 0} keys only your server writes`, names: [] },
    { id: 'shared', text: `${f.sharedNotFiled?.length ?? 0} database-wide, not filed here`, names: f.sharedNotFiled ?? [] },
  ]
  return rows.filter((r) => (r.id === 'kept' ? f.keptOnDelete > 0 : r.id === 'server' ? (f.serverOnlyKeys ?? 0) > 0 : r.names.length > 0))
}

export function TenancySection({ projectId, run, choice, proposed, onSaved }: {
  projectId: string
  run: TenancyRun | null | undefined
  choice: TenancyChoice | null | undefined
  /** Findings the last run listed but did not file (the model is not confirmed). */
  proposed: number
  onSaved: () => void
}) {
  const toast = useToast()
  const [saving, setSaving] = useState(false)
  const { canEditProject } = useEntitlements()
  if (!run) return null
  const model = run.summary?.model ?? null

  const save = async (tenancy: { column: string; root: string } | { none: true } | null, done: string) => {
    setSaving(true)
    const res = await apiFetchMutate(`/v1/admin/projects/${projectId}/security-check/settings`, { method: 'PUT', body: JSON.stringify({ tenancy }) })
    setSaving(false)
    if (res.ok) {
      toast.success(done)
      onSaved()
    } else toast.error(res.error?.message ?? 'Could not save.')
  }

  const facts = tenancyFacts(run)
  const markedNone = Boolean(choice && 'none' in choice)
  // The saved choice, not the last run: a confirm shows at once, before the next scan files anything.
  const confirmed = Boolean(choice && 'confirmed' in choice)

  return (
    <Section title="Tenancy" id="tenancy">
      <div className="flex flex-col gap-2 text-sm" data-testid="security-tenancy">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <TenancyMark run={run} choice={choice} />
          {model ? (
            <span className="font-medium text-fg" data-testid="security-tenancy-model">
              <code className="text-xs">{model.column}</code> → <code className="text-xs">{model.root}</code>
              {model.parent ? <span className="text-fg-secondary"> · <code className="text-xs">{model.parent.column}</code> → <code className="text-xs">{model.parent.root}</code></span> : null}
              <span className="ml-1 text-2xs text-fg-secondary tabular-nums">{model.tables} tables</span>
            </span>
          ) : (
            <span className="text-fg-secondary" data-testid="security-tenancy-none">{markedNone ? 'Marked as an app with no tenants.' : run.reason ?? 'No tenant column.'}</span>
          )}
          {canEditProject ? <span className="ml-auto flex items-center gap-1">
            {model && !confirmed && !markedNone && (
              <>
                <Btn kind="save" size="sm" variant="primary" disabled={saving} onClick={() => void save({ column: model.column, root: model.root }, `Tenancy confirmed: ${model.column}. The next scan files its findings.`)} data-testid="security-tenancy-confirm">
                  Confirm
                </Btn>
                <Btn kind="quiet" size="sm" variant="ghost" disabled={saving} onClick={() => void save({ none: true }, 'Marked as an app with no tenants.')}>
                  No tenants
                </Btn>
              </>
            )}
            {!model && run.status === 'none' && !markedNone && run.candidates.slice(0, 2).map((c) => (
              <Btn key={`${c.column}:${c.root}`} kind="save" size="sm" variant="ghost" disabled={saving} onClick={() => void save({ column: c.column, root: c.root }, `Tenancy confirmed: ${c.column}. The next scan files its findings.`)}>
                Use {c.column}
              </Btn>
            ))}
            {(confirmed || markedNone) && (
              <Btn kind="quiet" size="sm" variant="ghost" disabled={saving} onClick={() => void save(null, 'Tenancy choice cleared. The next scan detects it again and files nothing until you confirm.')}>
                Change
              </Btn>
            )}
          </span> : null}
        </div>

        {run.summary && (
          <ul className="grid grid-cols-1 gap-x-4 gap-y-1 @2xl:grid-cols-2 @5xl:grid-cols-3" aria-label="Tenancy rules" data-testid="security-tenancy-marks">
            {run.summary.marks.map((m) => (
              <li key={m.ruleId} className="flex min-w-0 items-center gap-1.5">
                <StatusMark status={m.bad === 0 ? 'passed' : LOW_RULES.has(m.ruleId) ? 'slow' : 'failed'} />
                <span className="truncate text-fg">{TENANCY_MARK_LABEL[m.ruleId] ?? m.ruleId}</span>
                {m.bad > 0 && (m.of != null
                  ? <BarCell className="ml-auto" value={m.bad} max={m.of} tone={LOW_RULES.has(m.ruleId) ? 'warn' : 'danger'} text={`${m.bad}/${m.of}`} />
                  : <span className="ml-auto text-2xs font-bold text-fg tabular-nums">{m.bad}</span>)}
              </li>
            ))}
          </ul>
        )}

        {facts.length > 0 && (
          <p className="flex flex-wrap gap-1" data-testid="security-tenancy-facts">
            {facts.map((f) => <Chip key={f.id} title={f.names.slice(0, 20).join(', ') || undefined}>{f.text}</Chip>)}
          </p>
        )}

        {proposed > 0 && !run.files && (
          <p className="text-fg-secondary" data-testid="security-tenancy-proposed">
            {confirmed
              ? 'Confirmed. Scan now to file them.'
              : `${proposed} finding${proposed === 1 ? '' : 's'} file${proposed === 1 ? 's' : ''} after you confirm.`}
          </p>
        )}
      </div>
    </Section>
  )
}
