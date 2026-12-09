// SPDX-License-Identifier: MIT
/**
 * Expo Router routes and the code map with parameters (ADR 0137). Next.js and
 * React Router apps read exactly as before.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { expoRoutePath, isPagePath, nextRoutePattern, reactRouterPatterns, routePatternsFromSource, routesFromSource, sourceRoutes } from './routes.js'

const dirs: string[] = []
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'mushi-routes-'))
  dirs.push(root)
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), body)
  }
  return root
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('expoRoutePath', () => {
  it.each([
    ['app/index.tsx', '/'],
    ['app/(tabs)/index.tsx', '/'],
    ['app/(tabs)/words.tsx', '/words'],
    ['app/settings/index.tsx', '/settings'],
    ['app/settings/billing.tsx', '/settings/billing'],
    ['app/words/[id].tsx', '/words/[id]'],
    ['apps/mobile/app/(app)/learn/[...rest].tsx', '/learn/[...rest]'],
  ])('%s → %s', (file, path) => expect(expoRoutePath(file)).toBe(path))

  it.each(['app/_layout.tsx', 'app/(tabs)/_layout.tsx', 'app/+not-found.tsx', 'app/+html.tsx', 'app/api/hello+api.ts', 'app/types.d.ts', 'app/components/Button.tsx', 'src/screens/Home.tsx'])('no address for %s', (file) =>
    expect(expoRoutePath(file)).toBeNull(),
  )
})

describe('routes from source', () => {
  it('reads an Expo app only where its app/ folder has _layout', () => {
    const root = tree({
      'apps/mobile/app/_layout.tsx': 'export default function L() {}',
      'apps/mobile/app/(tabs)/_layout.tsx': '',
      'apps/mobile/app/(tabs)/index.tsx': '',
      'apps/mobile/app/(tabs)/words.tsx': '',
      'apps/mobile/app/words/[id].tsx': '',
      'apps/mobile/app/+not-found.tsx': '',
    })
    expect(routesFromSource(root)).toEqual(['/', '/words'])
    expect(routePatternsFromSource(root)).toEqual(['/', '/words', '/words/[id]'])
  })

  it('reads a Next.js app exactly as before: layout, loading and route files are no pages', () => {
    const root = tree({
      'app/layout.tsx': '',
      'app/loading.tsx': '',
      'app/page.tsx': '',
      'app/settings/page.tsx': '',
      'app/learn/[slug]/page.tsx': '',
      'app/api/x/route.ts': '',
    })
    expect(routesFromSource(root)).toEqual(['/', '/settings'])
    expect(routePatternsFromSource(root)).toEqual(['/', '/learn/[slug]', '/settings'])
    expect(nextRoutePattern('pages/team/[id].tsx')).toBe('/team/[id]')
  })

  it('keeps React Router parameters in the code map only', () => {
    const src = `<Routes><Route path="/team" element={<T/>} /><Route path="/team/:id" element={<M/>} /></Routes>`
    expect(reactRouterPatterns(src)).toEqual(['/team', '/team/:id'])
    const root = tree({ 'src/App.tsx': src })
    expect(routesFromSource(root)).toEqual(['/team'])
    expect(routePatternsFromSource(root)).toEqual(['/team', '/team/:id'])
  })
})

describe('monorepo: one app, page paths only (mushi.kensaur.us explore run, 2026-12-09)', () => {
  // The shape of this repo: a Vite admin with src/pages/*Page.tsx components and
  // a routes file, next to a Next docs app with an optional catch-all.
  const routesFile = `
    const routes = [
      { path: '/', element: <Home /> },
      { path: '/anti-gaming', element: <AntiGamingPage /> },
      { path: '/reports', element: <ReportsPage /> },
      { path: '/reports/:id', element: <ReportPage /> },
      { path: '/settings', element: <SettingsPage /> },
    ]
    createBrowserRouter(routes)`
  const apiCalls = `
    import { Route } from './types'
    const go = (path: string) => navigate({ path: \`/\${path}\` })
    const list = { method: 'GET', path: '/repos/{owner}/{repo}/issues' }
    const one = { path: \`/repos/\${repo.owner}/\${repo.repo}\` }
    const sources = { path: \`/v1/admin/projects/\${projectId}/recipe/sources\` }
    const fn = { path: '/functions/v1/api' }
    const rest = { path: '/rest/v1/reports' }
    const icon = { path: '/og.png' }
    const named = { path: '/ActivityPage' }`
  const monorepo = () =>
    tree({
      'package.json': '{}',
      'apps/admin/package.json': '{}',
      'apps/admin/vite.config.ts': '',
      'apps/admin/src/App.tsx': routesFile,
      'apps/admin/src/lib/api.ts': apiCalls,
      'apps/admin/src/pages/AcceptInvitePage.tsx': '',
      'apps/admin/src/pages/ActivityPage.tsx': '',
      'apps/admin/src/pages/AntiGamingPage.tsx': '',
      'apps/admin/src/pages/index.ts': '',
      'apps/docs/package.json': '{}',
      'apps/docs/next.config.mjs': '',
      'apps/docs/app/layout.tsx': '',
      'apps/docs/app/[[...mdxPath]]/page.tsx': '',
    })

  it("returns only the admin's real paths for the admin's address", () => {
    const root = monorepo()
    const hints = { knownPaths: ['/', '/reports'] }
    expect(sourceRoutes(root, hints)).toEqual({
      routes: ['/', '/anti-gaming', '/reports', '/settings'],
      patterns: ['/', '/anti-gaming', '/reports', '/reports/:id', '/settings'],
    })
    // The catch-all matches '/' too, but never counts: with only '/' known the admin still wins.
    expect(routePatternsFromSource(root, { knownPaths: ['/'] })).toEqual(['/', '/anti-gaming', '/reports', '/reports/:id', '/settings'])
    // No hints: the app declaring the most routes, still never a mix.
    const all = routePatternsFromSource(root)
    expect(all).toEqual(['/', '/anti-gaming', '/reports', '/reports/:id', '/settings'])
    for (const p of all) {
      expect(p).not.toMatch(/Page|\$|\{|mdxPath|^\/v1\/|^\/repos\//)
    }
  })

  it('reads the Next docs app when the address is the docs', () => {
    const root = monorepo()
    mkdirSync(join(root, 'apps/docs/app/blog'), { recursive: true })
    writeFileSync(join(root, 'apps/docs/app/blog/page.tsx'), '')
    expect(routePatternsFromSource(root, { knownPaths: ['/blog'] })).toEqual(['/[[...mdxPath]]', '/blog'])
  })

  it('still reads a real Next pages router: next.config beside it, or _app inside it', () => {
    const withConfig = tree({ 'apps/site/package.json': '{}', 'apps/site/next.config.js': '', 'apps/site/src/pages/about.tsx': '', 'apps/site/src/pages/index.tsx': '' })
    expect(routesFromSource(withConfig)).toEqual(['/', '/about'])
    const withApp = tree({ 'pages/_app.tsx': '', 'pages/pricing.tsx': '', 'pages/api/x.ts': '' })
    expect(routesFromSource(withApp)).toEqual(['/pricing'])
    const vite = tree({ 'package.json': '{}', 'vite.config.ts': '', 'src/pages/ActivityPage.tsx': '', 'src/pages/settings.tsx': '' })
    expect(routePatternsFromSource(vite)).toEqual([])
  })

  it.each([
    ['/anti-gaming', true],
    ['/reports/:id', true],
    ['/learn/[slug]', true],
    ['/auth/login', true],
    ['/repos', true],
    ['/${path}', false],
    ['/repos/{owner}/{repo}/issues', false],
    ['/repos/acme/web', false],
    ['/v1/admin/projects', false],
    ['/api/health', false],
    ['/functions/v1/api', false],
    ['/rest/v1/reports', false],
    ['/auth/v1/token', false],
    ['/manifest.json', false],
    ['/img/og.png', false],
    ['/two words', false],
    ['/ActivityPage', false],
  ])('isPagePath(%s) → %s', (path, ok) => expect(isPagePath(path)).toBe(ok))
})
