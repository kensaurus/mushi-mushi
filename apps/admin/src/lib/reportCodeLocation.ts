/**
 * FILE: apps/admin/src/lib/reportCodeLocation.ts
 * PURPOSE: Does a report point at code a fix agent could change? (BL-061)
 *
 * Web-vital and native-crash reports often carry no first-party stack frame,
 * no file and no failed request. A dispatched agent then has nothing to edit
 * and the review gate refuses its comment-only patch (6 of 8 dispatches on
 * 2026-10-16). The report page uses this to lead with "Not a code bug" and
 * keep "Dispatch anyway" as the second choice.
 *
 * True when any of these hold:
 *   - a console error/warn stack has a first-party frame: V8 frames through
 *     parseStackFrames (the parser CodeFramePanel renders), or Safari/Firefox
 *     `fn@file:line:col` frames. A stack with only a message line, `(?)`
 *     frames or JVM frames without columns does not count;
 *   - Sentry ingest stored an in-app source path (`custom_metadata.sentryFrames`,
 *     which skips `in_app: false` frames; `_shared/sentry-frames.ts`);
 *   - the classifier named a file: a path token with a `/` and a code
 *     extension in the component. A prose component name does not count;
 *   - or a folder three levels deep (`supabase/functions/delete-account`):
 *     the report page showed "Likely in <that folder>" right beside "no file
 *     to change" (journey walk, 2026-11-28). A one-slash route name
 *     (`app/words`) still does not count;
 *   - a captured request failed (status >= 400, or an error);
 *   - a check named the file (`custom_metadata.file`), or the report's page
 *     is a source file (`app/words/page.tsx`, a code-audit finding's page);
 *   - the description names `file.ext:line` (e.g. "Page: app/x.tsx:42");
 *   - or a fix attempt already changed files;
 *   - or the report names a page and says what to change: a `Fix:` line in
 *     the description plus a route (`/team?view=members`) in the component,
 *     the `Page:` block or the report's URL. A UX scorecard cause reads like
 *     that, and an agent can find the page from the route.
 * Live walk 2026-12-01: "no stack trace or file to change" showed on reports
 * that named file:line and on one an agent had already changed files for.
 * Live walk 2026-12-04 (P4): it showed on a scorecard cause that named the
 * page and the fix.
 * Owner's live walk 2026-12-09 (F16, F16b, F6): it showed on a dependency
 * advisory (the change is package.json and the lockfile), on a report whose
 * agent had already opened a PR, and on a person's report with a screenshot.
 * So it is also true when:
 *   - the report is a dependency advisory or a dependency scan finding;
 *   - any fix attempt opened a pull request (an agent acted on it);
 *   - a person reported it with a screenshot or the steps to reproduce it:
 *     an agent finds the page from what they saw, as from a scorecard route.
 * Bugs list review 2026-12-28: it showed on library updates, whose change is the version in
 * package.json. So also when a check's finding brings its own change: a library update, a config
 * check or an AI scan that names its file, a security check with a drafted migration. A security
 * check without a draft still has nothing for an agent: a person must decide what to write.
 */

import type { ReportDetail } from '../components/report-detail/types'
import { reportSourceKind } from './reportSourceKind'

export interface ParsedStackFrame {
  fn?: string
  file: string
  line: number
  col: number
  raw: string
}

/**
 * Parse V8-style stack frames from a stack string.
 * Handles both "at FnName (file.ts:10:5)" and "at file.ts:10:5" forms.
 * Skips dependency, bundler and Mushi SDK frames, that is every file path containing
 * "node_modules", "webpack:" or "mushi-mushi" (which covers @mushi-mushi/*).
 */
