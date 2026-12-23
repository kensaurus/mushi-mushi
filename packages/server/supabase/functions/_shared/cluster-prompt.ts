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

/** One text at a time, never the joined list: what one report opens must not swallow the reports after it. */
const clean = (text: string | null | undefined, max: number) => sanitizeForLLM((text ?? '').slice(0, max)).text

export function buildClusterPrompt(reports: readonly ClusterReport[]): string {
  const lines = reports.map((r) =>
    `- [${clean(r.category ?? 'unknown', 60)}] ${clean(r.title, 300)}: ${clean(r.description, 200)}`)
  return `You are a quality-assurance engineer reviewing a cluster of ${reports.length} bug reports to determine if they describe the same root problem.

${untrustedNote(['similar_reports'])}

Reports in this cluster:
${untrustedBlock('similar_reports', lines.join('\n'), { max: 4000 })}

Rate the semantic coherence of this cluster and suggest how to name and summarise it.`
}
