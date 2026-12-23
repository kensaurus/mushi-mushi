/**
 * What every lesson view is written from. The reports, and the cluster's name and summary a
 * model wrote from them, are data in a marked block; the task follows it.
 */
import { sanitizeForLLM } from '../_shared/sanitize.ts'
import { untrustedBlock, untrustedNote } from '../_shared/untrusted-fence.ts'

/** One text at a time, never the joined list: what one entry opens must not swallow the entries after it. */
const clean = (text: unknown) => sanitizeForLLM(String(text ?? '')).text

interface LessonReport {
  title?: string | null
  description?: string | null
  category?: string | null
  severity?: string | null
}

export function lessonContext(cluster: { name: string; summary?: string | null; severity: unknown }, reports: readonly LessonReport[]): string {
  const lines = reports.map((r) => `- [${r.severity}/${r.category}] ${clean(r.title)}: ${clean((r.description ?? '').slice(0, 300))}`)
  const data = `Cluster name: ${clean(cluster.name)}
Cluster summary: ${clean(cluster.summary ?? 'No summary available')}
Severity: ${cluster.severity}
Sample reports:
${lines.join('\n') || '(none available)'}`
  return `${untrustedNote(['similar_reports'])}

${untrustedBlock('similar_reports', data)}`
}
