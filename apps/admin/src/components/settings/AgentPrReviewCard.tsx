/**
 * FILE: apps/admin/src/components/settings/AgentPrReviewCard.tsx
 * PURPOSE: Settings → General → "Review cloud agent pull requests" (ADR
 *          0030). On by default: Claude Opus 5.5 reviews every pull request a
 *          cloud coding agent opens as a fix, on the project's Anthropic key,
 *          and a "hold" verdict blocks merging from Mushi without an override.
 *
 *          Reads and writes `agent_pr_review_enabled` and the reviewer model
 *          `agent_pr_review_model` (ADR 0039; empty = the platform default)
 *          through GET / PATCH /v1/admin/settings (project admins only on
 *          write). The model saves as soon as it is picked.
 */

import { useCallback, useEffect, useState } from 'react'
import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { useEntitlements } from '../../lib/useEntitlements'
import { ErrorAlert, Toggle } from '../ui'
import { ConfigHelp } from '../ConfigHelp'
import { Details } from '../ui/Details'
import { Readout, SettingsList, SettingsRow, SettingValue } from './SettingsRow'
import { ClaudeModelSelect } from './ClaudeModelSelect'
import { effectiveModelId, modelLabel } from '../../lib/claudeModels'

interface AgentPrReviewSettings {
  agent_pr_review_enabled?: boolean
  agent_pr_review_model?: string | null
}

export function AgentPrReviewCard({ projectId }: { projectId: string | null }) {
  const toast = useToast()
  // The server takes this from an owner or admin; anyone else reads what is saved.
  const maySettle = mayManageActiveOrg(useEntitlements().projectRole)
  const [enabled, setEnabled] = useState<boolean | null>(null)
  // False when the server has no such column yet (migration not applied).
  const [available, setAvailable] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [model, setModel] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoadError(null)
    const res = await apiFetch<AgentPrReviewSettings>('/v1/admin/settings')
    if (!res.ok) {
      setLoadError(res.error?.message ?? 'Could not load the agent PR review setting')
      return
    }
    const value = res.data?.agent_pr_review_enabled
    setAvailable(typeof value === 'boolean')
    setEnabled(value !== false)
    setModel(res.data?.agent_pr_review_model ?? null)
  }, [])

  useEffect(() => {
    void load()
  }, [load, projectId])

  async function change(next: boolean) {
    setSaving(true)
    const res = await apiFetch('/v1/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify({ agent_pr_review_enabled: next }),
    })
    setSaving(false)
    if (!res.ok) {
      toast.error('Could not change the agent PR review', res.error?.message)
      return
    }
    setEnabled(next)
    toast.success(next ? 'Agent PR review is on' : 'Agent PR review is off')
  }

  async function changeModel(next: string) {
    const previous = model
    setModel(next)
    const res = await apiFetch('/v1/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify({ agent_pr_review_model: next }),
    })
    if (!res.ok) {
      setModel(previous)
      toast.error('Could not change the review model', res.error?.message)
      return
    }
    toast.success(`Reviews now run on ${modelLabel(next)}`)
  }

  return (
    <SettingsList title="Cloud agent pull requests">
      <SettingsRow
        title={
          <span className="inline-flex items-center gap-1">
            Review cloud agent pull requests
            <ConfigHelp helpId="settings.general.agent_pr_review" />
          </span>
        }
        purpose="Answers merge, fix first or hold on each one."
        note={
          <Details className="text-xs" summary="What it reads, and what it costs">
            The review model below reads every pull request that Cursor or a GitHub cloud agent opens as a fix, with the bug
            report and CI, and answers merge, fix first or hold. A hold stops merging from Mushi Mushi until a member chooses
            to merge anyway, with a reason. It runs on your Anthropic key (usually $0.05 to $0.20 a review) and is
            skipped without one.
          </Details>
        }
        action={
          maySettle ? (
            <Toggle
              ariaLabel="Review cloud agent pull requests"
              checked={enabled === true}
              disabled={enabled === null || saving || !available}
              onChange={(next) => void change(next)}
            />
          ) : enabled !== null && available ? (
            <SettingValue>{enabled ? 'On' : 'Off'}</SettingValue>
          ) : null
        }
      >
        {available && enabled !== null && !maySettle ? <Readout items={[['Review model', modelLabel(effectiveModelId(model, 'pr_review'))]]} /> : null}
        {available && enabled !== null && maySettle ? (
          <ClaudeModelSelect role="pr_review" label="Review model" value={model} onChange={(id) => void changeModel(id)} />
        ) : null}
        {!available && enabled !== null ? (
          <p className="text-xs text-fg-faint">This setting becomes available after the next server update.</p>
        ) : null}
        {loadError ? <ErrorAlert title="Agent PR review" message={loadError} onRetry={() => void load()} /> : null}
      </SettingsRow>
    </SettingsList>
  )
}
