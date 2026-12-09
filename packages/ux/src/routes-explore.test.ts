// SPDX-License-Identifier: MIT
/**
 * Expo Router routes and the code map with parameters (ADR 0137). Next.js and
 * React Router apps read exactly as before.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { expoRoutePath, nextRoutePattern, reactRouterPatterns, routePatternsFromSource, routesFromSource } from './routes.js'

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
