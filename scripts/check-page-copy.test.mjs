/**
 * check-page-copy reads the real sidebar and page copy (more than 0 routes), and fails on a
 * planted wrong title, a missing entry and a stale ratchet line. It once read a file the sidebar
 * had left and passed on 0 routes (2026-12-06).
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkPageCopy, KNOWN_WITHOUT_COPY } from './check-page-copy.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const nav = readFileSync(resolve(ROOT, 'apps/admin/src/lib/navRegistry.ts'), 'utf8')
const copy = readFileSync(resolve(ROOT, 'apps/admin/src/lib/copy.ts'), 'utf8')

test('reads the real sidebar and passes', () => {
  const r = checkPageCopy(nav, copy)
  assert.ok(r.routes.length > 20, `read ${r.routes.length} sidebar routes`)
  assert.deepEqual([r.error, r.missing, r.stale, r.mismatched], [null, [], [], []])
})

test('fails on a planted title that is not the sidebar label', () => {
  const planted = copy.replace("\n  '/mcp': {\n    title: 'Editor agents',", "\n  '/mcp': {\n    title: 'MCP',")
  assert.notEqual(planted, copy)
  assert.deepEqual(checkPageCopy(nav, planted).mismatched, ['/mcp: title "MCP", sidebar "Editor agents"'])
})

test('fails on a sidebar route with no entry, and on a ratchet line that no longer applies', () => {
  const withoutMcp = copy.replace("\n  '/mcp': {", "\n  '/mcp-gone': {")
  assert.deepEqual(checkPageCopy(nav, withoutMcp).missing, ['/mcp'])
  const known = new Set([...KNOWN_WITHOUT_COPY, '/mcp'])
  assert.deepEqual(checkPageCopy(nav, copy, known).stale, ['/mcp'])
})

// Review r4 P2-11b (2026-12-15): Signals is a page of its own (/signals), with its own copy entry,
// so its label is compared with its own title, never with /reports'.
test('checks Signals as its own page, apart from Bugs', () => {
  const r = checkPageCopy(nav, copy)
  assert.ok(r.routes.some((x) => x.path === '/signals' && x.label === 'Signals'))
  assert.ok(r.routes.some((x) => x.path === '/reports' && x.label === 'Bugs'))
})
