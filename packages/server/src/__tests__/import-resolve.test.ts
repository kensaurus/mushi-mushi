/**
 * FILE: import-resolve.test.ts
 * PURPOSE: The code graph sees real connections (2026-12-02, B1). Before,
 *          edges came from `./` imports only, so an app that imports with
 *          `@/…` or a workspace package name showed almost no edges.
 */

import { describe, it, expect } from 'vitest'
import {
  createImportResolver,
  extractImportSpecifiers,
  scanImportSpecifiers,
} from '../../supabase/functions/_shared/import-resolve.ts'
import { buildGraphFromIndex, compactFileGraph } from '../../supabase/functions/_shared/codebase-graph-build.ts'
import { buildImportEdges, exploreGraphFromFileGraph } from '../../supabase/functions/_shared/codebase-understand.ts'

const MONOREPO = [
  'apps/web/src/app/page.tsx',
  'apps/web/src/components/Button.tsx',
  'apps/web/src/lib/api.ts',
  'apps/web/src/lib/index.ts',
  'apps/web/src/hooks/use-user.ts',
  'apps/admin/src/pages/Home.tsx',
  'apps/admin/src/lib/format.ts',
  'packages/core/src/index.ts',
  'packages/core/src/schema.ts',
  'packages/react/src/index.ts',
  'packages/ui/index.ts',
  'svelte/src/lib/store.ts',
  'svelte/src/routes/+page.svelte',
]

const SPECIFIERS = ['@acme/core', '@acme/core/schema', '@acme/react', '@acme/ui', '@testing-library/react', '@testing-library/jest-dom', 'react']

describe('scanImportSpecifiers', () => {
  it('finds re-exports and dynamic imports, not exported values', () => {
    const src = [
      "export { a } from './a'",
      "export * from './b'",
      "export type { T } from './t'",
      "export const s = 'not-a-spec'",
      "export default function f() { return 'x from y' }",
      "const Page = lazy(() => import('./pages/Home'))",
      "const r = await import(`./tpl/${name}`)",
      "obj.import('./not-a-call')",
      "myrequire('./nope')",
    ].join('\n')
    expect(scanImportSpecifiers(src)).toEqual(['./a', './b', './t', './pages/Home'])
  })

  it('drops URLs and runtime schemes but keeps bare and aliased specifiers', () => {
    const src = [
      "import x from 'npm:@supabase/supabase-js@2'",
      "import y from 'node:fs'",
      "import z from 'https://esm.sh/zod'",
      "import a from '@/lib/api'",
      "import b from '@acme/core'",
      "import c from '../c.js?raw'",
    ].join('\n')
    expect(extractImportSpecifiers(src)).toEqual(['@/lib/api', '@acme/core', '../c.js?raw'])
  })

  it('stays linear when a quote never closes', () => {
    const hostile = `${'import x from '.repeat(20_000)}'${'a'.repeat(50_000)}`
    const started = performance.now()
    expect(scanImportSpecifiers(hostile)).toEqual([])
    expect(performance.now() - started).toBeLessThan(3_000)
  }, 30_000)
})

describe('createImportResolver', () => {
  const r = createImportResolver(MONOREPO, { specifiers: SPECIFIERS })

  it('resolves `@/` against the nearest src/ above the importing file', () => {
    expect(r.resolve('apps/web/src/app/page.tsx', '@/components/Button')).toBe('apps/web/src/components/Button.tsx')
    expect(r.resolve('apps/admin/src/pages/Home.tsx', '@/lib/format')).toBe('apps/admin/src/lib/format.ts')
    // `~/` and a folder import that lands on its index file.
    expect(r.resolve('apps/web/src/app/page.tsx', '~/lib')).toBe('apps/web/src/lib/index.ts')
  })

  it('resolves a workspace package and its subpath, only for the workspace scope', () => {
    expect(r.resolve('apps/web/src/app/page.tsx', '@acme/core')).toBe('packages/core/src/index.ts')
    expect(r.resolve('apps/web/src/app/page.tsx', '@acme/core/schema')).toBe('packages/core/src/schema.ts')
    expect(r.resolve('apps/web/src/app/page.tsx', '@acme/ui')).toBe('packages/ui/index.ts')
    // A third-party scope that happens to share a folder name is not ours.
    expect(r.resolve('apps/web/src/app/page.tsx', '@testing-library/react')).toBeUndefined()
    expect(r.resolve('apps/web/src/app/page.tsx', 'react')).toBeUndefined()
  })

  it('maps emitted `.js` names, strips queries and knows SvelteKit `$lib`', () => {
    expect(r.resolve('apps/web/src/lib/index.ts', './api.js')).toBe('apps/web/src/lib/api.ts')
    expect(r.resolve('apps/web/src/app/page.tsx', '../lib/api.js?raw')).toBe('apps/web/src/lib/api.ts')
    expect(r.resolve('svelte/src/routes/+page.svelte', '$lib/store')).toBe('svelte/src/lib/store.ts')
  })

  it('resolves tsconfig-style `@alias/x` and baseUrl-style `folder/x` only when the file exists', () => {
    expect(r.resolve('apps/web/src/app/page.tsx', '@hooks/use-user')).toBe('apps/web/src/hooks/use-user.ts')
    expect(r.resolve('apps/web/src/app/page.tsx', 'components/Button')).toBe('apps/web/src/components/Button.tsx')
    expect(r.resolve('apps/web/src/app/page.tsx', 'components/Missing')).toBeUndefined()
    expect(r.resolve('apps/web/src/app/page.tsx', './nope')).toBeUndefined()
  })

  it('never maps a scoped import to a workspace folder without the project specifiers', () => {
    const bare = createImportResolver(MONOREPO)
    expect(bare.resolve('apps/web/src/app/page.tsx', '@acme/core')).toBeUndefined()
  })
})

