/**
 * The mistake-clusterer's prompt: do these reports describe one problem?
 * Report text is data, so it goes inside the untrusted fence.
 */
import { sanitizeForLLM } from './sanitize.ts'
import { untrustedBlock, untrustedNote } from './untrusted-fence.ts'

export interface ClusterReport {
  title?: string | null
  description?: string | null
  category?: string | null
}

export function buildClusterPrompt(reports: readonly ClusterReport[]): string {
  const lines = reports.map((r) =>
    `- [${(r.category ?? 'unknown').slice(0, 60)}] ${(r.title ?? '').slice(0, 300)}: ${(r.description ?? '').slice(0, 200)}`)
  return `You are a quality-assurance engineer reviewing a cluster of ${reports.length} bug reports to determine if they describe the same root problem.

${untrustedNote(['similar_reports'])}

Reports in this cluster:
${untrustedBlock('similar_reports', lines.join('\n'), { max: 4000, scrub: (t) => sanitizeForLLM(t).text })}

Rate the semantic coherence of this cluster and suggest how to name and summarise it.`
}
