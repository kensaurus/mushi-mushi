#!/usr/bin/env node
/**
 * FILE: scripts/audit-deno-lock.mjs
 * PURPOSE: `pnpm audit` for packages/server/deno.lock, the package versions the server functions
 *          deploy with (scripts/deploy-edge-function.mjs). `pnpm audit`, Dependabot's security updates
 *          and the vulnerability watch do not read that file. Fails on a high or critical advisory, and
 *          when npm gives no answer: a check that read nothing is no check.
 *
 * To raise the versions: in a copy of packages/server without package.json, delete deno.lock and run
 *   deno cache --no-check --lock=deno.lock --node-modules-dir=none --minimum-dependency-age=P3D supabase/functions/*\/index.ts
 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** Advisories looked at and accepted. Each one opens again on its date. */
const ACCEPTED = {
  'GHSA-mrhx-c7xc-m3w5': { until: '2027-03-31', why: 'zod 3 has no fixed release. Request lists are length-checked first (_shared/bounded-array.ts); see pnpm-workspace.yaml.' },
  'GHSA-j4fx-xxwh-2485': { until: '2027-03-31', why: 'jsondiffpatch 0.6.0 comes with ai@4, which loads it only in ai/rsc. No function imports ai/rsc. Leaves with ai@5.' },
}

/** { name: [versions] } of the npm packages in a deno.lock (its keys end in the peers: `ai@4.3.19_zod@3.25.76`). */
export function lockedPackages(lock) {
  const out = {}
  for (const key of Object.keys(lock.npm ?? {})) {
    const [, name, version] = /^(@?[^@]+)@([^_]+)/.exec(key)
    out[name] = [...new Set([...(out[name] ?? []), version])]
  }
  return out
}

/** The high and critical advisories nobody accepted, or whose date has passed. */
export function openAdvisories(answer, today = new Date().toISOString().slice(0, 10), accepted = ACCEPTED) {
  return Object.entries(answer).flatMap(([name, list]) =>
    list
      .map((a) => ({ name, id: a.url.split('/').pop(), severity: a.severity, title: a.title, fixed: a.vulnerable_versions }))
      .filter((a) => ['high', 'critical'].includes(a.severity) && !(accepted[a.id]?.until > today)),
  )
}

async function main() {
  const packages = lockedPackages(JSON.parse(readFileSync(new URL('../packages/server/deno.lock', import.meta.url), 'utf8')))
  const count = Object.keys(packages).length
  if (count === 0) throw new Error('packages/server/deno.lock names no npm package.')
  const res = await fetch('https://registry.npmjs.org/-/npm/v1/security/advisories/bulk', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(packages),
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) throw new Error(`npm answered ${res.status} to the advisory request.`)
  const open = openAdvisories(await res.json())
  for (const a of open) console.error(`${a.severity}: ${a.name} ${packages[a.name]} ${a.id} (affected: ${a.fixed}) ${a.title}`)
  if (open.length > 0) process.exitCode = 1
  else console.log(`deno.lock: ${count} packages, no open high or critical advisory.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
