/**
 * FILE: apps/admin/src/components/settings/FixAgentChoice.tsx
 * PURPOSE: Who writes this app's fixes (project_settings.autofix_agent): Mushi Mushi's fixer,
 *          Cursor or GitHub's coding agent. One control, used on Settings → General → Fixes and
 *          on Spend credits.
 *
 *          GET /v1/admin/projects/:id/fix-agent   agent, can_change, cursor_key
 *          PUT /v1/admin/projects/:id/fix-agent   { agent }  (owner or admin, audited)
 *
 *          user-walk 2026-12-06: nothing in the console set this, so an app with a working
 *          Cursor key stayed on Mushi Mushi's fixer, and switching took a database edit. Start a
 *          fix and Answer and retry run the chosen agent; a Retry can still pick its own.
 *          Local workers are not chosen here: they take an app's reports through their lanes.
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { SegmentedControl } from '../ui'
import { BrandIcon } from '../ui/BrandIcon'
import { BrandName } from '../ui/titleIcons'
import { NumbersUnread } from '../ui/numbers-unread'
import { SettingsRow, SettingValue } from './SettingsRow'
import { fixAgentKind } from '../../lib/fixAgentName'

type FixAgent = 'claude_code' | 'cursor_cloud' | 'github_cloud_agent'

interface FixAgentState {
  agent: string
  can_change?: boolean
  cursor_key?: boolean
}

// Each agent by its one name (lib/fixAgentName), the name its fix attempts show (walk r9 NEW 10).
const OPTIONS: ReadonlyArray<{ id: FixAgent; label: string }> = (['claude_code', 'cursor_cloud', 'github_cloud_agent'] as const).map((id) => ({
  id,
  label: fixAgentKind({ agent: id })!,
}))

const isFixAgent = (v: unknown): v is FixAgent => OPTIONS.some((o) => o.id === v)

/**
 * `asRow`: a settings row, its label left and the choice at the right edge, in a panel that already says
 * who may change it. `cursorRows`: the rows that follow it while the choice is Cursor and has a key.
 */
export function FixAgentChoice({ projectId, asRow = false, cursorRows }: { projectId: string; asRow?: boolean; cursorRows?: ReactNode }) {
  const toast = useToast()
  const [state, setState] = useState<FixAgentState | null>(null)
  const [saving, setSaving] = useState(false)

  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    const res = await apiFetch<FixAgentState>(`/v1/admin/projects/${projectId}/fix-agent`)
    setFailed(!(res.ok && res.data))
    if (res.ok && res.data) setState(res.data)
  }, [projectId])

  useEffect(() => {
    void load()
  }, [load])

  async function choose(next: FixAgent) {
    if (!state || saving || next === state.agent) return
    const previous = state
    setState({ ...state, agent: next })
    setSaving(true)
    const res = await apiFetch(`/v1/admin/projects/${projectId}/fix-agent`, { method: 'PUT', body: JSON.stringify({ agent: next }) })
    setSaving(false)
    if (!res.ok) {
      setState(previous)
      toast.error('Not saved', res.error?.code === 'FORBIDDEN' ? 'Only a project owner or admin can change this.' : res.error?.message)
      return
    }
    toast.success('Saved', `${OPTIONS.find((o) => o.id === next)!.label} writes this app's fixes from now on.`)
  }

  if (!state && failed) return <NumbersUnread what="who writes this app's fixes" failed onRetry={() => void load()} />
  if (!state) return null
  const value = isFixAgent(state.agent) ? state.agent : ('' as FixAgent)
  const control =
    state.can_change === true ? (
      <SegmentedControl<FixAgent>
        ariaLabel="Who writes this app's fixes"
        value={value}
        options={OPTIONS.map((o) => ({ id: o.id, label: o.label, icon: <BrandIcon brand={o.id} size={14} decorative /> }))}
        onChange={(next) => void choose(next)}
        disabled={saving}
        wrap
        className="inline-flex"
      />
    ) : (
      // Who may not change it reads the choice (ADR 0147: no dead buttons).
      <SettingValue data-testid="fix-agent-value">
        <BrandName brand={value}>{OPTIONS.find((o) => o.id === value)?.label ?? 'Not set'}</BrandName>
      </SettingValue>
    )
  const noKey =
    value === 'cursor_cloud' && state.cursor_key !== true ? (
      // An error and its setup step: one visible line (text walls round 3, regression fix).
      <p className="text-sm text-warn" data-testid="fix-agent-no-cursor-key">
        No Cursor key for this app, so a Cursor fix cannot start. Add one in Settings, AI keys.
      </p>
    ) : null
  if (asRow) {
    return (
      <>
        <div data-testid="fix-agent-choice">
          <SettingsRow
            title="Who writes the fixes"
            tag="Default for Start a fix"
            purpose="The coding agent Start a fix and Answer and retry use. A Retry can pick another."
            action={control}
            below={noKey}
          />
        </div>
        {value === 'cursor_cloud' && state.cursor_key === true ? cursorRows : null}
      </>
    )
  }
  return (
    <div className="space-y-2" data-testid="fix-agent-choice">
      <div>{control}</div>
      {noKey}
      {state.can_change !== true && <p className="text-sm text-fg-secondary">Only a project owner or admin can change this.</p>}
    </div>
  )
}
