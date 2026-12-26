/**
 * FILE: UsersReadout.tsx
 * PURPOSE: Folded at the foot of /users: the two addresses the page reads. Its numbers stand in the line at the top.
 */

import { EndpointCodeRow, ReadoutPanel } from '../readout'
import { RESOLVED_EXTERNAL_API_URL } from '../../lib/env'

export function UsersReadout({ fetchedAt, isValidating }: { fetchedAt: string | null; isValidating?: boolean }) {
  return (
    <ReadoutPanel title="Users readout" freshness={{ at: fetchedAt, isValidating }}>
      <EndpointCodeRow label="The numbers" url={`${RESOLVED_EXTERNAL_API_URL}/v1/super-admin/metrics`} />
      <div className="mt-2">
        <EndpointCodeRow label="The list" url={`${RESOLVED_EXTERNAL_API_URL}/v1/super-admin/users`} />
      </div>
    </ReadoutPanel>
  )
}
