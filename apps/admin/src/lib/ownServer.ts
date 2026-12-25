/**
 * FILE: apps/admin/src/lib/ownServer.ts
 * PURPOSE: The address an app needs in its code or settings when this console
 *          runs on someone's own server. Without it every SDK sends its
 *          reports to the hosted Mushi Mushi server.
 */

import { RESOLVED_EXTERNAL_API_URL } from './env'

/** Where an SDK sends when nothing names a server (`DEFAULT_API_ENDPOINT` in packages/core). A fork's own cloud
 *  address (VITE_CLOUD_SUPABASE_URL) is not this one, so an app of that fork is told about it.
 *  @internal Exported for tests. */
export const SDK_DEFAULT_API_URL = 'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api'

/** The address to print, or null when the SDK already sends there. */
export function ownServerAddress(endpoint: string = RESOLVED_EXTERNAL_API_URL): string | null {
  try {
    return new URL(endpoint).origin === new URL(SDK_DEFAULT_API_URL).origin ? null : endpoint
  } catch {
    return null
  }
}
