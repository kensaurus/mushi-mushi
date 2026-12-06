/**
 * FILE: packages/server/src/__tests__/knowledge-graph-regression.test.ts
 * PURPOSE: detectRegression (_shared/knowledge-graph.ts) treats a match with a resolved or
 *          verified report as a regression, not only a 'fixed' one, and writes the declared
 *          `regression_of` edge from the new report's group to the fixed report's group, once.
 */
import { describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/age-graph.ts', () => ({ mirrorNodeToAge: () => {}, mirrorEdgeToAge: () => {} }))
vi.mock('../../supabase/functions/_shared/embeddings.ts', () => ({ createEmbedding: async () => [0.1, 0.2] }))

const { detectRegression } = await import('../../supabase/functions/_shared/knowledge-graph.ts')

const P = 'p1'

function dbWith(oldStatus: string) {
  return makeFakeDb(
    {
      reports: [
        { id: 'old', project_id: P, status: oldStatus, report_group_id: 'g-old' },
        { id: 'new', project_id: P, status: 'new', report_group_id: 'g-new', regressed_at: null },
      ],
      graph_nodes: [],
      graph_edges: [],
    },
    {
      autoId: true,
      rpc: (fn) => (fn === 'match_report_embeddings' ? [{ report_id: 'new' }, { report_id: 'old' }] : null),
    },
  )
}

describe('detectRegression', () => {
  for (const status of ['fixed', 'resolved', 'verified']) {
    it(`a match with a ${status} report is a regression`, async () => {
      const db = dbWith(status)
      const out = await detectRegression(db as never, P, 'new', 'text', 'g-new')
      expect(out).toEqual({ isRegression: true, originalGroupId: 'g-old', originalReportId: 'old' })
      expect(db.table('reports').find((r) => r.id === 'new')?.regressed_at).toBeTruthy()
    })
  }

  it('an open match is not a regression and writes no edge', async () => {
    const db = dbWith('classified')
    expect(await detectRegression(db as never, P, 'new', 'text', 'g-new')).toEqual({ isRegression: false })
    expect(db.table('graph_edges')).toHaveLength(0)
  })

  it('writes one regression_of edge from the new group to the fixed group, even when run twice', async () => {
    const db = dbWith('verified')
    await detectRegression(db as never, P, 'new', 'text', 'g-new')
    await detectRegression(db as never, P, 'new', 'text', 'g-new')
    const nodes = db.table('graph_nodes')
    const idOf = (label: string) => nodes.find((n) => n.node_type === 'report_group' && n.label === label)?.id
    const edges = db.table('graph_edges').filter((e) => e.edge_type === 'regression_of')
    expect(edges).toHaveLength(1)
    expect(edges[0]).toMatchObject({ project_id: P, source_node_id: idOf('g-new'), target_node_id: idOf('g-old') })
  })
})
