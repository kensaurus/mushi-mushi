/**
 * FILE: apps/admin/src/components/security/AiProbesStatus.tsx
 * PURPOSE: Security › Endpoint probes (ADR 0107; console IA r13, one job per view). Where the probes
 *          stand, the endpoint they use, Run probes when everything is in place, and what the last
 *          run did. Setting the endpoint up (address, ownership proof, agreement) is in
 *          Settings › Security; a step still to do links there.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn, Callout, Section } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { LINK_ACCENT } from '../../lib/chipTone'
import { useToast } from '../../lib/toast'
import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'
import { PROBE_COUNT, SENT_AS, budgetLine, dailyLimitSpent, probeStatusLine, probeStep, waitingInfo, type AiProbesResponse } from '../../lib/aiProbesView'
import { SECURITY_SETTINGS_HREF } from '../../lib/securityViews'
import { HelpNote } from '../ui/HelpNote'
import { RunResult } from './AiProbesResults'

const SETUP_LINK: Record<string, string> = {
  set_up: 'Set up probes',
  prove: 'Prove you own the endpoint',
  agree: 'Read what is sent and agree',
}

export function AiProbesStatus({ projectId, data, reload, onRunStarted }: { projectId: string | null; data: AiProbesResponse | null; reload: () => void; onRunStarted?: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  // As the server has it (ai-probes.ts): a viewer starts nothing, and only an owner or admin says what the endpoint runs.
  const { canEditProject, projectRole } = useEntitlements()
  if (!projectId || !data || !data.available) return null
  const step = probeStep(data)
  const status = probeStatusLine(data)
  const t = data.target ?? null
  const waiting = waitingInfo(data)
  const spent = dailyLimitSpent(data)
  const setupHref = `${SECURITY_SETTINGS_HREF}#endpoint-probes`

  // Each call names its route as a literal, so check:surface-parity can follow it.
  const act = async (key: string, call: () => ReturnType<typeof apiFetchMutate>, ok: [string, string], fail: string) => {
    setBusy(key)
    const res = await call()
    setBusy(null)
    if (res.ok) {
      if (key === 'run') onRunStarted?.()
      toast.success(ok[0], ok[1])
    } else toast.error(res.error?.message ?? fail)
    reload()
  }

  return (
    <div id="endpoint-probes" className="flex flex-col gap-4" data-testid="ai-probes-section">
      <Section title="Endpoint probes">
        <HelpNote>
          Mushi Mushi sends your model endpoint {PROBE_COUNT} fixed messages that try to take it over, and checks each reply with code. No AI decides a result.
        </HelpNote>
        <div className="mt-2">
          <Callout tone={status.tone} label="Probes">
            <span data-testid="ai-probes-status">{status.text}</span>
          </Callout>
        </div>
        {t && (
          <p className="mt-3 text-sm text-fg-secondary" data-testid="ai-probes-target">
            Endpoint: <code className="wrap-anywhere text-fg">{t.endpointUrl}</code>
            {SENT_AS[t.authMode] ? ` (${SENT_AS[t.authMode].trim()})` : ''}.
          </p>
        )}
        {!canEditProject ? null : (step === 'ready' || step === 'running') && t ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Btn kind="run" size="sm" onClick={() => act('run', () => apiFetchMutate(`/v1/admin/projects/${projectId}/ai-probes/run`, { method: 'POST', body: '{}' }), ['Probing now', 'The result appears here in a minute.'], 'The probes could not start.')} disabled={busy === 'run' || step === 'running' || spent || Boolean(data.budget?.nextAt)} aria-busy={busy === 'run' || undefined}>
              {waiting ? `Run the ${waiting.count} waiting` : 'Run probes'}
            </Btn>
            {budgetLine(data.budget) && <span className="text-xs text-fg-secondary" data-testid="ai-probes-budget">{budgetLine(data.budget)}</span>}
            <Link to={setupHref} className={`text-xs ${LINK_ACCENT}`}>Change the endpoint</Link>
          </div>
        ) : (
          <p className="mt-3 text-sm">
            <Link to={setupHref} className={`font-medium ${LINK_ACCENT}`} data-testid="ai-probes-setup-link">
              {SETUP_LINK[step] ?? 'Open the probe setup'}
            </Link>
            <span className="text-fg-secondary"> in Settings › Security.</span>
          </p>
        )}
      </Section>
      {data.lastRun?.summary && (
        <RunResult
          summary={data.lastRun.summary}
          finishedAt={data.lastRun.finishedAt}
          onGetMarker={canEditProject && t && !t.marker ? () => act('marker', () => apiFetchMutate(`/v1/admin/projects/${projectId}/ai-probes/target`, { method: 'PUT', body: JSON.stringify({ endpointUrl: t.endpointUrl, marker: 'new' }) }), ['Marker ready', 'Put it in your system prompt, then run the probes again.'], 'Could not make a marker.') : undefined}
          markerBusy={busy === 'marker'}
          onNoTools={mayManageActiveOrg(projectRole) && t && !t.noToolsAt ? () => act('no-tools', () => apiFetchMutate(`/v1/admin/projects/${projectId}/ai-probes/no-tools`, { method: 'POST', body: JSON.stringify({ on: true }) }), ['Saved', 'The next run counts a reply with no tool call as held.'], 'Could not save it.') : undefined}
          noToolsBusy={busy === 'no-tools'}
        />
      )}
    </div>
  )
}