describe('graph build uses the resolver', () => {
  const rows = [
    { id: 'p', file_path: 'apps/web/src/app/page.tsx', symbol_name: null, signature: null, line_start: 1, line_end: 3, language: 'tsx', content_preview: 'x', imports: ['@/components/Button', '@acme/core', 'react'] },
    { id: 'p#Page', file_path: 'apps/web/src/app/page.tsx', symbol_name: 'Page', signature: 'function Page()', line_start: 4, line_end: 40, language: 'tsx', content_preview: null, imports: ['@/components/Button', '@acme/core', 'react'] },
    { id: 'b#Button', file_path: 'apps/web/src/components/Button.tsx', symbol_name: 'Button', signature: null, line_start: 1, line_end: 12, language: 'tsx', content_preview: null, imports: [] },
    { id: 'c', file_path: 'packages/core/src/index.ts', symbol_name: null, signature: null, line_start: 1, line_end: 9, language: 'ts', content_preview: "export * from './schema'", imports: null },
    { id: 's#schema', file_path: 'packages/core/src/schema.ts', symbol_name: 'schema', signature: null, line_start: 1, line_end: 5, language: 'ts', content_preview: null, imports: [] },
    // A second importer of the scope, so @acme counts as the workspace's own.
    { id: 'h', file_path: 'apps/admin/src/pages/Home.tsx', symbol_name: null, signature: null, line_start: 1, line_end: 2, language: 'tsx', content_preview: "import { ui } from '@acme/ui'\nimport { core } from '@acme/core'", imports: null },
    { id: 'u', file_path: 'packages/ui/index.ts', symbol_name: null, signature: null, line_start: 1, line_end: 1, language: 'ts', content_preview: 'export const ui = 1', imports: [] },
  ]
  const graph = buildGraphFromIndex({
    projectName: 'fixture',
    fileRows: rows.filter((r) => !r.symbol_name),
    symbolRows: rows.filter((r) => r.symbol_name),
  })

  it('adds alias, workspace and re-export edges that relative-only resolution missed', () => {
    const pathOf = new Map(graph.nodes.map((n) => [n.id, n.filePath]))
    const edges = graph.edges
      .filter((e) => e.type === 'imports')
      .map((e) => `${pathOf.get(e.source)} -> ${pathOf.get(e.target)}`)
      .sort()
    expect(edges).toEqual([
      'apps/admin/src/pages/Home.tsx -> packages/core/src/index.ts',
      'apps/admin/src/pages/Home.tsx -> packages/ui/index.ts',
      'apps/web/src/app/page.tsx -> apps/web/src/components/Button.tsx',
      'apps/web/src/app/page.tsx -> packages/core/src/index.ts',
      'packages/core/src/index.ts -> packages/core/src/schema.ts',
    ])
  })

  it('stores line counts and a compact file layer for the Explore readers', () => {
    const fg = compactFileGraph(graph)
    expect(fg.paths).toEqual([
      'apps/admin/src/pages/Home.tsx',
      'apps/web/src/app/page.tsx',
      'apps/web/src/components/Button.tsx',
      'packages/core/src/index.ts',
      'packages/core/src/schema.ts',
      'packages/ui/index.ts',
    ])
    expect(fg.lines).toEqual([2, 40, 12, 9, 5, 1])
    expect(fg.edges.length).toBe(10)

    const explore = exploreGraphFromFileGraph(fg, (p) => p.startsWith('apps/'))
    expect(explore.nodes.map((n) => n.id)).toEqual([
      'apps/admin/src/pages/Home.tsx',
      'apps/web/src/app/page.tsx',
      'apps/web/src/components/Button.tsx',
    ])
    // Edges into packages/ are dropped with their target.
    expect(explore.edges.map((e) => e.id)).toEqual(['apps/web/src/app/page.tsx→apps/web/src/components/Button.tsx'])
    expect(explore.lines.get('apps/web/src/app/page.tsx')).toBe(40)
  })
})

describe('row-based edges (no stored graph yet)', () => {
  it('reads the stored imports column, not only the 600-character preview', () => {
    const edges = buildImportEdges([
      // The import sits past the preview: only `imports` has it.
      { id: 'page', file_path: 'src/app/page.tsx', symbol_name: null, content_preview: '// long header', imports: ['@/lib/api'] },
      { id: 'api', file_path: 'src/lib/api.ts', symbol_name: null, content_preview: 'export const api = 1', imports: [] },
    ])
    expect(edges.map((e) => `${e.source_node_id}->${e.target_node_id}`)).toEqual(['page->api'])
  })

  it('keeps more than 2000 edges (the old cap cut them in path order)', () => {
    const rows = Array.from({ length: 2100 }, (_, i) => ({
      id: `f${i}`,
      file_path: `src/f${i}.ts`,
      symbol_name: null,
      content_preview: null,
      imports: ['./hub'],
    }))
    rows.push({ id: 'hub', file_path: 'src/hub.ts', symbol_name: null, content_preview: null, imports: [] })
    expect(buildImportEdges(rows)).toHaveLength(2100)
  })
})
