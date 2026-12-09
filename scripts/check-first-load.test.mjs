/**
 * check-first-load: an open panel, more than 20 lines of visible code, or a
 * setup form on a status route outside Settings or a drawer fails.
 * Security and Screens pass with no allowance.
 */
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkFirstLoad, excess, judgeSetupForms, scanOpen, scanVisibleCode, setupFormEntries, visibleCodeLengths } from './check-first-load.mjs'
import { controlsIn } from './check-status-forms.mjs'
import { read } from './ia-guards-lib.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const lines = (n) => Array.from({ length: n }, (_, i) => `L${i}`).join('\n')

// mushi-report: 24622a75-10f5-44b0-b14b-3490d99012d6
test('Security and Screens start closed, and every status route is checked', () => {
  const r = checkFirstLoad(ROOT)
  assert.deepEqual(r.violations, [])
  assert.deepEqual(r.stale, [])
  assert.ok(r.statusRoutes > 2, `status routes: ${r.statusRoutes}`)
  const forms = setupFormEntries(ROOT)
  assert.equal(forms.find((e) => e.path === '/security')?.hits.length, 0)
  assert.equal(forms.find((e) => e.path === '/screens')?.hits.length, 0)
  const settings = forms.find((e) => e.path === '/settings')
  assert.equal(settings?.kind, 'settings')
  assert.equal(settings?.hits.length, 0)
})

test('flags an open details panel and a defaultOpen panel', () => {
  const src = `
export function A() {
  return (<>
    <details open><summary>Setup</summary><p>Shown on first load.</p></details>
    <Details summary="Guide" defaultOpen>{body}</Details>
    <details><summary>Closed</summary><p>Hidden.</p></details>
    <Details summary="Closed" defaultOpen={false}><p>Hidden.</p></Details>
  </>)
}`
  assert.deepEqual(scanOpen(src).map((x) => x.kind), ['details', 'Details'])
})

test('an open={expanded} panel fails when expanded starts true, and passes when it starts false', () => {
  const open = `
    export function A() {
      const [expanded, setExpanded] = useState(true)
      return <details open={expanded}><summary>Guide</summary><p>Shown.</p></details>
    }`
  assert.equal(scanOpen(open).length, 1)
  assert.deepEqual(scanOpen(open.replace('useState(true)', 'useState(false)')), [])
})

test('a state binding in another function does not open this panel', () => {
  const src = `
    function A() {
      const [expanded, setExpanded] = useState(true)
      return <details open={expanded}><summary>A</summary></details>
    }
    export function B() {
      return <details open={expanded}><summary>B</summary></details>
    }`
  const hits = scanOpen(src)
  assert.equal(hits.length, 1)
  assert.match(hits[0].sig, /open=\{expanded\} A$/)
})

test('a panel opened by a parameter default fails', () => {
  const src = `
    export function Panel({ compact = false }) {
      return <details open={!compact}><summary>How the score is made</summary></details>
    }`
  assert.equal(scanOpen(src).length, 1)
  assert.deepEqual(scanOpen(src.replace('compact = false', 'compact = true')), [])
})

test('defaultOpen={section.defaultOpen} fails when a section starts open', () => {
  const src = `
    const GUIDE = [{ id: 'a', defaultOpen: true }, { id: 'b' }]
    export function Page() {
      return GUIDE.map((section) => <Accordion defaultOpen={section.defaultOpen} title={section.id} />)
    }`
  assert.equal(scanOpen(src).length, 1)
})

test('Screens groups are not a special case: an expression that is not initially true is not flagged', () => {
  const grid = read(ROOT, 'apps/admin/src/components/screens/ScreensGrid.tsx')
  assert.deepEqual(scanOpen(grid), [])
  const legacy = `
    export function G() {
      const open = filter === g.id || !g.collapsed
      return <details open={open}><summary>Needs work</summary></details>
    }`
  assert.deepEqual(scanOpen(legacy), [])
})

