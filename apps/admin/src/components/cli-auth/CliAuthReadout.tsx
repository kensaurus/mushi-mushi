/**
 * FILE: CliAuthReadout.tsx
 * PURPOSE: Device-auth flow endpoints and verification URLs for CLI login approval.
 */

import { DetailRows, type DetailRowItem } from '../ui/fields'
import { EndpointCodeRow, ReadoutSection, ReadoutPanel } from '../readout'
import { RESOLVED_EXTERNAL_API_URL } from '../../lib/env'
import { IconGlobe, IconTerminal } from '../icons'
import { HelpNote } from '../ui/HelpNote'

function deviceAuthBase(): string {
  const base = RESOLVED_EXTERNAL_API_URL.replace(/\/$/, '')
  return `${base}/v1/cli/auth/device`
}

interface Props {
  userCode: string | null
  fetchedAt?: string | null
}

export function CliAuthReadout({ userCode, fetchedAt }: Props) {
  const approveUrl = typeof window !== 'undefined' ? window.location.href : '/cli-auth'
  const rows: DetailRowItem[] = [
    {
      label: 'User code',
      value: userCode ?? '—',
      mono: true,
      copyable: Boolean(userCode),
      tone: userCode ? 'info' : 'muted',
    },
    {
      label: 'Device poll',
      value: `${deviceAuthBase()}/token`,
      mono: true,
      wrap: true,
    },
    {
      label: 'Approve POST',
      value: `${deviceAuthBase()}/approve`,
      mono: true,
      wrap: true,
    },
  ]

  return (
    <ReadoutPanel title="CLI device auth" freshness={{ at: fetchedAt ?? null }}>
      {/* Text walls round 3 regression: the warning stays on screen; the protocol note opens behind the (i). */}
      <div className="mb-4 flex items-center gap-1.5 text-xs text-warn">
        <span>Do not paste the user code into your terminal.</span>
        <HelpNote label="How the device flow works">RFC 8628 device flow — the CLI polls the token endpoint while you approve here.</HelpNote>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <ReadoutSection title="Endpoints" icon={<IconGlobe size={14} aria-hidden />}>
          <EndpointCodeRow label="Approval page" url={approveUrl} />
          <EndpointCodeRow label="Ingest API (CLI context)" url={RESOLVED_EXTERNAL_API_URL} />
        </ReadoutSection>
        <ReadoutSection title="Flow refs" icon={<IconTerminal size={14} aria-hidden />}>
          <DetailRows items={rows} dense />
        </ReadoutSection>
      </div>
    </ReadoutPanel>
  )
}
