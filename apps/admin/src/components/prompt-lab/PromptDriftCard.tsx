/**
 * FILE: apps/admin/src/components/prompt-lab/PromptDriftCard.tsx
 * PURPOSE: Weekly grade per prompt version and model, in plain words, with
 *          the drops the nightly grading run also posts to Slack (ADR 0089).
 *          Shown on Prompt Lab and Triage grading.
 */

import { Section } from '../ui'
import { BarCell } from '../signal/BarCell'
import { StatusGlyph } from '../signal/StatusGlyph'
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
      <Section title="Grades week by week" action={<span className="text-sm text-fg-secondary">last 6 weeks</span>}>
        {alerts.length > 0 && (
          <ul className="mb-2 space-y-1" data-testid="prompt-drift-alerts">
            {alerts.map((a) => (
              <li key={`${a.stage}|${a.promptVersion}|${a.model}`} role="status" className="flex items-baseline gap-1.5 text-sm text-warn-foreground">
                <StatusGlyph tone="warn" />
                <span>{a.message}</span>
              </li>
            ))}
          </ul>
        )}
        {loading ? (
          <p className="text-sm text-fg-secondary">Loading grades…</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-fg-secondary">No grades yet. Each version's weekly grade shows here once Triage grading has run.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table data-table-flush w-full" data-testid="prompt-drift-rows">
              <thead>
                <tr>
                  <th>Step</th>
                  <th>Version</th>
                  <th className="hidden lg:table-cell">Model</th>
                  <th>Latest score</th>
                  <th>Against the week before</th>
                  <th className="text-right">Reports graded</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key}>
                    <td className="font-medium text-fg">{STAGE_LABELS[r.stage] ?? r.stage}</td>
                    <td className="max-w-48 truncate text-fg-secondary" title={r.version}>{r.version}</td>
                    <td className="hidden text-fg-secondary lg:table-cell">{r.model}</td>
                    <td><BarCell value={Math.round(r.latestScore * 100)} max={100} text={`${Math.round(r.latestScore * 100)}%`} widthClass="w-16" /></td>
                    <td className={r.change != null && r.change <= -0.05 ? 'text-warn-foreground' : 'text-fg-secondary'}>{changeWords(r.change)}</td>
                    <td className="text-right tabular-nums text-fg-secondary">{r.latestGrades}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </section>
  )
}
