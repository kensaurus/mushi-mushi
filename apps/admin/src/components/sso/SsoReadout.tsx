/**
 * FILE: SsoReadout.tsx
 * PURPOSE: The two addresses behind the page, for whoever sets single sign-on up over the API. How it
 *          stands is in the page's own words above; the reply URL is beside the provider it goes into.
 */

import { EndpointCodeRow } from '../readout'
import { RESOLVED_EXTERNAL_API_URL } from '../../lib/env'

export function SsoReadout() {
  return (
    <div className="space-y-2">
      <EndpointCodeRow label="Providers" url={`${RESOLVED_EXTERNAL_API_URL}/v1/admin/sso`} />
      <EndpointCodeRow label="Sign-in domains" url={`${RESOLVED_EXTERNAL_API_URL}/v1/admin/sso/domains`} />
    </div>
  )
}
