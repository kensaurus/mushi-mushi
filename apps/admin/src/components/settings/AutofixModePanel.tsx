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
 *          Who merges is another switch, "Decide for me" (autofixMode.ts whoMergesWords).
 */

import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'
import { useActiveProjectId } from '../ProjectSwitcher'
import { SegmentedControl } from '../ui'
import { PageLoadError } from '../PageLoadError'
import { PanelSkeleton } from '../skeletons/PanelSkeleton'
import { SettingsList, SettingsRow, SettingValue } from './SettingsRow'
import { AUTOFIX_MODE_OPTIONS, autofixModeHelp, isAutofixMode, whoMergesWords, type AutofixMode } from './autofixMode'
import { CursorTurns } from './CursorTurns'
import { FixAgentChoice } from './FixAgentChoice'
import { Details } from '../ui/Details'
import { FixRoleModels } from './FixRoleModels'

interface AutofixState {
  autofix_enabled: boolean
  autofix_mode?: string
  /** "Decide for me" (Fixes, Pull requests); absent on an older server. */
  auto_decide?: boolean
  can_toggle?: boolean
  /** ADR 0134: the kinds of report "confident" fixes on its own, in words. Absent on an older server. */
  certified_kinds?: string[]
  /** How many apps on this server a kind has to come from. Absent on an older server. */
  certified_min_apps?: number
}

export function AutofixModePanel() {
  const projectId = useActiveProjectId()
  const toast = useToast()
  const { projectRole } = useEntitlements()
  const [mode, setMode] = useState<AutofixMode | null>(null)
  // P-AF1 (2026-12-05 live on glot): an app nobody set has no stored position. It used to show the
  // position Mushi falls back to as if chosen, and a click on it did nothing. Now nothing is
  // selected, the row says so, and a click on any position saves it.
  const [chosen, setChosen] = useState(false)
  const [canChange, setCanChange] = useState(false)
  const [autoDecide, setAutoDecide] = useState<boolean | undefined>()
  const [saving, setSaving] = useState(false)
  const [readError, setReadError] = useState<string | null>(null)
  const [certifiedKinds, setCertifiedKinds] = useState<string[] | null>(null)
  const [minApps, setMinApps] = useState<number | null>(null)

  const load = useCallback(async () => {
    if (!projectId) return
    setReadError(null)
    const res = await apiFetch<AutofixState>(`/v1/admin/projects/${projectId}/autofix`)
    if (!res.ok || !res.data) {
      setReadError(`${res.error?.message ?? 'No answer'} (${res.error?.code ?? 'UNKNOWN'})`)
      return
    }
    const m = res.data.autofix_mode
    // An older server sends only the switch. A position nobody chose is the safe one (ADR 0121):
    // on means "when I ask", never "on their own".
    setMode(isAutofixMode(m) ? m : res.data.autofix_enabled ? 'on_request' : 'diagnose_only')
    setChosen(isAutofixMode(m))
    setCanChange(res.data.can_toggle === true)
    setAutoDecide(res.data.auto_decide)
    setCertifiedKinds(Array.isArray(res.data.certified_kinds) ? res.data.certified_kinds.filter((k) => typeof k === 'string') : null)
    setMinApps(typeof res.data.certified_min_apps === 'number' ? res.data.certified_min_apps : null)
  }, [projectId])

  useEffect(() => {
    void load()
  }, [load])

  async function choose(next: AutofixMode) {
    if (!projectId || saving || (chosen && next === mode)) return
    const previous = mode
    const wasChosen = chosen
    setMode(next)
    setChosen(true)
    setSaving(true)
    const res = await apiFetch(`/v1/admin/projects/${projectId}/autofix/toggle`, {
      method: 'POST',
      body: JSON.stringify({ mode: next }),
    })
    setSaving(false)
    if (!res.ok) {
      setMode(previous)
      setChosen(wasChosen)
      toast.error('Not saved', res.error?.code === 'FORBIDDEN' ? 'Only a project owner or admin can change this.' : res.error?.message)
      return
    }
    toast.success('Saved', autofixModeHelp(next))
  }

  if (!projectId) return null
  if (!mode) {
    return readError ? (
      <PageLoadError resource="what Mushi Mushi does with a bug" error={readError} onRetry={() => void load()} />
    ) : (
      <PanelSkeleton rows={2} label="Loading the fix settings" />
    )
  }

  // A member and a viewer read who may change it once, over the whole tab (AdminOnlyLine, ReadOnlyLine).
  const asks = canChange || !mayManageActiveOrg(projectRole) ? null : 'Only a project owner or admin can change this.'
  const whoMerges = whoMergesWords(autoDecide)
  return (
    // In view, not behind the (i): whether a fix can merge without them is what a person checks here.
    <SettingsList id="autofix-mode" title="Fixes" description={whoMerges ? <span>{whoMerges}</span> : null}>
      <SettingsRow
        title="What Mushi Mushi does with a bug"
        purpose={chosen ? autofixModeHelp(mode) : 'Not chosen yet.'}
        note={asks}
        action={
          canChange ? (
            <SegmentedControl<AutofixMode>
              ariaLabel="What Mushi Mushi does with a bug"
              // Nothing selected until a position is stored (no option matches '').
              value={chosen ? mode : ('' as AutofixMode)}
              options={AUTOFIX_MODE_OPTIONS.map((o) => ({ id: o.id, label: o.label }))}
              onChange={(next) => void choose(next)}
              disabled={saving}
              wrap
              className="inline-flex"
            />
          ) : chosen ? (
            <SettingValue>{AUTOFIX_MODE_OPTIONS.find((o) => o.id === mode)!.label}</SettingValue>
          ) : null
        }
        below={
          !chosen || (mode === 'confident' && certifiedKinds) ? (
            <>
              {!chosen && (
                <p className="text-xs text-fg-faint" data-testid="autofix-not-chosen">
                  Until you pick, Mushi Mushi works as &ldquo;{AUTOFIX_MODE_OPTIONS.find((o) => o.id === mode)!.label}&rdquo;:{' '}
                  {autofixModeHelp(mode)}
                </p>
              )}
              {mode === 'confident' && certifiedKinds && (
                // The kinds sit in a fold under one line: a 25-word list ran on as a sentence (text walls round 3).
                <div className="text-xs text-fg-faint" data-testid="autofix-certified-kinds">
                  {certifiedKinds.length > 0 ? (
                    <Details className="text-xs" summary="Starts fixes on its own for these kinds of report">
                      <ul className="list-disc space-y-0.5 pl-5">
                        {certifiedKinds.map((k) => (
                          <li key={k}>{k}</li>
                        ))}
                      </ul>
                    </Details>
                  ) : (
                    `No kind of report has shipped often enough yet, so nothing starts on its own. Press Fix on a bug to start one.${
                      minApps == null ? '' : ` This counts fixes from at least ${minApps} apps on one server; with fewer apps, nothing starts on its own.`
                    }`
                  )}
                </div>
              )}
            </>
          ) : undefined
        }
      />
      {/* Diagnose only never writes a fix, so who writes them is asked only once fixes are on. */}
      {mode !== 'diagnose_only' && (
        <FixAgentChoice
          projectId={projectId}
          asRow
          cursorRows={
            <>
              <SettingsRow
                title="Share fixes between accounts"
                purpose="Two or more Cursor accounts take turns paying."
                action={<CursorTurns projectId={projectId} />}
              />
              {/* ADR 0140: Plan / Write / Review models, on the router's apps only. */}
              <FixRoleModels projectId={projectId} />
            </>
          }
        />
      )}
    </SettingsList>
  )
}
