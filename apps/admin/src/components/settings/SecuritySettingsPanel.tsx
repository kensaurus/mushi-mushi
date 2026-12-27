/**
 * FILE: apps/admin/src/components/settings/SecuritySettingsPanel.tsx
 * PURPOSE: Settings › Security (console IA r13, one job per view): the setup the Security page used
 *          to hold between its findings and its history. Live tests (on or off, the publishable
 *          key, the test logins) and the endpoint probes (address, ownership, agreement). The
 *          Security page shows where they stand and links here.
 *          Since R4-2 (2026-12-10) it leads with the account's passkeys (YourPasskeys): they show
 *          with or without an app, and the "Verify it's you" dialog links here.
 */

import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { useActiveProjectId } from '../ProjectSwitcher'
import { PageLoadError } from '../PageLoadError'
import { Btn } from '../ui'
import { NumbersUnread } from '../ui/numbers-unread'
import { PanelSkeleton } from '../skeletons/PanelSkeleton'
import { SettingsList, SettingsRow } from './SettingsRow'
import { AiProbesSection } from '../security/AiProbesSection'
import { YourPasskeys } from '../security/YourPasskeys'
import { LiveTestSettings } from '../security/LiveTestSettings'
import { useEntitlements } from '../../lib/useEntitlements'
import { useFollowRun } from '../../lib/useFollowRun'
import { usePageData } from '../../lib/usePageData'
import { RunLine } from '../signal/RunLine'
import { LINK_ACCENT } from '../../lib/chipTone'
import type { SecurityCheckResponse } from '../../lib/securityCheckView'
import type { AiProbesResponse } from '../../lib/aiProbesView'

export function SecuritySettingsPanel() {
  return (
    <div className="flex flex-col gap-4">
      <YourPasskeys />
      <AppSecuritySetup />
    </div>
  )
}

/** The server gives a probe run up in this time too. */
const PROBES_LIMIT_MS = 15 * 60_000

function AppSecuritySetup() {
  const { canEditProject } = useEntitlements()
  const projectId = useActiveProjectId()
  const sec = usePageData<SecurityCheckResponse>(projectId ? `/v1/admin/projects/${projectId}/security-check` : null)
  const probes = usePageData<AiProbesResponse>(projectId ? `/v1/admin/projects/${projectId}/ai-probes` : null)
  // A probe run started here, or found running, is followed until a newer finished run is there.
  const lastProbes = probes.data ? (probes.data.lastRun?.finishedAt ? probes.data.lastRun.id : null) : undefined
  const { state: probing, start: followProbes } = useFollowRun({ mark: lastProbes, read: probes.reload, limitMs: PROBES_LIMIT_MS })
  const probesRun = probes.data?.running === true
  useEffect(() => {
    if (probesRun && probing === 'idle') followProbes(lastProbes)
  }, [probesRun, probing, followProbes, lastProbes])
  if (!projectId) return null
  if (sec.loading && !sec.data) return <PanelSkeleton rows={4} label="Loading the security setup" />
  if (sec.error && !sec.data) return <PageLoadError resource="security setup" error={sec.error} onRetry={sec.reload} />
  const data = sec.data
  return (
    <div className="flex flex-col gap-4" data-testid="settings-security">
      <p className="text-xs text-fg-faint">
        Setup for the Security check. Its results are on{' '}
        <Link to="/security" className={LINK_ACCENT}>Is it safe to ship?</Link>.
      </p>
      {data?.available && data.supabaseConnected && data.settings ? (
        <LiveTestSettings projectId={projectId} settings={data.settings} summary={data.lastRun?.summary ?? null} onSaved={sec.reload} />
      ) : (
        <SettingsList title="Live tests">
          <div data-testid="settings-security-connect">
            <SettingsRow
              title="Your Supabase project"
              purpose="Live tests need it."
              action={
                canEditProject ? (
                  <Btn kind="open" size="sm" variant="ghost" to="/connect">
                    Connect Supabase
                  </Btn>
                ) : null
              }
            />
          </div>
        </SettingsList>
      )}
      {probes.error && !probes.data ? <NumbersUnread what="the test of your AI endpoint" failed onRetry={probes.reload} /> : null}
      <AiProbesSection projectId={projectId} data={probes.data ?? null} reload={probes.reload} onRunStarted={() => followProbes(lastProbes)} />
      <RunLine
        testId="settings-probes-run"
        state={probing}
        running="The probes run now. Their result shows here by itself."
        ended={{ status: 'idle', text: <>The probes have ended. <Link to="/security?view=probes" className={LINK_ACCENT}>See what they found</Link>.</> }}
        late="No result after 15 minutes. Run the probes again."
      />
    </div>
  )
}
