/**
 * Diagram v2 in the console (2026-12-02): an overview of group boxes with
 * summed connections, a drill-down per group, and one accent on the group
 * with the most open bug reports (from the overlay, never the stored graph).
 */
import { describe, expect, it } from 'vitest'
import {
  groupDetailToFlow,
  hottestGroup,
  overviewToFlow,
  type DiagramGraph,
  type DiagramOverlayResponse,
} from './repoUnderstanding'

const GRAPH: DiagramGraph = {
  groups: [
    { id: 'web', label: 'Web app', x: 0, y: 0, w: 252, h: 200 },
    { id: 'api', label: 'API', x: 324, y: 0, w: 252, h: 200 },
  ],
  nodes: [
    { id: 'page', label: 'Page', group: 'web', path: 'apps/web', description: '', x: 16, y: 52 },
    { id: 'form', label: 'Form', group: 'web', path: null, description: '', x: 16, y: 136 },
    { id: 'route', label: 'Route', group: 'api', path: 'apps/api', description: '', x: 340, y: 52 },
  ],
  edges: [
    { from: 'page', to: 'form', label: 'renders' },
    { from: 'page', to: 'route', label: 'calls' },
    { from: 'form', to: 'route', label: 'posts' },
  ],
  overview: {
    v: 2,
    boxes: [
      { id: 'web', x: 0, y: 0, w: 220, h: 64, nodes: 2 },
      { id: 'api', x: 316, y: 0, w: 220, h: 64, nodes: 1 },
    ],
    edges: [{ from: 'web', to: 'api', count: 2 }],
    detail: [
      { group: 'web', w: 512, h: 64, nodes: [{ id: 'page', x: 0, y: 0 }, { id: 'form', x: 292, y: 0 }] },
      { group: 'api', w: 220, h: 64, nodes: [{ id: 'route', x: 0, y: 0 }] },
    ],
  },
}

function overlay(counts: Record<string, number>): DiagramOverlayResponse {
  return {
    diagram_id: 'd',
    nodes: Object.fromEntries(
      Object.entries(counts).map(([id, n]) => [id, { report_count: n, finding_count: 0, reports: [], findings: [] }]),
    ),
    unplaced: { reports: 0, findings: 0 },
    frames_matched: true,
    considered: { reports: 0, findings: 0, findings_days: 30 },
  }
}

describe('overviewToFlow', () => {
  it('draws one box per group and the summed calls between groups as step edges', () => {
    const { nodes, edges } = overviewToFlow(GRAPH)
    expect(nodes.map((n) => [n.id, n.data.label, n.data.parts])).toEqual([
      ['group:web', 'Web app', 2],
      ['group:api', 'API', 1],
    ])
    expect(edges).toHaveLength(1)
    expect(edges[0]).toMatchObject({ source: 'group:web', target: 'group:api', type: 'step', label: '2' })
  })

  it('marks only the group with the most open reports', () => {
    const { nodes } = overviewToFlow(GRAPH, overlay({ page: 1, form: 2, route: 1 }))
    expect(nodes.filter((n) => n.data.accent).map((n) => n.id)).toEqual(['group:web'])
    expect(nodes.find((n) => n.id === 'group:web')!.data.reportCount).toBe(3)
    expect(hottestGroup(GRAPH, overlay({}))).toBeNull()
  })

  it('is empty for a version 1 diagram', () => {
    const { overview: _overview, ...v1 } = GRAPH
    expect(overviewToFlow(v1)).toEqual({ nodes: [], edges: [] })
  })
})

describe('groupDetailToFlow', () => {
  it('shows only the group\'s parts at their own positions, and sums the calls that leave it', () => {
    const { nodes, edges, external } = groupDetailToFlow(GRAPH, 'web', 'form')
    expect(nodes.map((n) => [n.id, n.position.x])).toEqual([['page', 0], ['form', 292]])
    expect(nodes.find((n) => n.id === 'form')!.data.selected).toBe(true)
    expect(edges.map((e) => e.id)).toEqual(['page->form'])
    expect(edges[0].type).toBe('step')
    expect(external).toEqual([{ group: 'api', label: 'API', count: 2 }])
  })

  it('is empty for a group the diagram does not have', () => {
    expect(groupDetailToFlow(GRAPH, 'nope', null).nodes).toEqual([])
  })
})
