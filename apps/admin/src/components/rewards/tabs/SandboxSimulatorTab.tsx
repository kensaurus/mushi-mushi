/**
 * FILE: apps/admin/src/components/rewards/tabs/SandboxSimulatorTab.tsx
 * PURPOSE: The Rewards Sandbox simulator tab.
 */

import { useState, useCallback, useMemo } from 'react'
import { apiFetch } from '../../../lib/supabase'
import { usePageData } from '../../../lib/usePageData'
import { useToast } from '../../../lib/toast'
import { Section, Badge, Btn, Input, StatCard } from '../../ui'
import { IconQuery, IconClose } from '../../icons'
import { DEFAULT_SIM_LINES, knownActionNames } from '../rewardsView'
import type { ActivityFeed } from './panelShared'
import { HelpNote } from '../../ui/HelpNote'
import type { RewardRule } from './panelShared'

interface SimulationResult {
  total_points: number
  breakdown: Array<{ action: string; count: number; per_event: number; subtotal: number; capped: boolean; unknown: boolean }>
  reached_tier: { id: string; slug: string; display_name: string; host_credit_payload: unknown } | null
  next_tier: { id: string; slug: string; display_name: string; points_threshold: number } | null
}

export function SandboxSimulatorTab() {
  const toast = useToast()
  // Start from the action names the live feed shows ("report.submitted", "session_minute"),
  // and suggest the ones your rules and feed use (2026-11-18: the simulator said "report_submit").
  const [lines, setLines] = useState<Array<{ action: string; count: number }>>(() => DEFAULT_SIM_LINES.map((l) => ({ ...l })))
  const { data: simRules } = usePageData<RewardRule[]>('/v1/admin/rewards/rules')
  const { data: simFeed } = usePageData<ActivityFeed>('/v1/admin/rewards/activity')
  const actionNames = useMemo(() => knownActionNames(simRules, simFeed?.stats_24h.top_actions), [simRules, simFeed])
  const [result, setResult] = useState<SimulationResult | null>(null)
  const [running, setRunning] = useState(false)

  const addLine = useCallback(() => setLines((prev) => [...prev, { action: '', count: 1 }]), [])
  const updateLine = useCallback((idx: number, field: 'action' | 'count', value: string | number) =>
    setLines((prev) => prev.map((l, i) => i === idx ? { ...l, [field]: value } : l)), [])
  const removeLine = useCallback((idx: number) => setLines((prev) => prev.filter((_, i) => i !== idx)), [])

  const run = useCallback(async () => {
    const events = lines.filter((l) => l.action.trim() !== '')
    if (!events.length) { toast.error('Add at least one event'); return }
    setRunning(true)
    const res = await apiFetch<SimulationResult>('/v1/admin/rewards/simulate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events }),
    })
    setRunning(false)
    if (res.ok && res.data) setResult(res.data)
    else toast.error('Simulation failed')
  }, [lines, toast])

  return (
    <Section title="Sandbox simulator" icon={<IconQuery />}>
      <HelpNote className="mb-4">
        Enter a hypothetical activity log and see how many points it would earn and which tier it would
        reach — without touching real user data. Use this to tune rules before going live.
      </HelpNote>

      <div className="space-y-1.5 mb-4">
        {lines.map((line, i) => (
          // Phone: the action takes the full row so "screen_view_unique_per_day" isn't cut; no
          // "×" beside the remove button (2026-11-19).
          <div key={i} className="flex flex-wrap items-end gap-2 sm:flex-nowrap">
            <div className="min-w-0 basis-full sm:basis-auto sm:flex-1">
              <Input
                value={line.action}
                onChange={(e) => updateLine(i, 'action', e.target.value)}
                placeholder="action e.g. report.submitted"
                list="rewards-sim-actions"
                aria-label={`Event ${i + 1} action`}
              />
            </div>
            <div className="w-24">
              <Input
                type="number"
                min={1}
                max={10000}
                label={i === 0 ? 'Count' : undefined}
                aria-label={`Event ${i + 1} count`}
                value={String(line.count)}
                onChange={(e) => updateLine(i, 'count', parseInt(e.target.value, 10) || 1)}
              />
            </div>
            <Btn kind="destructive" glyph="none" variant="ghost" size="sm" onClick={() => removeLine(i)} aria-label={`Remove event ${i + 1}`}>
              <IconClose />
            </Btn>
          </div>
        ))}
        <datalist id="rewards-sim-actions">
          {actionNames.map((name) => <option key={name} value={name} />)}
        </datalist>
        <div className="flex items-center gap-2.5 pt-1">
          <Btn kind="save" glyph="edit" variant="ghost" size="sm" onClick={addLine}>+ Add event</Btn>
          <Btn kind="run" variant="primary" size="sm" loading={running} onClick={run}>Run simulation</Btn>
        </div>
      </div>

      {result && (
        <div className="space-y-4 pt-2 border-t border-edge-subtle">
          <div className="grid grid-cols-2 gap-2">
            <StatCard label="Total points" value={result.total_points.toLocaleString()} />
            <StatCard
              label="Reached tier"
              value={result.reached_tier?.display_name ?? '–'}
              accent={result.reached_tier ? 'text-ok' : undefined}
              delta={result.next_tier
                ? { value: `${(result.next_tier.points_threshold - result.total_points).toLocaleString()} to ${result.next_tier.display_name}`, positive: false }
                : undefined
              }
            />
          </div>

          <div>
            <div className="text-xs font-semibold text-fg-secondary mb-1.5">Breakdown</div>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-fg-muted border-b border-edge-subtle uppercase tracking-wider">
                  <th className="text-left py-1.5">Action</th>
                  <th className="text-right py-1.5">Count</th>
                  <th className="text-right py-1.5">Per event</th>
                  <th className="text-right py-1.5">Subtotal</th>
                  <th className="text-left py-1.5 pl-3">Note</th>
                </tr>
              </thead>
              <tbody>
                {result.breakdown.map((row, i) => (
                  <tr key={i} className="border-b border-edge-subtle">
                    <td className="py-1.5 font-mono text-fg">{row.action}</td>
                    <td className="text-right py-1.5 text-fg-muted tabular-nums">{row.count}</td>
                    <td className="text-right py-1.5 text-fg-muted tabular-nums">{row.unknown ? '–' : row.per_event}</td>
                    <td className="text-right py-1.5 font-semibold text-fg tabular-nums">
                      {row.unknown ? '–' : row.subtotal.toLocaleString()}
                    </td>
                    <td className="py-1.5 pl-3">
                      {row.unknown && <Badge tone="warn" className="text-2xs">unknown action</Badge>}
                      {row.capped && <Badge tone="info" className="text-2xs">daily cap applied</Badge>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {result.reached_tier?.host_credit_payload != null && (
            <div className="rounded-xl bg-surface-overlay border border-edge-subtle p-3">
              <div className="text-2xs font-semibold text-fg-secondary mb-1.5">
                Host credit payload that would fire
              </div>
              <pre className="text-2xs text-fg-muted overflow-auto font-mono">
                {JSON.stringify(result.reached_tier.host_credit_payload as Record<string, unknown>, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </Section>
  )
}
