// Tests for scripts/check-key-origin.mjs: the tree passes, and the check fails on the code as it was
// before each origin gate (master before #1556) and on a new place that sends a key.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { keyOriginProblems } from './check-key-origin.mjs'

const root = new URL('../', import.meta.url)
const real = (rel) => readFileSync(new URL(rel, root), 'utf8')
const swap = (files) => (rel) => (rel in files ? files[rel] : real(rel))

test('the tree passes', () => {
  assert.deepEqual(keyOriginProblems(), [])
})

// packages/mcp/src/stdio-config.ts before #1556: the saved CLI key went to whatever endpoint was set.
const OLD_STDIO_CONFIG = `
export function resolveStdioCredentials(env, cli, defaultEndpoint) {
  const envKey = (env.MUSHI_API_KEY ?? '').trim()
  const envEndpoint = (env.MUSHI_API_ENDPOINT ?? '').trim()
  const cliKey = cli.apiKey?.trim() ?? ''
  const cliEndpoint = cli.endpoint?.trim() ?? ''
  const configured = envEndpoint || cliEndpoint
  return { apiKey: envKey || cliKey, endpoint: configured || defaultEndpoint, apiKeySource: envKey ? 'env' : cliKey ? 'cli-config' : '' }
}
`

// packages/cli/src/config.ts before #1556: the environment was laid over the saved file, key and all.
const OLD_CLI_CONFIG = `
export function loadConfig(path = CONFIG_PATH, opts = {}) {
  const file = readProfile(path, opts.profile)
  const fromEnv = {
    ...(process.env['MUSHI_API_KEY'] ? { apiKey: process.env['MUSHI_API_KEY'] } : {}),
    ...(process.env['MUSHI_API_ENDPOINT'] ? { endpoint: process.env['MUSHI_API_ENDPOINT'] } : {}),
  }
  return { ...file, ...fromEnv }
}
`

// packages/vscode-extension/src/extension.ts before #1556: the stored key, whatever server it was for.
const OLD_EXTENSION = real('packages/vscode-extension/src/extension.ts')
  .replace(/async function savedKeyFor[\s\S]*?\n}\n/, '')
  .replace(/async function peekApiKey\([^)]*\)[^{]*\{[\s\S]*?\n}\n/, "async function peekApiKey(context, config) {\n  if (config.useDemo) return config.demoApiKey\n  return (await context.secrets.get(SECRET_KEY)) ?? ''\n}\n")

test('fails on the stdio MCP server before its origin gate', () => {
  const problems = keyOriginProblems(swap({ 'packages/mcp/src/stdio-config.ts': OLD_STDIO_CONFIG }), [])
  assert.ok(problems.some((p) => p.startsWith('packages/mcp/src/stdio-config.ts resolveStdioCredentials: no longer has sameOrigin(')), problems.join('\n'))
})

test('fails on the CLI config before its origin gate', () => {
  const problems = keyOriginProblems(swap({ 'packages/cli/src/config.ts': OLD_CLI_CONFIG }), [])
  assert.ok(problems.some((p) => p.startsWith('packages/cli/src/config.ts: overlay not found')), problems.join('\n'))
})

test('fails on the VS Code extension before its origin gate', () => {
  const problems = keyOriginProblems(swap({ 'packages/vscode-extension/src/extension.ts': OLD_EXTENSION }), [])
  assert.ok(problems.some((p) => p.includes('savedKeyFor not found')), problems.join('\n'))
  assert.ok(problems.some((p) => p.includes('peekApiKey: no longer has savedKeyFor(')), problems.join('\n'))
})

test('fails on a new place that sends a key, and on one more in a listed file', () => {
  const fresh = "export const call = (k) => fetch(u, { headers: { 'X-Mushi-Api-Key': k } })\n"
  let problems = keyOriginProblems(swap({ 'packages/cli/src/commands/new-thing.ts': fresh }), ['packages/cli/src/commands/new-thing.ts'])
  assert.ok(problems.some((p) => p.startsWith('packages/cli/src/commands/new-thing.ts: puts a key in 1 request header(s) and is not in SITES')), problems.join('\n'))
  const more = real('packages/mcp-ci/src/cli.ts') + "\nexport const extra = (k) => ({ Authorization: `Bearer ${k}` })\n"
  problems = keyOriginProblems(swap({ 'packages/mcp-ci/src/cli.ts': more }), ['packages/mcp-ci/src/cli.ts'])
  assert.ok(problems.some((p) => p.startsWith('packages/mcp-ci/src/cli.ts: 2 places put a key in a header, 1 listed')), problems.join('\n'))
})