export function parseStackFrames(stack: string): ParsedStackFrame[] {
  const frames: ParsedStackFrame[] = []
  // e.g. "    at SomeFunction (src/foo.ts:10:5)" or "    at src/foo.ts:10:5"
  const V8_FRAME = /^\s+at\s+(?:(.+?)\s+\((.+):(\d+):(\d+)\)|(.+):(\d+):(\d+))\s*$/

  for (const line of stack.split('\n')) {
    const m = line.match(V8_FRAME)
    if (!m) continue

    const [, fn, file1, lineNum1, col1, file2, lineNum2, col2] = m
    const file = file1 ?? file2 ?? ''
    const lineN = parseInt(lineNum1 ?? lineNum2 ?? '0', 10)
    const colN = parseInt(col1 ?? col2 ?? '0', 10)

    // Skip internal / bundler frames.
    if (file.includes('node_modules') || file.includes('webpack:') || file.includes('mushi-mushi')) continue

    frames.push({ fn: fn?.trim() || undefined, file, line: lineN, col: colN, raw: line.trim() })
    if (frames.length >= 10) break // cap at 10 frames
  }
  return frames
}

/** Safari/JSC and Firefox frames: `fn@https://host/x.js:12:34`, `global code@…`. */
const AT_SIGN_FRAME = /^(.*?)@(.+):(\d+):(\d+)\s*$/

function stackHasFirstPartyFrame(stack: string): boolean {
  if (parseStackFrames(stack).length > 0) return true
  return stack.split('\n').some((line) => {
    const file = AT_SIGN_FRAME.exec(line.trim())?.[2]
    return !!file && !file.includes('node_modules') && !file.includes('webpack:') && !file.includes('mushi-mushi')
  })
}

/** A path token like `features/chat/chat-input.tsx`: a folder and a code extension. */
const FILE_PATH_RE = /[\w@.-]+\/[\w@./-]*\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|rb|go|rs|java|kt|kts|swift|dart|php|cs|ex|exs|scala)\b/i

