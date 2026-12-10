/**
 * FILE: apps/admin/src/components/settings/SecuritySettingsPanel.tsx
 * PURPOSE: Settings › Security (console IA r13, one job per view): the setup the Security page used
 *          to hold between its findings and its history. Live tests (on or off, the publishable
 *          key, the test logins) and the endpoint probes (address, ownership, agreement). The
 *          Security page shows where they stand and links here.
 *          Since R4-2 (2026-12-10) it leads with the account's passkeys (YourPasskeys): they show
 *          with or without an app, and the "Verify it's you" dialog links here.
 */

import { Link } from 'react-router-dom'
import { useActiveProjectId } from '../ProjectSwitcher'
import { PageLoadError } from '../PageLoadError'
import { Loading } from '../ui'
import { AiProbesSection } from '../security/AiProbesSection'
import { YourPasskeys } from '../security/YourPasskeys'
import { LiveTestSettings } from '../security/LiveTestSettings'
import { usePageData } from '../../lib/usePageData'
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

function AppSecuritySetup() {
  const projectId = useActiveProjectId()
  const sec = usePageData<SecurityCheckResponse>(projectId ? `/v1/admin/projects/${projectId}/security-check` : null)
  const probes = usePageData<AiProbesResponse>(projectId ? `/v1/admin/projects/${projectId}/ai-probes` : null)
  if (!projectId) return null
  if (sec.loading && !sec.data) return <Loading text="Loading the security setup" />
  if (sec.error && !sec.data) return <PageLoadError resource="security setup" error={sec.error} onRetry={sec.reload} />
  const data = sec.data
  return (
    <div className="flex flex-col gap-4" data-testid="settings-security">
      <p className="text-sm text-fg-secondary">
        What the Security check needs from you. Its findings and results are on{' '}
        <Link to="/security" className={LINK_ACCENT}>Security</Link>.
      </p>
      {data?.available && data.supabaseConnected && data.settings ? (
        <LiveTestSettings projectId={projectId} settings={data.settings} summary={data.lastRun?.summary ?? null} onSaved={sec.reload} />
      ) : (
        <p className="text-sm text-fg-secondary" data-testid="settings-security-connect">
          Live tests need your Supabase project. <Link to="/connect" className={LINK_ACCENT}>Connect Supabase</Link>
        </p>
      )}
      <AiProbesSection projectId={projectId} data={probes.data ?? null} reload={probes.reload} />
    </div>
  )
}
