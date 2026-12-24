#!/usr/bin/env node
/**
 * FILE: scripts/check-activation-contract.mjs
 * PURPOSE: Contract check: the activation route is registered, and the MCP catalog has
 *          activation_status, mushi://activation and the mushi_setup prompt. The console always
 *          shows the checklist, so there is no build flag to check.
 */

import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function read(rel) {
  return readFileSync(resolve(ROOT, rel), 'utf8')
}

let failed = 0

function assert(cond, msg) {
  if (!cond) {
    console.error(`FAIL ${msg}`)
    failed += 1
  }
}

const apiIndex = read('packages/server/supabase/functions/api/index.ts')
assert(apiIndex.includes('registerActivationRoutes'), 'activation routes registered in api/index.ts')

const activationRoute = read('packages/server/supabase/functions/api/routes/activation.ts')
assert(activationRoute.includes("app.get('/v1/admin/activation'"), 'GET /v1/admin/activation exists')

const mcpCatalog = read('packages/mcp/src/catalog.ts')
assert(/\bactivation_status\b/.test(mcpCatalog), 'MCP catalog lists activation_status')
assert(mcpCatalog.includes('mushi://activation'), 'MCP catalog lists mushi://activation')
assert(mcpCatalog.includes('mushi_setup'), 'MCP catalog lists mushi_setup prompt')

if (failed) process.exit(1)
console.log('[ok] activation contract checks passed')
