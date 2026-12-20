#!/usr/bin/env node
/**
 * A saved key goes only to the server it was saved for, and never over plain http to another
 * machine (owner's SDK/CLI/MCP audit, M1/C3, 2026-12-17).
 *
 *   node scripts/check-key-origin.mjs
 *
 * 1. The origin gates exist where the CLI, the stdio MCP server and the VS Code extension read a
 *    saved key, and the destination checks where the CLI and MCP send one (named functions below).
 * 2. Every place in the CLI, MCP, MCP CI action and VS Code extension that puts a key in a request
 *    header is listed in SITES, with how many header entries it holds and where its key comes from. A new site, or
 *    one more in a listed file, fails until it is listed: say where its key comes from.
 *
 * Keys that are not Mushi Mushi keys (GitHub, Cursor, App Store, Play) are listed as such.
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { functionBody } from './check-sdk-payload-scrub.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCANNED = ['packages/cli/src', 'packages/mcp/src', 'packages/mcp-ci/src', 'packages/vscode-extension/src']

/** A key put in a header: `X-Mushi-Api-Key:` or `Authorization: Bearer ${...}`, in code or in a shell line. */
const SITE_RE = /['"]?X-Mushi-Api-Key['"]?\s*:|[Aa]uthorization['"]?\s*:\s*`Bearer \$\{|Authorization: Bearer \$\{/g

const MUSHI = 'a Mushi Mushi key'
/**
 * Every file that puts a key in a header: how many header entries, where the key comes from, and
 * `mustCall`, the destination or origin check the file must keep calling (an empty list: the key is
 * not a Mushi Mushi key, or a gate below covers it). `knownGap`: listed, not yet checked.
 */
export const SITES = {
  'packages/cli/src/cli-shared.ts': { count: 2, mustCall: ['insecureEndpointReason'], from: `${MUSHI} from loadConfig/requireConfig (overlay drops a saved key for another server)` },
  'packages/cli/src/commands/fix.ts': { count: 2, mustCall: ['requireConfig'], from: `${MUSHI} from requireConfig` },
  'packages/cli/src/commands/selfhost.ts': { count: 1, mustCall: ['assertEndpoint'], from: `${MUSHI} from loadConfig, sent to the self-hosted server the config names` },
  'packages/cli/src/commands/setup.ts': { count: 5, mustCall: ['requireConfig'], from: `${MUSHI} from loadConfig/requireConfig, or one setup just minted for that server` },
  'packages/cli/src/init.ts': { count: 2, mustCall: ['insecureEndpointReason'], from: `${MUSHI}: the SDK key the wizard minted for the endpoint it then sends to` },
  'packages/cli/src/key-scopes.ts': { count: 1, mustCall: ['insecureEndpointReason'], from: `${MUSHI} passed in by callers that took it from loadConfig` },
  'packages/cli/src/sanitize-config.ts': { count: 2, mustCall: ['sanitizeEndpoint'], from: `${MUSHI} passed in after sanitizeEndpoint checked its server` },
  'packages/cli/src/sourcemaps.ts': { count: 4, mustCall: ['insecureEndpointReason'], from: `${MUSHI} from the config or the --api-key flag given with its endpoint` },
  'packages/cli/src/runner/hooks.ts': { count: 1, mustCall: ['insecureEndpointReason'], from: `${MUSHI}: the hook key file \`mushi runner add\` wrote for its server` },
  'packages/cli/src/device-auth.ts': { count: 1, mustCall: ['insecureEndpointReason'], from: 'the CLI sign-in token, sent back to the server that issued it' },
  'packages/cli/src/commands/work.ts': { count: 1, mustCall: [], from: 'a Cursor API key, to api.cursor.com (not a Mushi Mushi key)' },
  'packages/cli/src/worker/cursor-accounts.ts': { count: 2, mustCall: [], from: 'Cursor API keys and tokens, to Cursor (not a Mushi Mushi key)' },
  'packages/cli/src/worker/infer.ts': { count: 1, mustCall: [], from: "the local model server's key from worker.json (not a Mushi Mushi key)" },
  'packages/cli/src/runner/bill.ts': { count: 1, mustCall: [], from: 'a GitHub token, to api.github.com (not a Mushi Mushi key)' },
  'packages/cli/src/store/pull.ts': { count: 2, mustCall: [], from: 'App Store Connect and Google Play tokens (not a Mushi Mushi key)' },
  'packages/mcp/src/server.ts': { count: 3, mustCall: [], from: `${MUSHI} that index.ts resolved with resolveStdioCredentials (gate below)` },
  'packages/mcp/src/inventory-poll.ts': { count: 1, mustCall: [], from: `${MUSHI} passed in from the server's resolved credentials (gate below)` },
  'packages/mcp/src/key-scopes.ts': { count: 1, mustCall: [], from: `${MUSHI} passed in from the server's resolved credentials (gate below)` },
  'packages/mcp/src/clients.ts': { count: 6, mustCall: [], from: `${MUSHI} written into an MCP client's config for the hosted server; this file sends nothing` },
  'packages/vscode-extension/src/extension.ts': { count: 2, mustCall: ['savedKeyFor'], from: `${MUSHI} from savedKeyFor (stored with its server; another server gets none)` },
  'packages/mcp-ci/src/cli.ts': { count: 1, mustCall: ['insecureEndpointReason'], from: `${MUSHI} the CI job sets with its endpoint (action inputs), refused over plain http to another machine before any request` },
}

