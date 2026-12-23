#!/usr/bin/env node
/**
 * check-openapi-coverage.mjs: every external REST route is in the OpenAPI
 * contract or has a stated reason, and every contract operation still exists.
 *
 *   pnpm check:openapi-coverage
 *   node scripts/check-openapi-coverage.mjs --suggest   # print entries for unlisted routes
 *
 * "External" = a route an API key or nobody can call (scripts/lib/rest-api-surface.mjs
 * EXTERNAL_AUTH), outside /v1/internal. The contract is the curated spec that
 * GET /openapi.json serves (api/routes/openapi.ts).
 *
 * Fails when:
 *   1. an external route is neither in the contract nor in scripts/openapi-contract.json;
 *   2. a contract operation has no route (a phantom);
 *   3. a listed route is gone, or is now in the contract (a stale entry);
 *   4. an entry names an unknown reason;
 *   5. `contract-debt` entries exceed `maxContractDebt` (a ratchet: lower the
 *      number when you promote routes, never raise it).
 * Same pattern as scripts/check-surface-parity.mjs (parity-debt).
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { collectRoutes } from './gen-route-manifest.mjs'
import { ROOT, contractOperations, externalRoutes, loadContractSpec, openApiPath, routeKey } from './lib/rest-api-surface.mjs'

export const CONTRACT_FILE = path.join(ROOT, 'scripts/openapi-contract.json')

/** The reason a route would get if nobody had chosen one (used by --suggest). */
export function suggestedReason(route) {
  const p = route.path
  if (/^(?:\/v1\/(?:webhooks?|stripe|slack|github|telegram|cursor|linear)\b|.*\/webhooks?(?:\/|$))/.test(p) && route.auth === 'public') return 'webhook-receiver'
  if (route.auth === 'public' || route.auth === 'unknown') return 'no-api-key'
  if (/^\/v1\/(worker|runner)(\/|$)/.test(p)) return 'worker'
  return 'contract-debt'
}

/** Problems with the contract vs the routes; empty when the gate passes. */
export function coverageProblems({ spec, routes, contract }) {
  const problems = []
  const external = externalRoutes(spec, routes)
  const entries = contract.routes ?? {}
  const reasons = new Set(Object.keys(contract.reasons ?? {}))
  const externalKeys = new Set(external.map(routeKey))
  const allKeys = new Set(routes.map((r) => `${r.method} ${openApiPath(r.path)}`))

  for (const r of external) {
    const key = routeKey(r)
    if (!r.operationId && !entries[key]) {
      problems.push(`${key} (${r.auth}, ${r.file}) is not in the contract and has no reason in scripts/openapi-contract.json`)
    }
  }
  for (const key of contractOperations(spec).keys()) {
    if (!allKeys.has(key)) problems.push(`${key} is in the contract (openapi.ts) but no route serves it`)
  }
  for (const [key, entry] of Object.entries(entries)) {
    if (!reasons.has(entry.reason)) problems.push(`${key}: unknown reason "${entry.reason}"`)
    if (entry.why !== undefined && (typeof entry.why !== 'string' || entry.why.trim().length < 20)) problems.push(`${key}: "why" must be a sentence`)
    if (!externalKeys.has(key)) problems.push(`${key}: listed, but no external route has that method and path any more (remove the entry)`)
    else if (external.find((r) => routeKey(r) === key)?.operationId) {
      problems.push(`${key}: listed, but it is in the contract now (remove the entry)`)
    }
  }
  const debt = Object.values(entries).filter((e) => e.reason === 'contract-debt').length
  if (typeof contract.maxContractDebt !== 'number') problems.push('maxContractDebt is missing')
  else if (debt > contract.maxContractDebt) {
    problems.push(`contract-debt grew to ${debt} (max ${contract.maxContractDebt}): add the route to openapi.ts, or give it another reason`)
  }
  problems.push(...breakingChanges(spec, contract))
  return problems
}

/**
 * The contract at its recorded major version (contractOperations, "METHOD path operationId").
 * Removing or renaming a recorded operation is a breaking change: it fails unless
 * info.version's major number is higher than contractMajor. A new operation must be
 * recorded on purpose, so additions are reviewed too.
 */
export function breakingChanges(spec, contract) {
  const problems = []
  const recorded = contract.contractOperations ?? []
  const current = new Map([...contractOperations(spec).entries()].map(([k, op]) => [k, op.operationId]))
  const major = Number(String(spec.info?.version ?? '0').split('.')[0])
  const bumped = major > (contract.contractMajor ?? major)
  const recordedKeys = new Set()
  for (const line of recorded) {
    const [method, p, operationId] = line.split(' ')
    const key = `${method} ${p}`
    recordedKeys.add(key)
    if (!current.has(key)) {
      if (!bumped) problems.push(`${key} (${operationId}) left the contract: a breaking change needs a new major info.version`)
    } else if (current.get(key) !== operationId && !bumped) {
      problems.push(`${key}: operationId changed from ${operationId} to ${current.get(key)}, a breaking change for generated clients`)
    }
  }
  for (const [key, id] of current) {
    if (!recordedKeys.has(key)) problems.push(`${key} (${id}) is new in the contract: add "${key} ${id}" to contractOperations`)
  }
  return problems
}

async function main() {
  const spec = await loadContractSpec()
  const routes = collectRoutes()
  const contract = JSON.parse(readFileSync(CONTRACT_FILE, 'utf8'))

  if (process.argv.includes('--suggest')) {
    const entries = contract.routes ?? {}
    for (const r of externalRoutes(spec, routes)) {
      if (!r.operationId && !entries[routeKey(r)]) {
        console.log(`    ${JSON.stringify(routeKey(r))}: {"reason": "${suggestedReason(r)}"},`)
      }
    }
    return
  }

  const problems = coverageProblems({ spec, routes, contract })
  const external = externalRoutes(spec, routes)
  const inContract = external.filter((r) => r.operationId).length
  const debt = Object.values(contract.routes ?? {}).filter((e) => e.reason === 'contract-debt').length
  if (problems.length) {
    console.error(`OpenAPI coverage: ${problems.length} problem(s)`)
    for (const p of problems) console.error(`  - ${p}`)
    console.error('`node scripts/check-openapi-coverage.mjs --suggest` prints entries for unlisted routes.')
    process.exit(1)
  }
  console.log(
    `OpenAPI coverage OK: ${external.length} external routes; ${inContract} in the contract, ` +
      `${external.length - inContract} with a reason (contract-debt ${debt} of max ${contract.maxContractDebt}).`,
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
