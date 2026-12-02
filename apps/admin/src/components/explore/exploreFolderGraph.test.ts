import { describe, expect, it } from 'vitest'
import {
  AUTO_OPEN_HARD_CAP,
  AUTO_OPEN_TARGET,
  AUTO_OPEN_TARGET_NARROW,
  autoOpenFolders,
  closeFolder,
  foldersToReveal,
  layoutFolderView,
  rollUpGraph,
} from './exploreFolderGraph'
import { expandFileGraph, type ExploreEdge, type ExploreLayer, type ExploreNode } from './exploreTypes'
import { githubFileUrl, githubTreeUrl } from './exploreGithub'

function file(path: string, layer: ExploreLayer = 'lib'): ExploreNode {
  return {
    id: path,
    node_type: 'code_file',
    label: path.split('/').pop() ?? path,
    metadata: {
      file_path: path,
      symbol_name: null,
      signature: null,
      line_start: null,
      line_end: null,
      language: null,
      layer,
      content_preview: null,
      last_modified: null,
    },
  }
}

function edge(source: string, target: string): ExploreEdge {
  return { id: `${source}→${target}`, source_node_id: source, target_node_id: target, edge_type: 'imports', weight: 1 }
}

const SMALL = [
  file('apps/web/src/page.tsx', 'ui'),
  file('apps/web/src/lib/api.ts'),
  file('packages/core/src/index.ts'),
  file('packages/core/src/schema.ts'),
  file('README.ts', 'other'),
]

describe('rollUpGraph', () => {
  it('shows closed folders as boxes and sums the imports between them', () => {
    const edges = [
      edge('apps/web/src/page.tsx', 'packages/core/src/index.ts'),
      edge('apps/web/src/lib/api.ts', 'packages/core/src/schema.ts'),
      edge('packages/core/src/index.ts', 'packages/core/src/schema.ts'),
    ]
    const view = rollUpGraph(SMALL, edges, new Set())
    // apps/ and apps/web/ hold one folder each, so the box opens through to apps/web/src/.
    expect(view.boxes.map((b) => `${b.kind}:${b.label}:${b.fileCount}`).sort()).toEqual([
      'file:README.ts:1',
      'folder:apps/web/src/:2',
      'folder:packages/core/src/:2',
    ])
    // Two file imports become one edge with a count; the import inside core/src disappears.
    expect(view.edges).toEqual([
      { id: 'dir:apps/web/src→dir:packages/core/src', source: 'dir:apps/web/src', target: 'dir:packages/core/src', count: 2 },
    ])
  })

  it('opens through folders that only hold one folder', () => {
    const view = rollUpGraph(SMALL, [], new Set(['apps', 'packages']))
    // apps/web and packages/core hold one folder each, so their boxes read whole.
    expect(view.boxes.filter((b) => b.kind === 'folder').map((b) => b.label).sort()).toEqual(['core/src/', 'web/src/'])
  })

  it('shows a file as itself once every folder above it is open', () => {
    const view = rollUpGraph(SMALL, [], new Set(['apps', 'apps/web/src']))
    expect(view.boxes.some((b) => b.kind === 'file' && b.path === 'apps/web/src/page.tsx')).toBe(true)
    expect(view.boxes.some((b) => b.kind === 'folder' && b.path === 'apps/web/src/lib')).toBe(true)
  })

  it('names a folder by its dominant layer', () => {
    const nodes = [file('a/x.tsx', 'ui'), file('a/y.tsx', 'ui'), file('a/z.ts', 'lib'), file('b/w.ts')]
    const view = rollUpGraph(nodes, [], new Set())
    expect(view.boxes.find((b) => b.path === 'a')?.layer).toBe('ui')
  })
})