/** The gates: each named function must keep these calls. */
export const GATES = [
  { file: 'packages/cli/src/config.ts', fn: 'overlay', must: ['sameOrigin(', 'delete merged.apiKey'], why: 'the CLI drops a saved key for another server' },
  { file: 'packages/cli/src/cli-shared.ts', fn: 'apiCall', must: ['insecureEndpointReason('], why: 'the CLI never sends a key over plain http to another machine' },
  { file: 'packages/cli/src/cli-shared.ts', fn: 'requireConfig', must: ['insecureEndpointReason('], why: 'a command that takes its key from requireConfig never sends it over plain http to another machine' },
  { file: 'packages/mcp/src/stdio-config.ts', fn: 'resolveStdioCredentials', must: ['sameOrigin(', 'endpointKeySafety('], why: 'the stdio MCP server drops a saved key for another server, and refuses plain http to another machine' },
  { file: 'packages/mcp/src/index.ts', fn: null, must: ['resolveStdioCredentials('], why: 'the stdio MCP server takes its key through resolveStdioCredentials' },
  { file: 'packages/mcp-ci/src/cli.ts', fn: 'main', must: ['insecureEndpointReason(endpoint)', 'core.setFailed(safety.reason)'], why: 'the CI Action never sends its key over plain http to another machine' },
  { file: 'packages/vscode-extension/src/extension.ts', fn: 'savedKeyFor', must: ['keyDestination(', '.server === server'], why: 'the extension sends a stored key only to the server it was stored with' },
  { file: 'packages/vscode-extension/src/extension.ts', fn: 'peekApiKey', must: ['savedKeyFor('], why: 'the extension reads its stored key only through savedKeyFor' },
]

function walk(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((n) => {
    if (['node_modules', 'dist', '__tests__'].includes(n)) return []
    const p = path.join(dir, n)
    if (statSync(p).isDirectory()) return walk(p)
    return /\.(ts|tsx|mts)$/.test(n) && !/\.test\./.test(n) && !n.endsWith('.d.ts') ? [p] : []
  })
}

/** Every problem, as lines. `read(rel)` and `files` let a test swap in other sources. */
export function keyOriginProblems(read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8'), files = null) {
  const problems = []
  const list = files ?? SCANNED.flatMap((d) => walk(path.join(ROOT, d))).map((f) => path.relative(ROOT, f).replace(/\\/g, '/'))
  const found = new Map()
  for (const rel of list) {
    const n = (read(rel).match(SITE_RE) ?? []).length
    if (n) found.set(rel, n)
  }
  for (const [rel, n] of found) {
    const listed = SITES[rel]
    if (!listed) problems.push(`${rel}: puts a key in ${n} request header(s) and is not in SITES. Say where its key comes from (a loader that checks the server it was saved for).`)
    else if (n > listed.count) problems.push(`${rel}: ${n} places put a key in a header, ${listed.count} listed. Say where the new one's key comes from.`)
  }
  for (const [rel, listed] of Object.entries(SITES)) {
    if (files && !files.includes(rel)) continue
    const src = read(rel)
    for (const call of listed.mustCall) if (!new RegExp(`\\b${call}\\s*\\(`).test(src)) problems.push(`${rel}: no longer calls ${call}() before sending its key`)
  }
  if (!files) for (const rel of Object.keys(SITES)) if (!found.has(rel)) problems.push(`${rel}: listed in SITES but sends no key now; remove the entry`)
  for (const g of GATES) {
    const src = read(g.file)
    const body = g.fn ? functionBody(src, g.fn) : src
    if (body == null) {
      problems.push(`${g.file}: ${g.fn} not found (${g.why})`)
      continue
    }
    for (const m of g.must) if (!body.includes(m)) problems.push(`${g.file}${g.fn ? ` ${g.fn}` : ''}: no longer has ${m} (${g.why})`)
  }
  return problems
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problems = keyOriginProblems()
  if (problems.length) {
    console.error(`Key origin: ${problems.length} problem(s).\n${problems.map((p) => `  - ${p}`).join('\n')}`)
    process.exit(1)
  }
  const gaps = Object.entries(SITES).filter(([, v]) => v.knownGap).map(([k]) => k)
  console.log(`Key origin check passed: ${GATES.length} gates in place, ${Object.keys(SITES).length} files that send a key, each listed; known gaps: ${gaps.length ? gaps.join(', ') : 'none'}.`)
}
