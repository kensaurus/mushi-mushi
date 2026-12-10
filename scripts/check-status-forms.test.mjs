/**
 * check-status-forms (IA guard C4) reads the real sidebar and App routes, follows a status page
 * into the files it renders, finds a form there, allows search, filters and overlays, and asks
 * every page for a kind.
 */
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkStatusForms, controlsIn, KINDS, moduleGraph, navEntries, routeModules } from './check-status-forms.mjs'
import { read } from './ia-guards-lib.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

test('reads the real sidebar and maps its routes to page modules', () => {
  const nav = navEntries(read(ROOT, 'apps/admin/src/lib/navRegistry.ts'))
  assert.ok(nav.length > 40, `read ${nav.length} entries`)
  const mods = routeModules(read(ROOT, 'apps/admin/src/App.tsx'))
  assert.equal(mods.get('/security'), 'apps/admin/src/pages/SecurityPage.tsx')
  const graph = moduleGraph(ROOT, mods.get('/security'))
  assert.ok(graph.includes('apps/admin/src/components/security/AiProbesStatus.tsx'))
  // Setup lives in Settings › Security since r13: the page no longer renders the probe setup.
  assert.ok(!graph.includes('apps/admin/src/components/security/AiProbesSection.tsx'))
})

test('a page inside a route gate maps to the page, not the gate (review r7 S1: Home and Judge were skipped)', () => {
  const mods = routeModules(read(ROOT, 'apps/admin/src/App.tsx'))
  assert.equal(mods.get('/dashboard'), 'apps/admin/src/pages/DashboardPage.tsx')
  assert.equal(mods.get('/judge'), 'apps/admin/src/pages/JudgePage.tsx')
  const app = `
const APage = lazy(() => import('./pages/APage').then((m) => ({ default: m.APage })))
<Route path="/a" element={<FirstRunGate><APage /></FirstRunGate>} />
<Route path="/b" element={<Navigate to="/a" replace />} />
<Route path="/c" element={<OperatorRoute feature={{ x: 1 }}><APage /></OperatorRoute>} />`
  const m = routeModules(app)
  assert.equal(m.get('/a'), 'apps/admin/src/pages/APage.tsx')
  assert.equal(m.has('/b'), false)
  assert.equal(m.get('/c'), 'apps/admin/src/pages/APage.tsx')
})

test('every page names its kind', () => {
  const r = checkStatusForms(ROOT)
  assert.deepEqual(r.missingKind, [], `pages without a kind (${KINDS.join(' | ')})`)
})

test('a status page that renders a setup form fails; the same page as settings passes', () => {
  const asStatus = checkStatusForms(ROOT, { kinds: new Map([['/design', 'status']]), known: new Map() })
  assert.ok(asStatus.found.get('/design')?.some((h) => h.startsWith('components/design/')))
  const asSettings = checkStatusForms(ROOT, { kinds: new Map([['/design', 'settings']]), known: new Map() })
  assert.equal(asSettings.found.has('/design'), false)
})

test('search, filters and overlays are allowed; a plain input is not', () => {
  const src = `
export function P() {
  return (<>
    <input type="search" placeholder="Search bugs" />
    <input type="checkbox" aria-label="Select: notes open to everyone" checked={p} />
    <FilterSelect label="Status" />
    <Drawer open={o}><Input label="Endpoint" /></Drawer>
    <Input label="Endpoint" />
  </>)
}`
  assert.deepEqual(controlsIn(src).map((c) => c.tag), ['Input'])
  assert.deepEqual(controlsIn('<form><input /></form>', 'apps/admin/src/components/security/ProbeSetupDrawer.tsx'), [])
  assert.deepEqual(controlsIn('<input type="checkbox" aria-label="Remove public.notes" />').map((c) => c.tag), ['input'])
})
