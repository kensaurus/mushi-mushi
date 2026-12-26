/**
 * FILE: NotificationsReadout.tsx
 * PURPOSE: Where the updates come from, for whoever builds on the API: the two addresses and the app's id.
 *          The counts and the last time stand in the page's own words above.
 */

import { DetailRows } from '../ui/fields'
import { EndpointCodeRow } from '../readout'
import { RESOLVED_EXTERNAL_API_URL } from '../../lib/env'

export function NotificationsReadout({ projectId }: { projectId: string }) {
  return (
    <div className="space-y-2">
      <EndpointCodeRow label="Updates of this app" url={`${RESOLVED_EXTERNAL_API_URL}/v1/admin/notifications`} />
      <EndpointCodeRow label="Address of the API" url={RESOLVED_EXTERNAL_API_URL} />
      <DetailRows dense items={[{ label: 'App id', value: projectId, mono: true, copyable: true, wrap: true }]} />
    </div>
  )
}
