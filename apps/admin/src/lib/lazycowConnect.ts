/**
 * FILE: apps/admin/src/lib/lazycowConnect.ts
 * PURPOSE: "Connect Lazycow" (Releases → App videos): make a key that reaches this app's videos and
 *          nothing else of the console API, and pack it into the one code a person pastes into
 *          Lazycow. Lazycow reads this format as written: docs/integrations/lazycow-release-kit.md.
 */

import { actionErrorText } from './actionErrorText'
import { appUrl } from './appPath'
import { RESOLVED_EXTERNAL_API_URL } from './env'
import { apiFetchMutate } from './supabase'

/** The key's name in the app's key list, where it is revoked. */
export const LAZYCOW_KEY_LABEL = 'Lazycow videos'
const LAZYCOW_KEY_SCOPES = ['videos:write'] as const

interface LazycowConnection {
  /** The API's public base: …/functions/v1/api. Lazycow calls `${api}/v1/admin/projects/${project}/videos`. */
  api: string
  project: string
  name: string
  key: string
  /** This app's App videos view, for a link back. */
  view: string
}

/**
 * `mushi1.` and the connection as base64url JSON, without padding.
 * @internal Exported for the tests.
 */
export function lazycowConnectCode({ api, project, name, key, view }: LazycowConnection): string {
  const bytes = new TextEncoder().encode(JSON.stringify({ api, project, name, key, view }))
  const base64 = btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))
  return `mushi1.${base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
}

/** Make the key and return its code. Rejects with the reason in plain words. */
export async function connectLazycow(projectId: string, projectName: string): Promise<string> {
  const res = await apiFetchMutate<{ key: string }>(`/v1/admin/projects/${projectId}/keys`, {
    method: 'POST',
    body: JSON.stringify({ scopes: LAZYCOW_KEY_SCOPES, label: LAZYCOW_KEY_LABEL }),
  })
  if (!res.ok || !res.data?.key) throw new Error(actionErrorText(res.error, 'The key could not be made. Try again in a moment.'))
  return lazycowConnectCode({
    api: RESOLVED_EXTERNAL_API_URL,
    project: projectId,
    name: projectName,
    key: res.data.key,
    view: appUrl(`/releases?view=videos&project=${projectId}`),
  })
}
