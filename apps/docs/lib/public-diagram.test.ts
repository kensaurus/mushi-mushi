/**
 * Public diagram page helpers: which repo a URL names (path or query, junk
 * rejected), edge geometry, and links that keep sign-ups attributable.
 */

import { describe, expect, it, vi } from 'vitest'
import {
  canvasSize,
  diagramSignupHref,
  edgePath,
  isDiagramPath,
  NODE_H,
  NODE_W,
  overviewView,
  parseRepoFromLocation,
  reportWrongDiagram,
  stepEdgePath,
  type PublicDiagram,
  type PublicDiagramNode,
} from './public-diagram'

describe('parseRepoFromLocation', () => {
  it('reads /r/<owner>/<repo> from the rewritten path', () => {
    expect(parseRepoFromLocation('/mushi-mushi/r/kensaurus/mushi-mushi', '')).toEqual({ owner: 'kensaurus', repo: 'mushi-mushi' })
    expect(parseRepoFromLocation('/mushi-mushi/r/acme/shop.js/', '')).toEqual({ owner: 'acme', repo: 'shop.js' })
  })
  it('falls back to ?repo= on the docs shell URL', () => {
    expect(parseRepoFromLocation('/mushi-mushi/docs/r', '?repo=acme/shop')).toEqual({ owner: 'acme', repo: 'shop' })
  })
  it('rejects junk and traversal', () => {
    expect(parseRepoFromLocation('/mushi-mushi/docs/r', '')).toBeNull()
    expect(parseRepoFromLocation('/mushi-mushi/docs/r', '?repo=acme')).toBeNull()
    expect(parseRepoFromLocation('/mushi-mushi/r/acme/..', '')).toBeNull()
    expect(parseRepoFromLocation('/mushi-mushi/r/-bad/x', '')).toBeNull()
    expect(parseRepoFromLocation('/mushi-mushi/r/a%2Fb/x', '')).toBeNull()
  })
})

describe('isDiagramPath', () => {
  it('recognises published-diagram URLs the 404 page should render', () => {
    expect(isDiagramPath('/mushi-mushi/r/acme/shop')).toBe(true)
    expect(isDiagramPath('/mushi-mushi/r/vercel/next.js/')).toBe(true)
  })
  it('leaves every other missing page as a 404', () => {
    expect(isDiagramPath('/mushi-mushi/docs/quickstart/nope')).toBe(false)
    expect(isDiagramPath('/mushi-mushi/r/acme')).toBe(false)
    expect(isDiagramPath('/mushi-mushi/r/acme/shop/extra')).toBe(false)
    expect(isDiagramPath('/mushi-mushi/r/-bad/x')).toBe(false)
  })
})

describe('edgePath', () => {
  const node = (x: number, y: number): PublicDiagramNode => ({ id: `${x}`, label: '', group: '', path: null, description: '', x, y })
  it('runs from the right of the caller to the left of the callee', () => {
    expect(edgePath(node(0, 0), node(400, 100))).toBe(`M ${NODE_W} ${NODE_H / 2} C 310 32, 310 132, 400 132`)
  })
  it('loops out to the right within one column', () => {
    expect(edgePath(node(0, 0), node(0, 100))).toMatch(/^M 220 32 C 268 32, 268 132, 220 132$/)
  })
})

describe('canvasSize', () => {
  it('covers every group and node with a margin', () => {
    expect(canvasSize({ groups: [{ id: 'g', label: '', x: 0, y: 0, w: 252, h: 300 }], nodes: [] })).toEqual({ width: 284, height: 332 })
  })
})

describe('links', () => {
  it('tags the sign-up with the page and repo', () => {
    expect(diagramSignupHref('acme', 'shop')).toBe('https://kensaur.us/mushi-mushi/admin/signup?src=diagram%3Aacme%2Fshop')
  })
})

