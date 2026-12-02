/**
 * FILE: apps/admin/src/components/prompt-lab/PromptDriftCard.tsx
 * PURPOSE: Weekly grade per prompt version and model, in plain words, with
 *          the drops the nightly grading run also posts to Slack (ADR 0089).
 *          Shown on Prompt Lab and Triage grading.
 */

import { Card, EmptyState } from '../ui'
import { useActiveProjectId } from '../ProjectSwitcher'
import { usePageData } from '../../lib/usePageData'
import { STAGE_LABELS } from './types'
import { changeWords, promptDriftRows, type PromptDriftData } from './promptDrift'

export function PromptDriftCard() {
  const projectId = useActiveProjectId()
  const path = projectId
    ? `/v1/admin/prompt-lab/drift?project=${encodeURIComponent(projectId)}`
    : '/v1/admin/prompt-lab/drift'
  const { data, loading } = usePageData<PromptDriftData>(path)
  const rows = promptDriftRows(data?.weeks)
  const alerts = data?.alerts ?? []

  return (
    <section data-testid="prompt-drift-card">
      <Card elevated className="p-3">
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-xs font-semibold text-fg-secondary">Grades by prompt version, week by week</h3>
          <span className="text-2xs text-fg-faint">last 6 weeks</span>
        </div>
        {alerts.length > 0 && (
          <ul className="mb-2 space-y-1" data-testid="prompt-drift-alerts">
            {alerts.map((a) => (
              <li key={`${a.stage}|${a.promptVersion}|${a.model}`} role="status" className="text-2xs text-warn leading-snug">
                {a.message}
              </li>
            ))}
          </ul>
        )}
        {loading ? (
          <p className="text-2xs text-fg-muted">Loading grades…</p>
        ) : rows.length === 0 ? (
          <EmptyState
            title="No grades yet"
            description="Once Triage grading has graded reports, each prompt version's weekly grade shows here, so a drop after a prompt or model change is easy to spot."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-2xs" data-testid="prompt-drift-rows">
              <thead>
                <tr className="text-left text-fg-faint">
                  <th className="py-1 pr-2 font-normal">Step</th>
                  <th className="py-1 pr-2 font-normal">Version</th>
                  <th className="py-1 pr-2 font-normal">Model</th>
                  <th className="py-1 pr-2 font-normal text-right">Latest grade</th>
                  <th className="py-1 pr-2 font-normal">Against the week before</th>
                  <th className="py-1 font-normal text-right">Graded</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-edge-subtle">
                {rows.map((r) => (
                  <tr key={r.key}>
                    <td className="py-1 pr-2 text-fg-secondary">{STAGE_LABELS[r.stage] ?? r.stage}</td>
                    <td className="py-1 pr-2 text-fg font-mono truncate max-w-[12rem]" title={r.version}>{r.version}</td>
                    <td className="py-1 pr-2 text-fg-muted font-mono">{r.model}</td>
                    <td className="py-1 pr-2 text-right tabular-nums text-fg">{r.latestScore.toFixed(2)}</td>
                    <td className={`py-1 pr-2 ${r.change != null && r.change <= -0.05 ? 'text-warn' : 'text-fg-muted'}`}>{changeWords(r.change)}</td>
                    <td className="py-1 text-right tabular-nums text-fg-muted">{r.latestGrades}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </section>
  )
}
