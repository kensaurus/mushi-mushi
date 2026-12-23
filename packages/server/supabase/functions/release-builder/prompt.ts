/** The changelog prompts. What the fixed reports say is data in a marked block. */
import { sanitizeForLLM } from '../_shared/sanitize.ts'
import { untrustedBlock, untrustedNote } from '../_shared/untrusted-fence.ts'

/** One line per fixed report. Cleaned by itself: what one report opens must not swallow the lines after it. */
export function releaseReportLine(r: { severity: unknown; text: string; by: string }): string {
  return `- [${r.severity}] ${sanitizeForLLM(r.text).text} (reported by ${r.by})`
}

/** A line has at most a summary and a name; a release of a few hundred reports still fits. */
const REPORTS_MAX = 100_000

const fixedReports = (reportSummaries: string, none: string) =>
  untrustedBlock('bug_report', reportSummaries || none, { max: REPORTS_MAX })

export function releaseNotesPrompt(version: string, reportSummaries: string): string {
  return `You are writing a user-facing changelog for software version ${version}.

${untrustedNote(['bug_report'])}

Fixed reports in this version:
${fixedReports(reportSummaries, '(no reports in this window)')}

Write a markdown changelog body that:
1. Starts with a short summary paragraph (2-3 sentences about the overall release theme)
2. Has a "## Bug fixes" section listing each fixed report in plain language with the reporter credited by name
   Format each line as: "- Fixed [brief description]. Thanks [name]." Write a REPORTER_<n> name exactly as given.
3. If there are no reports, write a brief "No changes tracked for this release." note

Keep it warm, human, and specific. Avoid developer jargon. Max 400 words.`
}

export function releaseNotesFallbackPrompt(version: string, reportSummaries: string): string {
  return `Write a markdown changelog for version ${version} with the fixed reports below.

${untrustedNote(['bug_report'])}

${fixedReports(reportSummaries, '(none)')}`
}
