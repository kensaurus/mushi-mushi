// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nextRoutePath, reactRouterPaths, screenFiles } from './routes.js'

describe('reactRouterPaths', () => {
  it('reads absolute static paths from JSX props and route objects, skipping params and wildcards', () => {
    const src = `
      <Route path="/login" element={<LoginPage />} />
      <Route path={'/settings'} element={<Settings />} />
      <Route path="apps" element={<Apps />} />
      <Route path="/reports/:id" element={<Report />} />
      <Route path="/*" element={<Shell />} />
      const routes = [{ path: '/billing', element: <Billing /> }, { path: '/docs/[slug]' }]`
    expect(reactRouterPaths(src)).toEqual(['/login', '/settings', '/billing'])
  })

  it('reads a long run of whitespace with no quote after it in linear time (CodeQL js/polynomial-redos)', () => {
    const src = 'path=' + '\t'.repeat(100_000) + 'x <Route path = {  "/ok" } />'
    const started = performance.now()
    expect(reactRouterPaths(src)).toEqual(['/ok'])
    expect(performance.now() - started).toBeLessThan(500)
  })
})

describe('nextRoutePath', () => {
  it.each([
    ['app/page.tsx', '/'],
    ['src/app/(marketing)/pricing/page.tsx', '/pricing'],
    ['app/dashboard/settings/page.jsx', '/dashboard/settings'],
    ['app/blog/[slug]/page.tsx', null],
    ['app/dashboard/layout.tsx', null],
    ['pages/index.tsx', '/'],
    ['pages/about.tsx', '/about'],
    ['pages/_app.tsx', null],
    ['pages/api/health.ts', null],
  ])('%s → %s', (file, path) => expect(nextRoutePath(file)).toBe(path))
})

describe('screenFiles', () => {
  it('names the page, its layout and the components beside it (glot.it /practice shape)', () => {
    const root = mkdtempSync(join(tmpdir(), 'mushi-ux-screen-'))
    try {
      const put = (rel: string) => {
        mkdirSync(join(root, ...rel.split('/').slice(0, -1)), { recursive: true })
        writeFileSync(join(root, ...rel.split('/')), 'export {}')
      }
      ;['app/page.tsx', 'app/layout.tsx', 'app/(learn)/practice/page.tsx', 'app/(learn)/practice/layout.tsx', 'app/(learn)/practice/error.tsx',
        'app/(learn)/practice/_components/hub.tsx', 'app/(learn)/practice/_components/hub.test.tsx', 'node_modules/x/app/practice/page.tsx'].forEach(put)
      expect(screenFiles(root, '/practice/')).toEqual([
        'app/(learn)/practice/page.tsx',
        'app/(learn)/practice/layout.tsx',
        'app/(learn)/practice/_components/hub.tsx',
      ])
      expect(screenFiles(root, '/')).toEqual(['app/page.tsx', 'app/layout.tsx'])
      expect(screenFiles(root, '/nowhere')).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  const inRepo = (files: Record<string, string>, check: (root: string) => void) => {
    const root = mkdtempSync(join(tmpdir(), 'mushi-ux-screen-'))
    try {
      for (const [rel, text] of Object.entries(files)) {
        mkdirSync(join(root, ...rel.split('/').slice(0, -1)), { recursive: true })
        writeFileSync(join(root, ...rel.split('/')), text)
      }
      check(root)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  it('names a plain HTML page and the stylesheet and script it links', () => {
    const html = '<link rel="stylesheet" href="/style.css"><script src="https://cdn.example.com/x.js"></script><script src="/app.js"></script>'
    inRepo({ 'site/index.html': html, 'site/menu.html': html, 'site/style.css': '', 'site/app.js': '', 'docs/deep/index.html': '' }, (root) => {
      expect(screenFiles(root, '/')).toEqual(['site/index.html', 'site/style.css', 'site/app.js'])
      expect(screenFiles(root, '/menu')).toEqual(['site/menu.html', 'site/style.css', 'site/app.js'])
    })
  })

  it('follows a React Router path to its component, past a wrapper and through lazy()', () => {
    const app = `import { Menu } from './pages/Menu'
import { RequireAuth } from '@/auth'
const Account = lazy(() => import('@/pages/Account'))
export const App = () => <Routes>
  <Route path="/menu" element={<Menu />} />
  <Route path="/account" element={<RequireAuth><Account /></RequireAuth>} />
  <Route path="/old" />
  <Route path="/help" element={<Missing />} />
</Routes>`
    inRepo({ 'index.html': '<script type="module" src="/src/main.tsx"></script>', 'src/App.tsx': app, 'src/main.tsx': '', 'src/auth.ts': '', 'src/pages/Menu.tsx': '', 'src/pages/Account/index.tsx': '' }, (root) => {
      expect(screenFiles(root, '/menu')).toEqual(['src/pages/Menu.tsx'])
      expect(screenFiles(root, '/account')).toEqual(['src/pages/Account/index.tsx'])
      expect(screenFiles(root, '/old')).toEqual([])
      expect(screenFiles(root, '/')).toEqual(['index.html', 'src/main.tsx'])
    })
  })

  it('finds pages of SvelteKit and a Next.js page with a parameter', () => {
    inRepo({ 'src/routes/menu/+page.svelte': '', 'app/learn/[slug]/page.tsx': '' }, (root) => {
      expect(screenFiles(root, '/menu')).toEqual(['src/routes/menu/+page.svelte'])
      expect(screenFiles(root, '/learn/letters')).toEqual(['app/learn/[slug]/page.tsx'])
    })
  })
})
