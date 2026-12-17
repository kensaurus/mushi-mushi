// Tests for scripts/check-key-origin.mjs: the tree passes, and the check fails on the files as they
// were before each origin gate (master before #1556, saved in __fixtures__/before-guards), on a
// destination check removed from a sender, and on a new place that sends a key.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { keyOriginProblems } from './check-key-origin.mjs'

const root = new URL('../', import.meta.url)
const real = (rel) => readFileSync(new URL(rel, root), 'utf8')
const before = (name) => readFileSync(new URL(`__fixtures__/before-guards/${name}`, import.meta.url), 'utf8')
const swap = (files) => (rel) => (rel in files ? files[rel] : real(rel))

test('the tree passes', () => {
  assert.deepEqual(keyOriginProblems(), [])
})

test('fails on the stdio MCP server before its origin gate', () => {
  const problems = keyOriginProblems(swap({ 'packages/mcp/src/stdio-config.ts': before('mcp-stdio-config.ts.txt') }), [])
  assert.ok(problems.some((p) => p.startsWith('packages/mcp/src/stdio-config.ts resolveStdioCredentials: no longer has sameOrigin(')), problems.join('\n'))
})

test('fails on the CLI config before its origin gate', () => {
  const problems = keyOriginProblems(swap({ 'packages/cli/src/config.ts': before('cli-config.ts.txt') }), [])
  assert.ok(problems.some((p) => p.startsWith('packages/cli/src/config.ts: overlay not found')), problems.join('\n'))
})

test('fails on the VS Code extension before its origin gate', () => {
  const rel = 'packages/vscode-extension/src/extension.ts'
  const problems = keyOriginProblems(swap({ [rel]: before('vscode-extension.ts.txt') }), [rel])
  assert.ok(problems.some((p) => p.includes('savedKeyFor not found')), problems.join('\n'))
  assert.ok(problems.some((p) => p.startsWith(`${rel}: no longer calls savedKeyFor() before sending its key`)), problems.join('\n'))
})

test('fails when a sender drops its destination check', () => {
  const rel = 'packages/cli/src/sourcemaps.ts'
  const dropped = real(rel).replace(/insecureEndpointReason\(/g, 'String(')
  const problems = keyOriginProblems(swap({ [rel]: dropped }), [rel])
  assert.ok(problems.some((p) => p === `${rel}: no longer calls insecureEndpointReason() before sending its key`), problems.join('\n'))
})

test('fails on a new place that sends a key, and on one more in a listed file', () => {
  const fresh = "export const call = (k) => fetch(u, { headers: { 'X-Mushi-Api-Key': k } })\n"
  let problems = keyOriginProblems(swap({ 'packages/cli/src/commands/new-thing.ts': fresh }), ['packages/cli/src/commands/new-thing.ts'])
  assert.ok(problems.some((p) => p.startsWith('packages/cli/src/commands/new-thing.ts: puts a key in 1 request header(s) and is not in SITES')), problems.join('\n'))
  const more = real('packages/mcp-ci/src/cli.ts') + "\nexport const extra = (k) => ({ Authorization: `Bearer ${k}` })\n"
  problems = keyOriginProblems(swap({ 'packages/mcp-ci/src/cli.ts': more }), ['packages/mcp-ci/src/cli.ts'])
  assert.ok(problems.some((p) => p.startsWith('packages/mcp-ci/src/cli.ts: 2 places put a key in a header, 1 listed')), problems.join('\n'))
})

test('fails on the CI Action before its https check, and when the check is dropped', () => {
  const rel = 'packages/mcp-ci/src/cli.ts'
  let problems = keyOriginProblems(swap({ [rel]: before('mcp-ci-cli.ts.txt') }), [rel])
  assert.ok(problems.some((p) => p === `${rel}: no longer calls insecureEndpointReason() before sending its key`), problems.join('\n'))
  assert.ok(problems.some((p) => p.startsWith(`${rel} main: no longer has insecureEndpointReason(endpoint)`)), problems.join('\n'))
  const dropped = real(rel).replace('core.setFailed(safety.reason)', 'core.warning(safety.reason)')
  problems = keyOriginProblems(swap({ [rel]: dropped }), [rel])
  assert.ok(problems.some((p) => p.startsWith(`${rel} main: no longer has core.setFailed(safety.reason)`)), problems.join('\n'))
})

test('no sender is a known gap any more', async () => {
  const { SITES } = await import('./check-key-origin.mjs')
  assert.deepEqual(Object.entries(SITES).filter(([, v]) => v.knownGap).map(([k]) => k), [])
})