test('an allowance names one panel, so a second panel in that file fails', () => {
  const kept = 'a.tsx <details> open={true} Guide'
  const added = 'a.tsx <details> open={true} Other'
  const r = excess([kept, added], new Map([[kept, 1]]))
  assert.deepEqual(r.violations, [added])
  assert.deepEqual(r.stale, [])
})

test('an allowance cannot cover a Security or Screens panel', () => {
  const sig = 'apps/admin/src/pages/SecurityPage.tsx <details> open={true} Guide'
  const cap = (name, n) => (name.startsWith('apps/admin/src/pages/SecurityPage.tsx') || name.startsWith('apps/admin/src/components/screens/') ? 0 : n)
  const r = excess([sig], new Map([[sig, 1]]), cap)
  assert.deepEqual(r.violations, [sig])
})

test('counts rendered lines of visible code, and ignores a block behind a closed details', () => {
  const text = lines(21)
  const pre = { tag: 'pre', attrs: {}, children: [{ tag: '#text', text }] }
  assert.deepEqual(visibleCodeLengths(pre).filter((n) => n > 20), [21])
  const closed = {
    tag: 'details',
    attrs: {},
    children: [{ tag: 'summary', attrs: {}, children: [{ tag: '#text', text: 'View' }] }, pre],
  }
  assert.deepEqual(visibleCodeLengths(closed).filter((n) => n > 20), [])
  assert.deepEqual(visibleCodeLengths({ ...closed, attrs: { open: '' } }).filter((n) => n > 20), [21])
  const styled = { tag: 'div', attrs: { style: 'display: none' }, children: [pre] }
  assert.deepEqual(visibleCodeLengths(styled).filter((n) => n > 20), [])
})

test('a literal block over 20 lines fails, and the same block behind a closed view does not', () => {
  const body = lines(21)
  assert.equal(scanVisibleCode(`export function A(){ return <pre>{\`${body}\`}</pre> }`).length, 1)
  const hidden = `
    export function B() {
      const [show, setShow] = useState(false)
      return <>{show && <pre>{\`${body}\`}</pre>}</>
    }`
  assert.deepEqual(scanVisibleCode(hidden), [])
  assert.deepEqual(scanVisibleCode('export function C(){ return <pre>{code}</pre> }'), [])
})

test('a setup form on a status route fails; Settings, a list page and a drawer do not', () => {
  const entries = [
    { path: '/design', kind: 'status', hits: ['pages/DesignPage.tsx <input> aria-label="Threshold"'] },
    { path: '/settings', kind: 'settings', hits: ['pages/SettingsPage.tsx <Input> label="Key"'] },
    { path: '/reports', kind: 'list', hits: ['pages/ReportsPage.tsx <input> aria-label="Title"'] },
  ]
  const r = judgeSetupForms(entries, new Map())
  assert.deepEqual(r.violations, ['/design: setup form pages/DesignPage.tsx <input> aria-label="Threshold"'])
  const kept = '/design pages/X.tsx <input> aria-label="Old"'
  const next = judgeSetupForms(
    [{ path: '/design', kind: 'status', hits: ['pages/X.tsx <input> aria-label="Old"', 'pages/X.tsx <input> aria-label="New"'] }],
    new Map([[kept, 1]]),
  )
  assert.deepEqual(next.violations, ['/design: setup form pages/X.tsx <input> aria-label="New"'])
  const security = judgeSetupForms(
    [{ path: '/security', kind: 'status', hits: ['apps/admin/src/pages/SecurityPage.tsx <input> aria-label="Endpoint"'] }],
    new Map([['/security apps/admin/src/pages/SecurityPage.tsx <input> aria-label="Endpoint"', 1]]),
  )
  assert.equal(security.violations.length, 1)
  const src = `export function P(){return <><input aria-label="Endpoint" /><Drawer open={o}><input aria-label="Token" /></Drawer></>}`
  assert.deepEqual(controlsIn(src).map((c) => c.tag), ['input'])
  assert.match(controlsIn(src)[0].attrs, /Endpoint/)
})
