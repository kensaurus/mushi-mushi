/**
 * FILE: apps/admin/src/components/fixes/QualityGateSettings.tsx
 * PURPOSE: The app's quality gate policy (ADR 0102), next to "Decide for me":
 *          on/off, which models may ship screen or copy changes without a
 *          person, how big a screen score drop holds a fix, whether a screen
 *          change needs a score, and the deploy workflow "Roll back" may run.
 *          Closed it is one line; "Change" opens the form; Save says what
 *          changed or what is wrong.
 */

import { useEffect, useState } from 'react'
import { Btn, Toggle } from '../ui'
import { loadQualityPolicy, parseModelList, saveQualityPolicy, type QualityPolicy } from '../../lib/qualityGate'

interface Props {
  projectId: string
  /** The rollback workflow, for the release list. */
  onWorkflow?: (path: string | null) => void
}

const INPUT = 'w-full rounded-sm border border-edge bg-surface px-2 py-1 text-2xs text-fg font-mono'

export function QualityGateSettings({ projectId, onWorkflow }: Props) {
  const [policy, setPolicy] = useState<QualityPolicy | null>(null)
  const [installed, setInstalled] = useState(true)
  const [workflow, setWorkflow] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [models, setModels] = useState('')
  const [drop, setDrop] = useState(1)
  const [wf, setWf] = useState('')
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null)

  useEffect(() => {
    let live = true
    void loadQualityPolicy(projectId).then((res) => {
      if (!live || !res.ok || !res.data) return
      setPolicy(res.data.policy)
      setInstalled(res.data.installed)
      setWorkflow(res.data.rollbackWorkflow)
      onWorkflow?.(res.data.rollbackWorkflow)
    })
    return () => {
      live = false
    }
  }, [projectId, onWorkflow])

  if (!policy) return null
  if (!installed) return <p className="text-2xs text-fg-muted">Quality gate: not set up on this server yet.</p>

  const save = async (patch: Partial<QualityPolicy> & { rollbackWorkflow?: string | null }, message: string) => {
    setSaving(true)
    setNotice(null)
    const res = await saveQualityPolicy(projectId, patch)
    setSaving(false)
    if (!res.ok || !res.data?.policy) {
      setNotice({ ok: false, message: res.error?.message ?? 'Could not save the quality gate.' })
      return false
    }
    setPolicy(res.data.policy)
    if (patch.rollbackWorkflow !== undefined) {
      setWorkflow(patch.rollbackWorkflow)
      onWorkflow?.(patch.rollbackWorkflow)
    }
    setNotice({ ok: true, message })
    return true
  }

  const startEdit = () => {
    setModels(policy.uiModels.join(', '))
    setDrop(policy.scoreDrop)
    setWf(workflow ?? '')
    setNotice(null)
    setOpen(true)
  }

  const submit = async () => {
    const ok = await save(
      { uiModels: parseModelList(models), scoreDrop: drop, rollbackWorkflow: wf.trim() || null },
      'Saved. New checks use it; press Check again on a fix to apply it now.',
    )
    if (ok) setOpen(false)
  }

  return (
    <div className="space-y-1 text-2xs" data-testid="quality-gate-settings">
      <div className="flex flex-wrap items-center gap-2">
        <Toggle
          label="Quality gate"
          ariaLabel="Hold AI fixes that make screens worse, break design rules, or change screens from a model this app does not trust"
          checked={policy.enabled}
          disabled={saving}
          onChange={(enabled) => void save({ enabled }, enabled ? 'Quality gate on.' : 'Quality gate off: AI fixes are no longer held for quality.')}
        />
        <span className="min-w-0 text-fg-muted" data-testid="quality-gate-summary">
          {policy.enabled
            ? `Screens may ship without you from: ${policy.uiModels.length ? policy.uiModels.join(', ') : 'no model'} · holds a ${policy.scoreDrop}-point score drop`
            : 'Off: fixes are not held for quality.'}
          {workflow ? ` · rollback redeploys with ${workflow}` : ''}
        </span>
        {!open && (
          <Btn size="sm" variant="ghost" onClick={startEdit} data-testid="quality-gate-change">
            Change
          </Btn>
        )}
      </div>
      {open && (
        <div className="space-y-1.5 border-l-2 border-rule pl-2" data-testid="quality-gate-form">
          <label className="block space-y-0.5">
            <span className="text-fg-secondary">Models that may ship screen and copy changes without you (comma-separated, * matches any text)</span>
            <input className={INPUT} value={models} onChange={(e) => setModels(e.target.value)} placeholder="claude-opus-*, grok-4.7-*" />
          </label>
          <label className="block space-y-0.5">
            <span className="text-fg-secondary">Hold a fix when a screen&apos;s 0–10 score drops by</span>
            <select className={INPUT} value={drop} onChange={(e) => setDrop(Number(e.target.value))}>
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n} {n === 1 ? 'point' : 'points'} or more
                </option>
              ))}
            </select>
          </label>
          <Toggle
            label="A screen change needs a screen score"
            ariaLabel="Wait for a person when a screen change has no screen score"
            checked={policy.requireScreens}
            disabled={saving}
            onChange={(requireScreens) => void save({ requireScreens }, requireScreens ? 'Screen changes without a score now wait for you.' : 'Screen changes without a score may ship (listed as not checked).')}
          />
          <label className="block space-y-0.5">
            <span className="text-fg-secondary">Deploy workflow &quot;Roll back&quot; runs (optional)</span>
            <input className={INPUT} value={wf} onChange={(e) => setWf(e.target.value)} placeholder=".github/workflows/deploy.yml" />
          </label>
          <div className="flex gap-1.5">
            <Btn size="sm" onClick={() => void submit()} loading={saving} data-testid="quality-gate-save">
              Save
            </Btn>
            <Btn size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Btn>
          </div>
        </div>
      )}
      {notice && (
        <p role="status" data-testid="quality-gate-notice" className={notice.ok ? 'text-fg-secondary' : 'text-warn'}>
          <span aria-hidden="true">{notice.ok ? '✓ ' : '! '}</span>
          {notice.message}
        </p>
      )}
    </div>
  )
}
