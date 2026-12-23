/** The dependency audit's prompt. Release notes come from the web: data in a marked block. */
import { sanitizeForLLM } from '../_shared/sanitize.ts'
import { untrustedBlock, untrustedNote } from '../_shared/untrusted-fence.ts'

export function dependencyAuditPrompt(input: {
  manifestPath: string | null
  manifestKind: string
  candidates: ReadonlyArray<{ name: string; installed: string; latest: string }>
  releaseNotes: ReadonlyArray<{ name: string; notes: string }>
}): string {
  const notes = input.releaseNotes.length
    ? `${untrustedNote(['web-results'])}\n\n${untrustedBlock('web-results', input.releaseNotes.map((n) => `${n.name}:\n${sanitizeForLLM(n.notes).text}`).join('\n\n'))}`
    : '(no excerpts available — base your judgement on the version strings only)'
  return `Manifest: ${input.manifestPath} (${input.manifestKind})\n\nDependencies (installed range → npm latest stable):\n${input.candidates.map((c) => `- ${c.name}: ${c.installed} → ${c.latest}`).join('\n')}\n\nRelease-notes excerpts (best-effort web scrape, may be empty):\n${notes}`
}
