/**
 * FILE: CostReadout.tsx
 * PURPOSE: The addresses the AI spend page reads its numbers from. The numbers themselves are on the page.
 */

import { EndpointCodeRow, ReadoutPanel } from '../readout'
import { RESOLVED_EXTERNAL_API_URL } from '../../lib/env'

export function CostReadout({ projectId }: { projectId: string }) {
  return (
    <ReadoutPanel title="Cost readout">
      <EndpointCodeRow label="Cost stats API" url={`${RESOLVED_EXTERNAL_API_URL}/v1/admin/costs/stats?project_id=${encodeURIComponent(projectId)}`} />
      <div className="mt-2">
        <EndpointCodeRow label="Admin API base" url={RESOLVED_EXTERNAL_API_URL} />
      </div>
    </ReadoutPanel>
  )
}
