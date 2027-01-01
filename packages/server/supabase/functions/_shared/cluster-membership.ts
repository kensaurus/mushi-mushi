/**
 * Puts one report into a bug cluster (mistake-clusterer).
 *
 * The membership row comes first and the cluster's numbers are read back from
 * the rows. Until 2027-01-01 the two writes ran side by side and nobody looked
 * at the answers: a report at distance -2e-16 from its own cluster was refused
 * by the table's 0..2 check, the count still went up, and the next hourly run
 * did it again (one cluster said 379 reports and held none).
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

/** Running centroid update: avg = avg + (new - avg) / n */
function updateCentroid(centroid: number[], added: number[], size: number): number[] {
  return centroid.map((v, i) => v + (added[i] - v) / size)
}

/**
 * Cosine distance (1 - cosine similarity), always within 0..2. Rounding can put
 * the distance of a vector to itself a hair below 0, which the table refuses.
 */
export function cosineDistance(a: number[], b: number[]): number {
  let dot = 0, normA = 0, normB = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    normA += a[i] * a[i]
    normB += b[i] * b[i]
  }
  if (normA === 0 || normB === 0) return 1
  return Math.min(2, Math.max(0, 1 - dot / (Math.sqrt(normA) * Math.sqrt(normB))))
}

/**
 * Returns what went wrong, or null. With an error before the row is in, nothing
 * has changed: the report is still unclustered and the next run takes it again.
 */
export async function addToCluster(
  db: SupabaseClient,
  input: { clusterId: string; centroid: number[]; reportId: string; embedding: number[]; distance: number },
): Promise<string | null> {
  const { error: insertError } = await db.from('report_cluster_membership').insert({
    report_id: input.reportId,
    cluster_id: input.clusterId,
    distance: input.distance,
  })
  if (insertError) return insertError.message

  const { data: members, count, error: readError } = await db
    .from('report_cluster_membership')
    .select('reports!inner(severity)', { count: 'exact' })
    .eq('cluster_id', input.clusterId)
  if (readError) return readError.message

  const size = Math.max(1, count ?? 0)
  const distribution: Record<string, number> = {}
  for (const member of (members ?? []) as unknown as { reports: { severity: string | null } }[]) {
    const severity = member.reports.severity ?? 'warn'
    distribution[severity] = (distribution[severity] ?? 0) + 1
  }
  const { error: updateError } = await db.from('mistake_clusters').update({
    centroid: JSON.stringify(updateCentroid(input.centroid, input.embedding, size)),
    cluster_size: size,
    severity_distribution: distribution,
    last_seen_at: new Date().toISOString(),
  }).eq('id', input.clusterId)
  return updateError?.message ?? null
}
