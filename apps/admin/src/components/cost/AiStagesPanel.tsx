/**
 * FILE: apps/admin/src/components/cost/AiStagesPanel.tsx
 * PURPOSE: The Costs page's "AI stages" tab.
 *          One ruled table: each AI task, the model that ran it, where, its
 *          30-day calls, cost and speed. No boxes inside boxes (ADR 0099).
 */
import { usePageData } from '../../lib/usePageData'
import { PageLoadError } from '../PageLoadError'
import { ResponsiveTable } from '../ResponsiveTable'
import { TableSkeleton } from '../skeletons/TableSkeleton'
import { EmptySectionMessage } from '../report-detail/ReportClassification'
import { Section } from '../ui'
import { ModelChip, UsdAmount } from './CostDisplayChips'
import { taskName } from '../../lib/llmOperations'
import { formatMs, stageTableRows, whereLabel, type AiStagesData } from './aiStagesView'

export function AiStagesPanel({ projectId }: { projectId: string }) {
  const path = `/v1/admin/costs/stages?project_id=${projectId}`
  const { data, loading, error, reload } = usePageData<AiStagesData>(path)
  if (error) return <PageLoadError error={error} resource="AI stages" endpoint={path} onRetry={reload} />
  return (
    <div className="space-y-4">
      <Section title="AI stages, last 30 days">
        {loading || !data ? <TableSkeleton rows={4} /> : <StageTable data={data} />}
      </Section>
    </div>
  )
}

function StageTable({ data }: { data: AiStagesData }) {
  const rows = stageTableRows(data)
  if (!rows.length) return <EmptySectionMessage text="No AI calls in the last 30 days." hint="Tasks appear here once reports are checked." />
  return (
    <>
      <ResponsiveTable ariaLabel="AI stages">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-edge-subtle text-left text-2xs text-fg-muted">
              <th className="py-1.5 pr-3 font-medium">Task</th>
              <th className="py-1.5 pr-3 font-medium">Model</th>
              <th className="py-1.5 pr-3 font-medium">Where</th>
              <th className="py-1.5 pr-3 text-right font-medium">Calls</th>
              <th className="py-1.5 pr-3 text-right font-medium">Cost</th>
              <th className="py-1.5 pr-3 text-right font-medium">Typical / slow</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ key, stage }) => (
              <tr key={key} className="border-b border-edge-subtle align-top last:border-0">
                <td className="py-1.5 pr-3">
                  <span className="text-fg" title={key}>{taskName(key)}</span>
                </td>
                <td className="py-1.5 pr-3">
                  <span className="flex flex-wrap gap-1">{(stage.models ?? []).map((m) => <ModelChip key={m} model={m} />)}</span>
                </td>
                <td className="py-1.5 pr-3 text-fg-secondary">{whereLabel(stage)}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{stage.calls}{stage.failed ? <span className="text-2xs text-fg-muted"> ({stage.failed} failed)</span> : null}</td>
                <td className="py-1.5 pr-3 text-right"><UsdAmount value={stage.cost_usd} /></td>
                <td className="py-1.5 pr-3 text-right tabular-nums text-fg-secondary">{`${formatMs(stage.p50_ms)} / ${formatMs(stage.p95_ms)}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ResponsiveTable>
      <p className="mt-2 text-2xs text-fg-secondary" data-testid="ai-stages-not-counted">Local calls cost $0: electricity is not counted.</p>
    </>
  )
}