describe('reportWrongDiagram', () => {
  const target = { owner: 'acme', repo: 'shop', sha: 'a'.repeat(40), nodePath: 'apps/web', nodeLabel: 'Web UI' }

  it("files it in Mushi's own queue when the SDK is loaded, with repo, commit and part", () => {
    const setMetadata = vi.fn()
    const report = vi.fn()
    expect(reportWrongDiagram(target, { setMetadata, report })).toEqual({ via: 'sdk' })
    expect(setMetadata).toHaveBeenCalledWith('public_diagram', {
      repo: 'acme/shop',
      sha: 'a'.repeat(40),
      node_path: 'apps/web',
      node_label: 'Web UI',
      page: 'https://kensaur.us/mushi-mushi/r/acme/shop',
    })
    expect(report).toHaveBeenCalledWith({ category: 'other' })
  })

  it('falls back to a private email, never a public issue', () => {
    const out = reportWrongDiagram(target, null)
    expect(out.via).toBe('email')
    const href = out.via === 'email' ? out.href : ''
    expect(href).toMatch(/^mailto:kensaurus@gmail\.com\?subject=/)
    expect(href).not.toContain('github.com')
    const decoded = decodeURIComponent(href)
    expect(decoded).toContain('Wrong or unwanted diagram: acme/shop')
    expect(decoded).toContain(`Commit: ${'a'.repeat(40)}`)
    expect(decoded).toContain('Part: Web UI (apps/web)')
  })

  it('leaves the part line out when no part is selected', () => {
    const out = reportWrongDiagram({ owner: 'a', repo: 'b', sha: 'c'.repeat(40) }, null)
    expect(out.via === 'email' && decodeURIComponent(out.href)).not.toContain('Part:')
  })
})

describe('version 2 overview', () => {
  const D: PublicDiagram = {
    owner: 'acme',
    repo: 'shop',
    sha: 'abc1234',
    generated_at: '2026-12-02T00:00:00Z',
    groups: [
      { id: 'web', label: 'Web app', x: 0, y: 0, w: 252, h: 200 },
      { id: 'api', label: 'API', x: 324, y: 0, w: 252, h: 120 },
    ],
    nodes: [
      { id: 'page', label: 'Page', group: 'web', path: 'apps/web', description: '', x: 16, y: 52 },
      { id: 'form', label: 'Form', group: 'web', path: null, description: '', x: 16, y: 136 },
      { id: 'route', label: 'Route', group: 'api', path: 'apps/api', description: '', x: 340, y: 52 },
    ],
    edges: [
      { from: 'page', to: 'form', label: 'renders' },
      { from: 'page', to: 'route', label: 'calls' },
    ],
    overview: {
      v: 2,
      boxes: [
        { id: 'web', x: 0, y: 0, w: 220, h: 64, nodes: 2 },
        { id: 'api', x: 316, y: 0, w: 220, h: 64, nodes: 1 },
      ],
      edges: [{ from: 'web', to: 'api', count: 1 }],
      detail: [
        { group: 'web', w: 512, h: 64, nodes: [{ id: 'page', x: 0, y: 0 }, { id: 'form', x: 292, y: 0 }] },
        { group: 'api', w: 220, h: 64, nodes: [{ id: 'route', x: 0, y: 0 }] },
      ],
    },
  }

  it('draws orthogonal edges, like the server', () => {
    expect(stepEdgePath({ x: 0, y: 0, w: 220, h: 64 }, { x: 316, y: 88, w: 220, h: 64 })).toBe('M 220 32 H 268 V 120 H 316')
  })

  it('opens on the group boxes and their connections', () => {
    const v = overviewView(D, null)
    expect(v?.kind).toBe('overview')
    if (v?.kind !== 'overview') return
    expect(v.boxes.map((b) => [b.label, b.parts])).toEqual([['Web app', 2], ['API', 1]])
    expect(v.edges).toEqual([{ path: 'M 220 32 H 268 V 32 H 316', title: 'Web app → API (1 connection)', count: 1 }])
  })

  it('shows one group\'s parts at their own positions, with only the calls inside it', () => {
    const v = overviewView(D, 'web')
    expect(v?.kind).toBe('group')
    if (v?.kind !== 'group') return
    expect(v.nodes.map((n) => [n.id, n.x, n.y])).toEqual([['page', 0, 0], ['form', 292, 0]])
    expect(v.edges.map((e) => `${e.from}>${e.to}`)).toEqual(['page>form'])
  })

  it('is null for a version 1 diagram, which stays one picture', () => {
    const { overview: _overview, ...v1 } = D
    expect(overviewView(v1, null)).toBeNull()
  })
})
