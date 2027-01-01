/**
 * A report goes into its cluster once, and the cluster counts the reports it
 * holds. Until 2027-01-01 a distance of -2e-16 was refused by the table while
 * the count went up each hour: one cluster said 379 reports and held none.
 */
import { describe, expect, it } from 'vitest'
import { addToCluster, cosineDistance } from '../../supabase/functions/_shared/cluster-membership.ts'

const CLUSTER = 'c1'

/** The two tables, with the distance check the live one has. */
function database(opts: { severities: Record<string, string | null>; size: number; refuse?: string }) {
  const members: { report_id: string; cluster_id: string; distance: number }[] = []
  const cluster: Record<string, unknown> = { id: CLUSTER, cluster_size: opts.size, severity_distribution: {} }
  const db = {
    from: (table: string) => ({
      insert: async (row: (typeof members)[number]) => {
        if (opts.refuse) return { error: { message: opts.refuse } }
        if (!(row.distance >= 0 && row.distance <= 2)) return { error: { message: 'report_cluster_membership_distance_check' } }
        members.push(row)
        return { error: null }
      },
      select: () => ({
        eq: async (_column: string, id: string) => {
          const rows = members.filter((m) => m.cluster_id === id)
          return { data: rows.map((m) => ({ reports: { severity: opts.severities[m.report_id] } })), count: rows.length, error: null }
        },
      }),
      update: (values: Record<string, unknown>) => ({
        eq: async () => {
          expect(table).toBe('mistake_clusters')
          Object.assign(cluster, values)
          return { error: null }
        },
      }),
    }),
  }
  return { db: db as unknown as Parameters<typeof addToCluster>[0], members, cluster }
}

describe('cosineDistance', () => {
  it('never leaves 0..2, however the rounding falls', () => {
    let below = 0
    for (let n = 1; n <= 500; n++) {
      const v = Array.from({ length: 64 }, (_, i) => Math.sin(n * 97 + i * 13) / 7)
      const dot = v.reduce((sum, x) => sum + x * x, 0)
      if (1 - dot / (Math.sqrt(dot) * Math.sqrt(dot)) < 0) below++
      expect(cosineDistance(v, v)).toBeGreaterThanOrEqual(0)
      expect(cosineDistance(v, v.map((x) => -x))).toBeLessThanOrEqual(2)
    }
    // Without this the test could pass on vectors that never round below 0.
    expect(below).toBeGreaterThan(0)
  })

  it('tells near from far', () => {
    expect(cosineDistance([1, 0], [0, 1])).toBeCloseTo(1)
    expect(cosineDistance([1, 0], [1, 0.1])).toBeLessThan(0.18)
    expect(cosineDistance([0, 0], [1, 0])).toBe(1)
  })
})

describe('addToCluster', () => {
  it('counts the reports the cluster holds, so a wrong count heals itself', async () => {
    const { db, members, cluster } = database({ severities: { r1: 'medium' }, size: 379 })
    const problem = await addToCluster(db, { clusterId: CLUSTER, centroid: [1, 0], reportId: 'r1', embedding: [1, 0], distance: 0 })
    expect(problem).toBeNull()
    expect(members).toHaveLength(1)
    expect(cluster).toMatchObject({ cluster_size: 1, severity_distribution: { medium: 1 }, centroid: '[1,0]' })
  })

  it('moves the centre by the new report and sorts severities, unknown as warn', async () => {
    const { db, cluster } = database({ severities: { r1: 'high', r2: null }, size: 1 })
    await addToCluster(db, { clusterId: CLUSTER, centroid: [1, 0], reportId: 'r1', embedding: [1, 0], distance: 0 })
    await addToCluster(db, { clusterId: CLUSTER, centroid: [1, 0], reportId: 'r2', embedding: [0, 1], distance: 1 })
    expect(cluster).toMatchObject({ cluster_size: 2, severity_distribution: { high: 1, warn: 1 }, centroid: '[0.5,0.5]' })
  })

  it('changes nothing in the cluster when the report was refused, and says why', async () => {
    const { db, members, cluster } = database({ severities: {}, size: 4, refuse: 'permission denied' })
    const problem = await addToCluster(db, { clusterId: CLUSTER, centroid: [1, 0], reportId: 'r1', embedding: [0, 1], distance: 1 })
    expect(problem).toBe('permission denied')
    expect(members).toEqual([])
    expect(cluster).toEqual({ id: CLUSTER, cluster_size: 4, severity_distribution: {} })
  })
})
