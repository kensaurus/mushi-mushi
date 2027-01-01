import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FRAMEWORKS, FRAMEWORK_IDS, type FrameworkId } from './detect.js'
import { findSdkUse, nextLayoutStep } from './sdk-use.js'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'mushi-use-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

function put(files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), text)
  }
}

const PROVIDERS = FRAMEWORKS.next.snippet()
const PLAIN_LAYOUT = 'export default function RootLayout({ children }) { return <html><body>{children}</body></html> }'
const layout = (from: string, name = 'Providers', imported = `{ ${name} }`) =>
  `import ${imported} from '${from}'\nexport default function RootLayout({ children }) { return <html><body><${name}>{children}</${name}></body></html> }`

describe('Next.js: the provider file alone shows no button', () => {
  it.each<[string, Record<string, string>]>([
    ['no layout at all', {}],
    ['the layout that create-next-app writes', { 'app/layout.tsx': PLAIN_LAYOUT }],
    ['imported, never rendered', { 'app/layout.tsx': `import { Providers } from './providers'\n${PLAIN_LAYOUT}` }],
    ['rendered in a comment', { 'app/layout.tsx': `import { Providers } from './providers'\n// <Providers>\n{/* <Providers>{children}</Providers> */}\n${PLAIN_LAYOUT}` }],
    ['another file of the same name', { 'app/layout.tsx': layout('../other/providers'), 'other/providers.tsx': 'export const Providers = (p) => p.children' }],
    ['something else from an index file that also hands it on', { 'app/index.ts': "export { Providers } from './providers'\nexport { Header } from './header'", 'app/header.tsx': 'export const Header = () => null', 'app/layout.tsx': layout('.', 'Header').replace("'.'", "'./index'") }],
    ['used by a component that only looks like a layout', { 'components/layout.tsx': layout('../app/providers') }],
  ])('%s', async (_name, files) => {
    put({ 'app/providers.tsx': PROVIDERS, ...files })
    expect(await findSdkUse(dir, 'next')).toEqual({ file: 'app/providers.tsx', used: false })
    expect(await nextLayoutStep(dir)).toMatchObject({ file: 'app/layout.tsx' })
  })
})

describe('Next.js: a layout or _app that renders it', () => {
  it.each<[string, Record<string, string>, string]>([
    ['the two files of the docs', { 'app/providers.tsx': PROVIDERS, 'app/layout.tsx': layout('./providers') }, 'app/layout.tsx'],
    ['a src folder and an alias', { 'src/components/providers.tsx': PROVIDERS, 'src/app/layout.tsx': layout('@/components/providers') }, 'src/app/layout.tsx'],
    ['a language folder', { 'app/providers.tsx': PROVIDERS, 'app/[locale]/layout.tsx': layout('../providers') }, 'app/[locale]/layout.tsx'],
    ['another name', { 'app/providers.tsx': PROVIDERS, 'app/layout.tsx': layout('./providers', 'P', '{ Providers as P }') }, 'app/layout.tsx'],
    ['a default export in an index file', { 'components/mushi/index.tsx': PROVIDERS, 'app/layout.jsx': layout('@/components/mushi', 'Mushi', 'Mushi') }, 'app/layout.jsx'],
    ['one file in between', { 'app/mushi.tsx': PROVIDERS, 'app/all.tsx': `import { Providers } from './mushi'\nexport const All = ({ children }) => <Providers>{children}</Providers>`, 'app/layout.tsx': layout('./all', 'All') }, 'app/layout.tsx'],
    ['handed on by an index file', { 'components/providers.tsx': PROVIDERS, 'components/index.ts': "export { Providers } from './providers'", 'app/layout.tsx': layout('@/components') }, 'app/layout.tsx'],
    ['a start function that a component calls', { 'lib/mushi.ts': "import { Mushi } from 'mushi-mushi'\nexport function startBugs() { Mushi.init({}) }", 'components/Bugs.tsx': "import { startBugs } from '@/lib/mushi'\nexport function Bugs() { useEffect(() => { startBugs() }, []); return null }", 'app/layout.tsx': layout('@/components/Bugs', 'Bugs') }, 'app/layout.tsx'],
    ['a file that starts it when it is loaded', { 'lib/mushi.ts': "import { Mushi } from 'mushi-mushi'\nMushi.init({})", 'components/Bugs.tsx': "import '../lib/mushi'\nexport const Bugs = () => null", 'app/layout.tsx': layout('@/components/Bugs', 'Bugs') }, 'app/layout.tsx'],
    ['loaded later', { 'app/providers.tsx': PROVIDERS, 'app/layout.tsx': `const Providers = dynamic(() => import('./providers').then((m) => m.Providers))\nexport default ({ children }) => <Providers>{children}</Providers>` }, 'app/layout.tsx'],
    ['the provider itself in pages/_app', { 'pages/_app.tsx': `import { MushiProvider } from 'mushi-mushi/react'\nexport default ({ Component, pageProps }) => <MushiProvider config={c}><Component {...pageProps} /></MushiProvider>` }, 'pages/_app.tsx'],
    ['a file Next.js starts by itself', { 'src/instrumentation-client.ts': `import { Mushi } from 'mushi-mushi'\nMushi.init({})` }, 'src/instrumentation-client.ts'],
  ])('%s', async (_name, files, file) => {
    put(files)
    expect(await findSdkUse(dir, 'next')).toEqual({ file, used: true })
    expect(await nextLayoutStep(dir)).toBeNull()
  })
})

it('Next.js: code that only runs on the server is no button', async () => {
  put({ 'app/api/x/route.ts': `import { MushiNodeClient } from 'mushi-mushi/node'\nnew MushiNodeClient({})`, 'app/layout.tsx': PLAIN_LAYOUT })
  expect(await findSdkUse(dir, 'next')).toBeNull()
})

