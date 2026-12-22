/**
 * FILE: apps/admin/src/components/cost/AiStagesPanel.tsx
 * PURPOSE: The Costs page's "AI stages" tab (local models P0, release 9).
 *          One ruled table: each AI task, the model that ran it, where, its
 *          30-day calls, cost and speed, and how often the app's local model
 *          agreed in shadow runs. Under it, owners and admins choose which
 *          small tasks a local model shadows. No boxes inside boxes (ADR 0099).
 */
import { useCallback, useEffect, useState } from 'react'
import { apiFetch, invalidateApiCache } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { useToast } from '../../lib/toast'
import { describeActionError } from '../../lib/actionError'
import { PageLoadError } from '../PageLoadError'
import { ResponsiveTable } from '../ResponsiveTable'
import { TableSkeleton } from '../skeletons/TableSkeleton'
import { EmptySectionMessage } from '../report-detail/ReportClassification'
import { Btn, Input, Section, SelectField } from '../ui'
import { ModelChip, UsdAmount } from './CostDisplayChips'
import { formatMs, LOCAL_MODEL_TAG_RE, shadowVerdict, stageTableRows, taskLabel, whereLabel, type AiStagesData, type TaskPolicy } from './aiStagesView'
import { HelpNote } from '../ui/HelpNote'