/** A repo folder at least three segments deep, as one token: `supabase/functions/delete-account`. A date (`11/28/2026`) is not one. */
const FOLDER_PATH_RE = /(?:^|[\s`'"(])[A-Za-z_@.][\w@.-]*\/[\w@.-]+\/[\w@./-]+/

function namesFile(value: unknown): boolean {
  return typeof value === 'string' && (FILE_PATH_RE.test(value) || FOLDER_PATH_RE.test(value))
}

type CodeLocationSource = Pick<
  ReportDetail,
  'console_logs' | 'network_logs' | 'component' | 'stage1_classification' | 'stage2_analysis' | 'custom_metadata'
> &
  Partial<Pick<ReportDetail, 'description' | 'environment' | 'fix_attempts' | 'source' | 'screenshot_url' | 'reproduction_steps'>>

/** Dependency findings: the fix is the upgrade the report names, in the manifest and its lockfile. */
const DEPENDENCY_SOURCES: ReadonlySet<string> = new Set(['security_advisory', 'security_scan', 'library_modernizer'])

/** The file or the drafted migration a check stored with its finding (the server's nativeConfigPath, scanFlaggedPath, reportForSecFinding). */
function checkBroughtChange(report: CodeLocationSource): boolean {
  const env = report.environment as { configPath?: unknown; aiScan?: { file?: unknown } | null; securityCheck?: { migration?: unknown } | null } | null | undefined
  switch (report.source) {
    case 'native_config':
      return str(env?.configPath) !== null
    case 'ai_scan':
      return str(env?.aiScan?.file) !== null
    case 'security_check':
      return str(env?.securityCheck?.migration) !== null
    default:
      return false
  }
}

function nonEmptyList(v: unknown): boolean {
  return Array.isArray(v) && v.some((x) => typeof x === 'string' ? x.trim().length > 0 : x != null)
}

/** A person's report that shows what they saw or how to get there: a screenshot, or the steps. */
function personShowedIt(report: CodeLocationSource): boolean {
  if (reportSourceKind(report) !== 'user') return false
  if (str(report.screenshot_url)) return true
  const stage2 = report.stage2_analysis as { reproductionSteps?: unknown } | null | undefined
  return nonEmptyList(report.reproduction_steps) || nonEmptyList(stage2?.reproductionSteps)
}

/** A source path with a line: `app/x.tsx:42`. The `:line` keeps an ordinary URL out. */
const FILE_LINE_RE = /(?:^|[\s`'"(])[\w@.()[\]-]*(?:\/[\w@.()[\]-]+)*\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|rb|go|rs|java|kt|kts|swift|dart|php|cs|ex|exs|scala):\d+/i

/** A bare source path as the page (no scheme, no leading slash): `app/words/page.tsx`. */
const SOURCE_PAGE_RE = /^(?![a-z][\w+.-]*:)[\w@.()[\]-]+(?:\/[\w@.()[\]-]+)*\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|rb|go|rs|java|kt|kts|swift|dart|php|cs|ex|exs|scala)$/i

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

export function reportHasCodeLocation(report: CodeLocationSource): boolean {
  if (report.source && DEPENDENCY_SOURCES.has(report.source)) return true
  if (checkBroughtChange(report)) return true
  // An agent already opened a PR for it: it found something to change.
  if ((report.fix_attempts ?? []).some((a) => Boolean(a.pr_url))) return true
  const stackHasFrame = (report.console_logs ?? []).some(
    (l) => (l.level === 'error' || l.level === 'warn') && !!l.stack && stackHasFirstPartyFrame(l.stack),
  )
  if (stackHasFrame) return true

  const sentryFrames = report.custom_metadata?.sentryFrames
  if (Array.isArray(sentryFrames) && sentryFrames.some((p) => typeof p === 'string' && p.length > 0)) return true

  if (
    namesFile(report.component) ||
    namesFile(report.stage1_classification?.component) ||
    namesFile(report.stage2_analysis?.component)
  ) {
    return true
  }

  if ((report.network_logs ?? []).some((n) => n.status >= 400 || !!n.error)) return true

  // A check that named its file, or a page that is a source file.
  if (str(report.custom_metadata?.file)) return true
  const env = report.environment as { url?: unknown; route?: unknown } | null | undefined
  const page = str(env?.url) ?? str(env?.route)
  if (page && SOURCE_PAGE_RE.test(page)) return true

  if (report.description && FILE_LINE_RE.test(report.description)) return true
  // A code-audit description's "Page: app/x.tsx" line.
  const pageLine = report.description ? /(?:^|\n)\s*Page:\s*(\S+)/i.exec(report.description)?.[1] : null
  if (pageLine && SOURCE_PAGE_RE.test(pageLine.replace(/[.,;]+$/, ''))) return true

  // An agent already changed files for it: there was code to change.
  if ((report.fix_attempts ?? []).some((a) => (a.files_changed?.length ?? 0) > 0)) return true

  if (namesPageAndFix(report.description, report.component, page)) return true
  return personShowedIt(report)
}

/** A `Fix:` line with a few words of what to change. */
const FIX_LINE_RE = /(?:^|\n)[ \t]*(?:Fix|How to fix|Suggested fix)[ \t]*:[ \t]*(\S+(?:[ \t]+\S+){2,})/i
/** An app route as a token: `/team`, `/settings/billing?tab=x`. A bare `/` is not a page. */
const ROUTE_RE = /(?:^|[\s(`'"])\/[A-Za-z][\w\-./]*(?:\?[\w=&%\-.]*)?/

/** The description says what to change, and the report names the page it is on. */
function namesPageAndFix(description: string | null | undefined, component: string | null | undefined, page: string | null): boolean {
  if (!description || !FIX_LINE_RE.test(description)) return false
  if (component && ROUTE_RE.test(` ${component}`)) return true
  if (page) return true
  // The `Page:` block of a scorecard cause: "- Team members (/team?view=members), …"
  const pageBlock = /(?:^|\n)[ \t]*Pages?:[ \t]*([\s\S]*?)(?:\n[ \t]*\n|$)/i.exec(description)?.[1] ?? ''
  return ROUTE_RE.test(pageBlock) || /https?:\/\/\S+/i.test(pageBlock)
}

/** The one sentence the report page shows when the answer is no. */
export const NO_CODE_LOCATION_REASON =
  "This report has no stack trace or file to change, so a fix agent usually can't act on it."