describe('autoOpenFolders', () => {
  it('opens a small repo all the way down to its files', () => {
    const open = autoOpenFolders(SMALL)
    const view = rollUpGraph(SMALL, [], open)
    expect(view.boxes.every((b) => b.kind === 'file')).toBe(true)
    expect(view.boxes.length).toBeLessThanOrEqual(AUTO_OPEN_TARGET)
  })

  it('keeps a 5,000-file repo near the box target, biggest folders first', () => {
    const nodes: ExploreNode[] = []
    for (let p = 0; p < 50; p++) {
      for (let f = 0; f < 100; f++) nodes.push(file(`packages/p${p}/src/sub${f % 10}/f${f}.ts`))
    }
    const started = performance.now()
    const open = autoOpenFolders(nodes)
    const view = rollUpGraph(nodes, [], open)
    expect(performance.now() - started).toBeLessThan(2000)
    // packages/ alone would be one box, so it opens to its 50 packages (hard cap), and stops there.
    expect(view.boxes.length).toBe(50)
    expect(view.boxes.length).toBeLessThanOrEqual(AUTO_OPEN_HARD_CAP)
  })
})

describe('5,000 files with their imports', () => {
  // B1 acceptance: a 5,000-file repo with ~15,000 import edges rolls up,
  // opens one folder and lays out in under two seconds per action (about 1 s
  // on a busy CI container).
  it('rolls up, opens a folder and lays out in under two seconds each', () => {
    const nodes: ExploreNode[] = []
    for (let p = 0; p < 50; p++) {
      for (let f = 0; f < 100; f++) nodes.push(file(`packages/p${p}/src/sub${f % 10}/f${f}.ts`))
    }
    const edges: ExploreEdge[] = []
    for (let i = 0; i < nodes.length; i++) {
      for (const step of [1, 37, 1013]) edges.push(edge(nodes[i].id, nodes[(i + step) % nodes.length].id))
    }
    const t0 = performance.now()
    const open = autoOpenFolders(nodes)
    const view = rollUpGraph(nodes, edges, open)
    const positions = layoutFolderView(view)
    const t1 = performance.now()
    expect(t1 - t0).toBeLessThan(2000)
    expect(positions.size).toBe(view.boxes.length)
    // Edges between packages roll up to box-to-box edges, never one per file pair.
    expect(view.edges.length).toBeGreaterThan(0)
    expect(view.edges.length).toBeLessThanOrEqual(view.boxes.length * view.boxes.length)

    // Opening one package: still one layout pass, still fast.
    const opened = new Set([...open, 'packages/p0'])
    const t2 = performance.now()
    const deeper = rollUpGraph(nodes, edges, opened)
    layoutFolderView(deeper)
    expect(performance.now() - t2).toBeLessThan(2000)
    expect(deeper.boxes.some((b) => b.path.startsWith('packages/p0/'))).toBe(true)
  })
})

describe('autoOpenFolders on a phone', () => {
  it('aims for about a dozen boxes', () => {
    const nodes: ExploreNode[] = []
    for (let d = 0; d < 6; d++) for (let f = 0; f < 30; f++) nodes.push(file(`src/d${d}/sub${f % 5}/f${f}.ts`))
    const view = rollUpGraph(nodes, [], autoOpenFolders(nodes, AUTO_OPEN_TARGET_NARROW))
    expect(view.boxes.length).toBeLessThanOrEqual(AUTO_OPEN_TARGET_NARROW)
    expect(view.boxes.length).toBeGreaterThan(3)
    const wide = rollUpGraph(nodes, [], autoOpenFolders(nodes))
    expect(wide.boxes.length).toBeGreaterThan(view.boxes.length)
  })
})

describe('reveal and close', () => {
  it('lists the folders above a file and closes a folder with everything under it', () => {
    expect(foldersToReveal('a/b/c.ts')).toEqual(['a', 'a/b'])
    expect([...closeFolder(new Set(['a', 'a/b', 'ab', 'c']), 'a')].sort()).toEqual(['ab', 'c'])
  })
})

