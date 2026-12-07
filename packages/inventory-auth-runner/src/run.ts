// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * mushi-mushi-auth — CLI entrypoint for the scripted auth runner.
 *
 * Note: the Node shebang is injected by tsup at build time (see
 * `tsup.config.ts` `banner.js`). Sources stay shebang-free so the file
 * can be imported as a library and so `tsx src/run.ts` (used by the
 * local `pnpm auth` script) doesn't double-print it.
 *
 * Usage:
 *   $ MUSHI_API_KEY=… MUSHI_PROJECT=… \
 *     TEST_USER_EMAIL=qa@example.com TEST_USER_PASSWORD=… \
 *     npx -p @mushi-mushi/inventory-auth-runner mushi-mushi-auth refresh [--debug] [--inventory <path>]
 *
 * `--inventory` (or MUSHI_INVENTORY_FILE) names the local inventory.yaml;
 * a `js:` login script resolves against its folder. Default: ./inventory.yaml.
 */

import { refresh } from './index.js'

const args = process.argv.slice(2)
const command = args[0] ?? 'refresh'
const debug = args.includes('--debug')
const inventoryFlag = args.indexOf('--inventory')
const inventoryFile =
  (inventoryFlag >= 0 ? args[inventoryFlag + 1] : undefined) ?? process.env.MUSHI_INVENTORY_FILE

const apiKey = process.env.MUSHI_API_KEY
const projectId = process.env.MUSHI_PROJECT
const apiEndpoint =
  process.env.MUSHI_API_ENDPOINT ?? 'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api'

if (!apiKey || !projectId) {
  console.error(
    'mushi-mushi-auth: MUSHI_API_KEY and MUSHI_PROJECT must be set.\n' +
      'Get a project-scoped API key with the `mcp:write` scope from /settings/keys ' +
      '(the auth refresh PATCHes /v1/admin/inventory/:projectId/settings, which is gated on `mcp:write`).',
  )
  process.exit(1)
}

if (command !== 'refresh') {
  console.error(`mushi-mushi-auth: unknown command '${command}' (only 'refresh' is supported)`)
  process.exit(1)
}

try {
  const result = await refresh({ apiEndpoint: apiEndpoint.replace(/\/$/, ''), apiKey, projectId, debug, inventoryFile })
  console.warn(`✓ Auth refreshed: cookie '${result.cookieName}' captured for domain '${result.domain}'.`)
} catch (err) {
  console.error('✗ Auth refresh failed:', err instanceof Error ? err.message : String(err))
  process.exit(2)
}
