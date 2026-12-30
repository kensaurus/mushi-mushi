/**
 * FILE: apps/admin/src/lib/serverName.ts
 * PURPOSE: The name an operator gave their own server (MUSHI_SERVER_NAME), so a
 *          team can tell whose console this is. The console image writes it to
 *          /runtime-config.js at start (deploy/admin-runtime-config.sh), and
 *          into the installed app's manifest. Empty on Mushi Mushi Cloud and on
 *          a server without a name: nothing changes there.
 */

/** @internal Exported for tests only. */
export function readServerName(config: unknown): string {
  const name = config && typeof config === 'object' ? (config as { serverName?: unknown }).serverName : null
  return typeof name === 'string' ? [...name.trim()].slice(0, 40).join('') : ''
}

export const SERVER_NAME = readServerName(
  typeof window === 'undefined' ? null : (window as { __MUSHI_RUNTIME_CONFIG__?: unknown }).__MUSHI_RUNTIME_CONFIG__,
)

/** What a browser tab calls the product. */
export const APP_NAME = SERVER_NAME ? `Mushi Mushi · ${SERVER_NAME}` : 'Mushi Mushi'
