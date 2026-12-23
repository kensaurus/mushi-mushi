/**
 * FILE: apps/admin/src/components/rewards/tabs/ActivityRulesTab.tsx
 * PURPOSE: The Rewards Activity rules tab.
 */

import { useState, useCallback } from 'react'
import { apiFetch } from '../../../lib/supabase'
import { usePageData } from '../../../lib/usePageData'
import { useToast } from '../../../lib/toast'
import { Section, Btn, Input, ErrorAlert } from '../../ui'
import { IconGauge } from '../../icons'
import { TableSkeleton } from '../../skeletons/TableSkeleton'
import type { RewardRule } from './panelShared'

/**
 * Built-in points for the events the ingest, triage and session paths award:
 * three rows of the server's LEGACY_POINT_TABLE (_shared/reputation.ts), which
 * applies when a project has no rule row for the event. That table also holds
 * older aliases (`submit`, `report_submit`, …) not listed here.
 * ActivityRulesTab.builtinPoints.test.ts checks these points against it.
 */
const BUILTIN_POINTS: ReadonlyArray<{ action: string; points: number }> = [
  { action: 'report.submitted', points: 10 },
  { action: 'report.triaged', points: 50 },
  { action: 'session_minute', points: 1 },
]

export function ActivityRulesTab({ canEdit }: { canEdit: boolean }) {
  const toast = useToast()
  const { data: rules, loading, error, reload } = usePageData<RewardRule[]>(
    `/v1/admin/rewards/rules`,
  )

  const [saving, setSaving] = useState(false)
  const [edited, setEdited] = useState<Record<string, Partial<RewardRule>>>({})

  const patch = (id: string, key: keyof RewardRule, value: unknown) => {
    setEdited((prev) => ({ ...prev, [id]: { ...prev[id], [key]: value } }))
  }

  const saveAll = useCallback(async () => {
    if (!canEdit) return
    setSaving(true)
    const payload = (rules ?? []).map((r) => ({ ...r, ...(edited[r.id] ?? {}) }))
    const res = await apiFetch('/v1/admin/rewards/rules', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    setSaving(false)
    if (res.ok) { toast.success('Rules saved'); setEdited({}); reload() }
    else toast.error('Save failed')
  }, [rules, edited, canEdit, reload, toast])

  // One-click "enable rewards with recommended defaults" (Workstream D4).
  const applyPresets = useCallback(async () => {
    if (!canEdit) return
    setSaving(true)
    const res = await apiFetch('/v1/admin/rewards/presets/apply', { method: 'POST' })
    setSaving(false)
    if (res.ok) { toast.success('Recommended rewards enabled'); reload() }
    else toast.error('Could not apply presets')
  }, [canEdit, reload, toast])

  if (loading) return <TableSkeleton rows={8} />
  if (error) return <ErrorAlert message={error} />

  const allRules = rules ?? []

  return (
    <div className="space-y-4">
      {!canEdit && (
        <div className="rounded-xl p-3 text-xs bg-warn-muted/50 text-warn-foreground border border-warn/25">
          Upgrade to Builder or higher to configure activity rules.
        </div>
      )}

      <Section
        title="Point rules"
        icon={<IconGauge />}
        action={
          canEdit && allRules.length > 0 ? (
            <Btn kind="save"
              variant="primary"
              size="sm"
              loading={saving}
              onClick={saveAll}
              disabled={Object.keys(edited).length === 0}
              title={Object.keys(edited).length === 0 ? 'Change a value to save' : undefined}
            >
              Save rules
            </Btn>
          ) : undefined
        }
      >
        {allRules.length === 0 ? (
          // Points are still awarded with no rule rows: the built-in values apply
          // (2026-11-18: "No custom rules yet" sat beside a feed of awarded points).
          // The three values as a table, not a sentence that wrapped "1." to the start of a
          // line where it read as a list number (2026-11-19).
          <div className="space-y-2" data-testid="rewards-builtin-values">
            <p className="text-xs font-medium text-fg">Built-in point values in use</p>
            <table className="text-xs">
              <thead className="sr-only">
                <tr><th>Event</th><th>Points</th></tr>
              </thead>
              <tbody className="divide-y divide-edge-subtle">
                {BUILTIN_POINTS.map((r) => (
                  <tr key={r.action}>
                    <td className="py-1 pr-6 text-fg-secondary">{r.action}</td>
                    <td className="py-1 text-right tabular-nums text-fg">{r.points}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-xs text-fg-muted">Copy them into rules you can edit; any recommended tier you don&apos;t have yet is added too.</p>
            {canEdit && (
              <Btn kind="save" variant="primary" size="sm" loading={saving} onClick={applyPresets}>
                Use recommended defaults
              </Btn>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-edge-subtle text-left text-fg-muted">
                  <th className="py-2 pr-4">Action</th>
                  <th className="py-2 pr-4">Base pts</th>
                  <th className="py-2 pr-4">Daily cap</th>
                  <th className="py-2 pr-4">Lifetime cap</th>
                  <th className="py-2">Enabled</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-edge-subtle">
                {allRules.map((rule) => {
                  const e = edited[rule.id] ?? {}
                  const cur = { ...rule, ...e }
                  return (
                    <tr key={rule.id}>
                      <td className="py-2 pr-4 text-fg-secondary">
                        {rule.action}
                        {/* No app of its own: a change here is a change for every app of the team. */}
                        {rule.project_id === null && <span className="text-fg-muted"> · all apps</span>}
                      </td>
                      <td className="py-2 pr-4">
                        <Input
                          type="number"
                          value={String(cur.base_points)}
                          onChange={(ev) => patch(rule.id, 'base_points', parseInt(ev.target.value, 10))}
                          disabled={!canEdit}
                          className="w-20"
                        />
                      </td>
                      <td className="py-2 pr-4">
                        <Input
                          type="number"
                          placeholder="∞"
                          value={cur.max_per_day != null ? String(cur.max_per_day) : ''}
                          onChange={(ev) => patch(rule.id, 'max_per_day', ev.target.value ? parseInt(ev.target.value, 10) : null)}
                          disabled={!canEdit}
                          className="w-20"
                        />
                      </td>
                      <td className="py-2 pr-4">
                        <Input
                          type="number"
                          placeholder="∞"
                          value={cur.max_per_user_lifetime != null ? String(cur.max_per_user_lifetime) : ''}
                          onChange={(ev) => patch(rule.id, 'max_per_user_lifetime', ev.target.value ? parseInt(ev.target.value, 10) : null)}
                          disabled={!canEdit}
                          className="w-20"
                        />
                      </td>
                      <td className="py-2">
                        <input
                          type="checkbox"
                          checked={Boolean(cur.enabled)}
                          onChange={(e) => patch(rule.id, 'enabled', e.target.checked)}
                          disabled={!canEdit}
                          className="h-3.5 w-3.5 rounded border-edge text-brand focus:ring-brand/50"
                        />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  )
}