describe('layoutFolderView', () => {
  it('places an importer left of what it imports', () => {
    const edges = [edge('apps/web/src/page.tsx', 'packages/core/src/index.ts')]
    const view = rollUpGraph(SMALL, edges, new Set())
    const pos = layoutFolderView(view)
    expect(pos.get('dir:apps/web/src')!.x).toBeLessThan(pos.get('dir:packages/core/src')!.x)
  })

  // Live data, 2026-12-02: 40 folders and 6 known imports drew one column of
  // 40 boxes that fit the canvas as a thin strip.
  it('puts boxes with no import in a canvas-shaped grid under the connected ones', () => {
    const nodes = Array.from({ length: 40 }, (_, i) => file(`pkg${String(i).padStart(2, '0')}/src/index.ts`))
    const edges = [edge('pkg00/src/index.ts', 'pkg01/src/index.ts')]
    const view = rollUpGraph(nodes, edges, new Set())
    expect(view.boxes).toHaveLength(40)
    const pos = layoutFolderView(view)
    const all = [...pos.values()]
    const width = Math.max(...all.map((p) => p.x)) - Math.min(...all.map((p) => p.x)) + 210
    const height = Math.max(...all.map((p) => p.y)) - Math.min(...all.map((p) => p.y)) + 48
    // Not a column: wider than tall, like the canvas.
    expect(width / height).toBeGreaterThan(1)
    expect(width / height).toBeLessThan(4)
    // The connected pair keeps its left-to-right order, above the grid.
    expect(view.edges).toHaveLength(1)
    const { source, target } = view.edges[0]
    const a = pos.get(source)!
    const b = pos.get(target)!
    expect(a.x).toBeLessThan(b.x)
    const loose = view.boxes.filter((x) => x.id !== source && x.id !== target).map((x) => pos.get(x.id)!)
    expect(Math.min(...loose.map((p) => p.y))).toBeGreaterThan(Math.max(a.y, b.y) + 40)
    // No two boxes overlap.
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        const overlap = Math.abs(all[i].x - all[j].x) < 200 && Math.abs(all[i].y - all[j].y) < 44
        expect(overlap).toBe(false)
      }
    }
  })

  it('falls back to a grid when everything is open', () => {
    const nodes = Array.from({ length: 450 }, (_, i) => file(`f${i}.ts`))
    const pos = layoutFolderView(rollUpGraph(nodes, [], new Set()))
    expect(pos.size).toBe(450)
  })
})

describe('expandFileGraph', () => {
  it('turns the compact graph into path-keyed nodes and import edges', () => {
    const { nodes, edges } = expandFileGraph({
      paths: ['src/a.ts', 'src/b.ts'],
      lines: [40, 0],
      edges: [0, 1, 1, 9],
      layer: ['lib', 'ui'],
    })
    expect(nodes.map((n) => [n.id, n.label, n.metadata.line_end, n.metadata.layer])).toEqual([
      ['src/a.ts', 'a.ts', 40, 'lib'],
      ['src/b.ts', 'b.ts', null, 'ui'],
    ])
    // The out-of-range pair is dropped.
    expect(edges.map((e) => e.id)).toEqual(['src/a.ts→src/b.ts'])
  })
})

describe('GitHub links', () => {
  it('links files with their lines and folders as trees, for https, ssh and owner/repo', () => {
    expect(githubFileUrl('https://github.com/acme/app', 'src/a b.ts', 10, 20)).toBe(
      'https://github.com/acme/app/blob/HEAD/src/a%20b.ts#L10-L20',
    )
    expect(githubFileUrl('git@github.com:acme/app.git', 'src/a.ts')).toBe('https://github.com/acme/app/blob/HEAD/src/a.ts')
    expect(githubTreeUrl('acme/app', 'packages/core')).toBe('https://github.com/acme/app/tree/HEAD/packages/core')
    expect(githubFileUrl('https://gitlab.com/acme/app', 'a.ts')).toBeNull()
    expect(githubFileUrl(null, 'a.ts')).toBeNull()
  })
})
