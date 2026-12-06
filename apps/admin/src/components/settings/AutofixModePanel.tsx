/**
 * FILE: apps/admin/src/components/settings/AutofixModePanel.tsx
 * PURPOSE: Settings → General → Fixes: the autonomy dial (ADR 0075 §5), one
 *          three-option control. New apps start at "Diagnose only".
 *
 *          GET  /v1/admin/projects/:id/autofix          autofix_mode + can_toggle
 *          POST /v1/admin/projects/:id/autofix/toggle   { mode }
 *
 *          The server writes autofix_mode and autofix_enabled together, so
 *          the Integrations switch and this control never disagree. Only a
 *          project owner or admin may change it; others see it read-only.
 *          Nothing merges without a person in any position.
 */

import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { useActiveProjectId } from '../ProjectSwitcher'
import { SegmentedControl } from '../ui'
import { SettingsList, SettingsRow } from './SettingsRow'
import { AUTOFIX_MODE_OPTIONS, autofixModeHelp, isAutofixMode, type AutofixMode } from './autofixMode'
import { docsUrl } from '../../lib/docsUrl'
import { LINK_ACCENT } from '../../lib/chipTone'

/** The public page on what an agent may do in a repo, and its brakes (docs, test-pinned to the server). */
const REPO_SAFETY_DOC = '/concepts/what-mushi-does-in-your-repo'

interface AutofixState {
  autofix_enabled: boolean
  autofix_mode?: string
  can_toggle?: boolean
}

export function AutofixModePanel() {
  const projectId = useActiveProjectId()
  const toast = useToast()
  const [mode, setMode] = useState<AutofixMode | null>(null)
  const [canChange, setCanChange] = useState(false)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    if (!projectId) return
    const res = await apiFetch<AutofixState>(`/v1/admin/projects/${projectId}/autofix`)
    if (!res.ok || !res.data) return
    const m = res.data.autofix_mode
    // An older server sends only the switch. A position nobody chose is the safe one (ADR 0121):
    // on means "when I ask", never "on their own".
    setMode(isAutofixMode(m) ? m : res.data.autofix_enabled ? 'on_request' : 'diagnose_only')
    setCanChange(res.data.can_toggle === true)
  }, [projectId])

  useEffect(() => {
    void load()
  }, [load])

  async function choose(next: AutofixMode) {
    if (!projectId || saving || next === mode) return
    const previous = mode
    setMode(next)
    setSaving(true)
    const res = await apiFetch(`/v1/admin/projects/${projectId}/autofix/toggle`, {
      method: 'POST',
      body: JSON.stringify({ mode: next }),
    })
    setSaving(false)
    if (!res.ok) {
      setMode(previous)
      toast.error('Not saved', res.error?.code === 'FORBIDDEN' ? 'Only a project owner or admin can change this.' : res.error?.message)
      return
    }
    toast.success('Saved', autofixModeHelp(next))
  }

  if (!projectId || !mode) return null

  return (
    <SettingsList id="autofix-mode" title="Fixes" description="Nothing merges without you, in any setting.">
      <SettingsRow title="What Mushi Mushi does with a bug" purpose={autofixModeHelp(mode)}>
        <SegmentedControl<AutofixMode>
          ariaLabel="What Mushi Mushi does with a bug"
          value={mode}
          options={AUTOFIX_MODE_OPTIONS.map((o) => ({ id: o.id, label: o.label }))}
          onChange={(next) => void choose(next)}
          disabled={!canChange || saving}
          wrap
        />
        {!canChange && <p className="text-xs text-fg-muted">Only a project owner or admin can change this.</p>}
        <a href={docsUrl(REPO_SAFETY_DOC)} target="_blank" rel="noreferrer" className={`text-xs ${LINK_ACCENT}`}>
          What Mushi Mushi may do in your repo
        </a>
      </SettingsRow>
    </SettingsList>
  )
}