describe('Next.js: the SDK without a provider is not the first file', () => {
  it.each<[string, Record<string, string>]>([
    ['a helper', { 'lib/report.ts': "import { Mushi } from 'mushi-mushi'\nexport const report = (e) => Mushi.getInstance()?.captureException(e)" }],
    ['a type', { 'lib/types.ts': "import type { MushiConfig } from 'mushi-mushi'\nexport type C = MushiConfig" }],
    ['a test of the provider', { 'app/providers.test.tsx': PROVIDERS }],
  ])('%s: both files are still to add', async (_name, files) => {
    put({ 'app/layout.tsx': PLAIN_LAYOUT, ...files })
    expect(await findSdkUse(dir, 'next')).toBeNull()
    expect(await nextLayoutStep(dir)).toMatchObject({ providers: 'app/providers.tsx', code: expect.stringContaining("import { Providers } from './providers'") })
  })
})

it('Next.js: a start function that nothing calls is there, unused, and never gets a provider next to it', async () => {
  put({ 'app/layout.tsx': PLAIN_LAYOUT, 'lib/mushi.ts': "import { Mushi } from 'mushi-mushi'\nexport function startBugs() { Mushi.init({}) }" })
  expect(await findSdkUse(dir, 'next')).toEqual({ file: 'lib/mushi.ts', used: false })
  const step = (await nextLayoutStep(dir))!
  expect(step.what).toBe('in app/layout.tsx, render a client component that starts lib/mushi.ts')
  expect(step.code).not.toContain('import')
})

describe('the layout step fits the app', () => {
  it.each<[string, Record<string, string>, string, string]>([
    ['app folder', { 'app/layout.tsx': PLAIN_LAYOUT }, 'app/layout.tsx', "import { Providers } from './providers'"],
    ['src folder', { 'src/app/layout.tsx': PLAIN_LAYOUT }, 'src/app/layout.tsx', "import { Providers } from './providers'"],
    ['language folder', { 'app/[locale]/layout.tsx': PLAIN_LAYOUT }, 'app/[locale]/layout.tsx', "import { Providers } from '../providers'"],
    ['JavaScript', { 'app/layout.js': PLAIN_LAYOUT }, 'app/layout.js', 'RootLayout({ children })'],
    ['a provider you already have', { 'app/layout.tsx': PLAIN_LAYOUT, 'components/Mushi.tsx': PROVIDERS.replace('export function Providers', 'export default function Mushi') }, 'app/layout.tsx', "import Mushi from '../components/Mushi'"],
    ['a provider exported at the end', { 'app/layout.tsx': PLAIN_LAYOUT, 'app/mushi.tsx': `${PROVIDERS.replace('export function Providers', 'function Bugs')}\nexport default Bugs` }, 'app/layout.tsx', "import Bugs from './mushi'"],
    ['pages folder', { 'pages/index.tsx': '' }, 'pages/_app.tsx', '<Component {...pageProps} />'],
    ['nothing yet', {}, 'app/layout.tsx', '<Providers>{children}</Providers>'],
  ])('%s', async (_name, files, file, code) => {
    put(files)
    const step = await nextLayoutStep(dir)
    expect(step?.file).toBe(file)
    expect(step?.code).toContain(code)
  })

  it('what it prints is what the check accepts', async () => {
    for (const root of ['app/layout.tsx', 'pages/_app.tsx']) {
      put({ [root]: PLAIN_LAYOUT })
      const step = (await nextLayoutStep(dir))!
      put({ [step.providers]: PROVIDERS, [step.file]: step.code })
      expect(await findSdkUse(dir, 'next')).toEqual({ file: root, used: true })
      rmSync(join(dir, dirname(root)), { recursive: true, force: true })
      rmSync(join(dir, step.providers), { force: true })
    }
  })
})

describe('the other frameworks', () => {
  const FILE: Partial<Record<FrameworkId, string>> = { astro: 'src/layouts/Layout.astro', sveltekit: 'src/routes/+layout.svelte' }

  it('each printed snippet, pasted in, counts as used', async () => {
    for (const id of FRAMEWORK_IDS.filter((f) => f !== 'next')) {
      const file = FILE[id] ?? 'src/main.tsx'
      put({ [file]: FRAMEWORKS[id].snippet() })
      expect(await findSdkUse(dir, id), id).toEqual({ file, used: true })
      rmSync(join(dir, 'src'), { recursive: true, force: true })
    }
  })

  it.each(["import { MushiProvider } from 'mushi-mushi/react'", "import type { MushiConfig } from 'mushi-mushi'\nconst c: MushiConfig = {}", "import { Mushi } from 'mushi-mushi'\n// Mushi.init({})"])('an import that nothing uses does not: %s', async (code) => {
    put({ 'src/main.tsx': code })
    expect(await findSdkUse(dir, 'react')).toEqual({ file: 'src/main.tsx', used: false })
  })

  it('a later file that does use it wins, and a script tag in the page counts', async () => {
    put({ 'src/a.ts': "import type { MushiConfig } from 'mushi-mushi'", 'src/main.ts': FRAMEWORKS.vanilla.snippet() })
    expect(await findSdkUse(dir, 'vanilla')).toEqual({ file: 'src/main.ts', used: true })
    rmSync(join(dir, 'src'), { recursive: true })
    put({ 'index.html': '<script src="https://cdn.test/mushi-mushi/x.js"></script>' })
    expect(await findSdkUse(dir, 'vanilla')).toEqual({ file: 'index.html', used: true })
  })

  it('nothing of Mushi Mushi: null', async () => {
    put({ 'src/main.ts': 'app()' })
    expect(await findSdkUse(dir, 'vanilla')).toBeNull()
  })
})