export function AiStagesPanel({ projectId }: { projectId: string }) {
  const path = `/v1/admin/costs/stages?project_id=${projectId}`
  const { data, loading, error, reload } = usePageData<AiStagesData>(path)
  if (error) return <PageLoadError error={error} resource="AI stages" endpoint={path} onRetry={reload} />
  return (
    <div className="space-y-4">
      <Section title="AI stages, last 30 days">
        {loading || !data ? <TableSkeleton rows={4} /> : <StageTable data={data} />}
      </Section>
      {data ? <ShadowPolicies data={data} projectId={projectId} onSaved={() => { invalidateApiCache(path); reload() }} /> : null}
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
              <th className="py-1.5 font-medium">Local model, in shadow</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ key, stage, shadow }) => (
              <tr key={key} className="border-b border-edge-subtle align-top last:border-0">
                <td className="py-1.5 pr-3">
                  <span className="text-fg">{taskLabel(key)}</span>
                  {data.neverLocal.includes(key) ? <span className="block text-2xs text-fg-muted">Cloud only: it writes or grades code</span> : null}
                </td>
                <td className="py-1.5 pr-3">
                  <span className="flex flex-wrap gap-1">{(stage?.models ?? []).map((m) => <ModelChip key={m} model={m} />)}</span>
                </td>
                <td className="py-1.5 pr-3 text-fg-secondary">{stage ? whereLabel(stage) : '–'}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{stage?.calls ?? 0}{stage?.failed ? <span className="text-2xs text-fg-muted"> ({stage.failed} failed)</span> : null}</td>
                <td className="py-1.5 pr-3 text-right">{stage ? <UsdAmount value={stage.cost_usd} /> : '–'}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums text-fg-secondary">{stage ? `${formatMs(stage.p50_ms)} / ${formatMs(stage.p95_ms)}` : '–'}</td>
                <td className="py-1.5 text-fg-secondary">
                  {shadow.length === 0 ? '–' : shadow.map((s) => (
                    <span key={s.model} className="block">
                      <ModelChip model={s.model} /> {shadowVerdict(s, data.minEvidence)}
                      {s.p50_ms != null ? <span className="text-2xs text-fg-muted"> · {formatMs(s.p50_ms)} typical, $0</span> : null}
                    </span>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ResponsiveTable>
      {/* text walls round 3: what is not counted and a waiting state stay on screen; "Agrees" is explained in the (i). */}
      <div className="mt-2 flex items-start gap-1 text-2xs text-fg-secondary" data-testid="ai-stages-not-counted">
        <span>
          Local calls cost $0: electricity is not counted.
          {data.queued ? ` ${data.queued} shadow run(s) wait for your worker.` : ''}
        </span>
        <HelpNote>
          &quot;Agrees&quot; compares the local answer with the cloud model&apos;s on category and severity; it is not accuracy, and the local answer is never used.
        </HelpNote>
      </div>
    </>
  )
}

function ShadowPolicies({ data, projectId, onSaved }: { data: AiStagesData; projectId: string; onSaved: () => void }) {
  const toast = useToast()
  const [draft, setDraft] = useState<Record<string, TaskPolicy>>(data.policies)
  const [saving, setSaving] = useState(false)
  useEffect(() => setDraft(data.policies), [data.policies])

  const setTask = (task: string, next: TaskPolicy | null) =>
    setDraft((prev) => {
      const out = { ...prev }
      if (next) out[task] = next
      else delete out[task]
      return out
    })

  const bad = Object.entries(draft).find(([, p]) => p.mode === 'shadow' && !LOCAL_MODEL_TAG_RE.test(p.model))
  const save = useCallback(async () => {
    setSaving(true)
    const res = await apiFetch<{ policies: Record<string, TaskPolicy> }>(`/v1/admin/costs/ai-task-policies?project_id=${projectId}`, {
      method: 'PUT',
      body: JSON.stringify({ policies: draft }),
    })
    setSaving(false)
    if (res.ok) {
      toast.success('Local model choices saved')
      onSaved()
    } else {
      toast.error('Could not save', describeActionError(res.error, 'Try again in a moment.'))
    }
  }, [draft, projectId, toast, onSaved])

  return (
    <Section title="Try a local model">
      <HelpNote className="mb-3">
        For these small tasks, your own Mushi Mushi worker can run a local model (Ollama, vLLM, LM Studio) on the same input
        after the cloud model has decided, so you see how often they agree before you change anything. Security reports
        and critical or high ones are never sent. The worker needs <code className="font-mono">localModels</code> in its
        worker.json.
        {data.flagOn ? '' : ' This app is not in the early ring yet, so nothing runs until it is.'}
      </HelpNote>
      <ResponsiveTable ariaLabel="Local model choices">
        <table className="w-full text-sm">
          <tbody>
            {data.localTasks.map((task) => {
              const p = draft[task]
              return (
                <tr key={task} className="border-b border-edge-subtle last:border-0">
                  <td className="py-1.5 pr-3 text-fg">{taskLabel(task)}</td>
                  <td className="py-1.5 pr-3">
                    <SelectField
                      aria-label={`${taskLabel(task)}: where it runs`}
                      value={p?.mode ?? 'cloud'}
                      disabled={!data.canEdit}
                      onChange={(e) => setTask(task, e.target.value === 'shadow' ? { mode: 'shadow', model: p?.model ?? '' } : null)}
                    >
                      <option value="cloud">Cloud only</option>
                      <option value="shadow">Also a local model, compared only</option>
                    </SelectField>
                  </td>
                  <td className="py-1.5">
                    {p?.mode === 'shadow' ? (
                      <Input
                        aria-label={`${taskLabel(task)}: local model tag`}
                        placeholder="qwen3:8b"
                        value={p.model}
                        disabled={!data.canEdit}
                        error={p.model && !LOCAL_MODEL_TAG_RE.test(p.model) ? 'A tag such as qwen3:8b' : undefined}
                        onChange={(e) => setTask(task, { mode: 'shadow', model: e.target.value.trim() })}
                      />
                    ) : null}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </ResponsiveTable>
      <div className="mt-3 flex items-center gap-3">
        <Btn kind="save" size="sm" onClick={save} disabled={!data.canEdit || saving || !!bad}>
          {saving ? 'Saving…' : 'Save'}
        </Btn>
        {!data.canEdit ? <span className="text-2xs text-fg-muted">Only owners and admins can change this.</span> : null}
      </div>
    </Section>
  )
}
