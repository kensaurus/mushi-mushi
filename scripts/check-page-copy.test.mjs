/**
 * check-page-copy reads the real sidebar and page copy (more than 0 routes), and fails on a
 * planted wrong title, a missing entry and a stale ratchet line. It once read a file the sidebar
 * had left and passed on 0 routes (2026-12-06).
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkPageCopy, checkSettingsPaths, KNOWN_WITHOUT_COPY } from './check-page-copy.mjs'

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
  assert.ok(r.routes.some((x) => x.path === '/signals' && x.label === 'Trouble nobody reported'))
  assert.ok(r.routes.some((x) => x.path === '/reports' && x.label === 'Bugs'))
})

const tabs = readFileSync(resolve(ROOT, 'apps/admin/src/lib/settingsTabExplainer.ts'), 'utf8')
/** What a person reads in the console and about it. Tests, history and copied migrations are left out. */
const SETTINGS_PATH_SOURCES = [
  'apps/admin/src',
  'packages/server/supabase/functions', 'packages/server/console-knowledge', 'apps/docs/content',
  'docs/operators', 'docs/REWARDS.md', 'docs/cursor-cloud-agent.md', 'docs/kenji-table-registry.md',
  'docs/quickstart-0-to-first-fix.md', 'docs/SDK_SCREENSHOT_PREVIEW.md', 'docs/migrations', 'README.md', 'AGENTS.md', 'skills',
  ...['agents', 'capacitor', 'cli', 'core', 'cursor-plugin', 'launcher', 'mcp', 'react', 'react-native', 'vscode-extension', 'web'].map((name) => `packages/${name}`),
]

test('every "Settings → X" in the console, the server texts and the docs is a tab of the console', () => {
  const files = execFileSync('git', ['ls-files', ...SETTINGS_PATH_SOURCES], { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
    .split('\n')
    .filter((path) => /\.(?:tsx?|json|mdx?)$/.test(path) && !/\.test\.tsx?$|CHANGELOG\.md$|\/prompt-golden\//.test(path))
    .map((path) => ({ path, text: readFileSync(resolve(ROOT, path), 'utf8') }))
  assert.ok(files.length > 500, `read ${files.length} files`)
  const r = checkSettingsPaths(files, tabs, nav)
  assert.ok(r.names.includes('AI keys') && r.names.includes('Account'), `read ${r.names.join(', ')}`)
  assert.deepEqual([r.wrong, r.stale], [[], []])
})

test('finds an old name in every spelling, and leaves the real ones and other products alone', () => {
  const read = (text) => checkSettingsPaths([{ path: 'x.ts', text }], tabs, nav, []).wrong.length
  for (const old of ['Settings → Fixes', 'Settings > API keys', 'Settings -> BYOK', '**Settings** → **Keys**', '**Settings › Fixes › Verified merge**', 'under Settings \\u2192 Codebase Indexing', 'update it from Settings, Fixes, Verified merge', '(Settings, Quality gate)', "'Enable it in Settings → ' +\n  'Integrations'", '// Settings →\n// Slack bot', 'Connect a repo in Settings, Integrations, then', 'GitHub is off. Turn it on under Settings → Integrations'])
    assert.equal(read(old), 1, old)
  for (const fine of ['Settings → General → Fixes', '**Settings → Display &\nsidebar**', 'Settings, AI keys', 'Settings › Account › Team', 'Supabase → Project Settings → API', 'In Sentry: Settings → Integrations', 'GitHub (**Settings → Webhooks**)', 'accept it on GitHub (Settings, Applications, Mushi)', 'Rewards → Settings → Disputes', 'VerifySettings) => Promise', 'on: Settings, MCP, Inbox'])
    assert.equal(read(fine), 0, fine)
})

test('finds a page by its old name, until the sidebar has that name again', () => {
  const read = (text, navSrc = nav) => checkSettingsPaths([{ path: 'x.ts', text }], tabs, navSrc, []).wrong.length
  for (const old of ['(console → Projects → SDK ingest key)', '**Projects** → New', '**Projects →** your project', 'Revoke it from Projects.', 'on under Projects, SDK settings', 'open\n**Projects**, then', 'UUID from Projects page', "from the console's Projects page", 'the Connect & Update hub', 'Connect &amp; Update', 'MCP → Setup → "Add to Cursor"', '**MCP →\nSetup → Account keys**', 'Connect → MCP → account key', 'the MCP page', 'open Bug clusters'])
    assert.equal(read(old), 1, old)
  for (const fine of ['Manage apps → New key', 'Editor agents → Setup', 'Your projects → all', 'All my projects', 'Under **Projects this connection can reach**', 'agent → hosted MCP → api function', 'Supabase → Projects → New', '| **Projects** | Number of projects |', 'over MCP -- see', '**MCP** — five tools', 'Same bug, many reports; formerly Bug clusters'])
    assert.equal(read(fine), 0, fine)
  assert.equal(read('Projects → New', `${nav}\n    label: 'Projects',`), 0)
})

test('an exception that no longer applies fails', () => {
  assert.deepEqual(checkSettingsPaths([], tabs, nav, [{ path: 'a.mdx', name: 'API keys' }]).stale, ['a.mdx: API keys'])
})
