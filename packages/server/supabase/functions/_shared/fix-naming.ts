/**
 * FILE: packages/server/supabase/functions/_shared/fix-naming.ts
 * PURPOSE: Branch names, commit messages and PR titles for fixes.
 */

import { pickShortFixBranchName, SHORT_FIX_BRANCH_PREFIX, SHORT_FIX_BRANCH_RE, shortFixBranchName } from './fix-pr-reuse.ts'

/** Conventional branch prefix regex (GitFlow-style). */
export const FIX_BRANCH_REGEX =
  /^(feature|bugfix|hotfix|refactor|chore|docs|test|ci)\/[a-z0-9][a-z0-9-]*$/

/** Branch names must include the full report id for traceability. */
export const FIX_BRANCH_MUSHI_ID_REGEX =
  /^(feature|bugfix|hotfix|refactor|chore|docs|test|ci)\/MUSHI-[a-f0-9-]+-[a-z0-9][a-z0-9-]*$/

function categoryToBranchPrefix(category?: string | null): string {
  const c = (category ?? 'bug').toLowerCase()
  if (c === 'slow') return 'bugfix'
  if (c === 'visual' || c === 'confusing') return 'bugfix'
  if (c === 'other') return 'chore'
  if (
    c === 'feature' ||
    c === 'bugfix' ||
    c === 'hotfix' ||
    c === 'refactor' ||
    c === 'chore' ||
    c === 'docs' ||
    c === 'test' ||
    c === 'ci'
  ) {
    return c
  }
  return 'bugfix'
}

function slugifyDescription(text: string, maxLen = 40): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, maxLen)
    .replace(/-+$/g, '')
  return slug.length > 0 ? slug : 'fix'
}

/**
 * A fix branch is either the short default, `mushi/fix-<6+ hex of the report
 * id>` (ADR 0075 §6), or the older `<type>/MUSHI-<reportId>-<slug>`, which
 * existing branches and saved templates still use.
 */
function isValidFixBranchName(name: string): boolean {
  return SHORT_FIX_BRANCH_RE.test(name) || FIX_BRANCH_MUSHI_ID_REGEX.test(name)
}

export function validateFixBranchName(name: string): void {
  if (!isValidFixBranchName(name)) {
    throw new Error(
      `Branch name "${name}" does not match required pattern ${SHORT_FIX_BRANCH_RE.source} or ${FIX_BRANCH_MUSHI_ID_REGEX.source}`,
    )
  }
}

/** The short default as a template: `{id6}` is the first 6 hex characters of the report id. */
export const SHORT_FIX_BRANCH_TEMPLATE = 'mushi/fix-{id6}'

export function validateFixBranchTemplate(template: string): void {
  // replaceAll: a template may repeat a token (`{shortId}-{shortId}`).
  const sample = template
    .replaceAll('{date}', '2026-06-23')
    .replaceAll('{category}', 'ui-bug')
    .replaceAll('{shortId}', 'abc12345')
    .replaceAll('{id6}', 'abc123')
    .replaceAll('{reportId}', '00000000-0000-4000-8000-000000000001')
  if (!isValidFixBranchName(sample)) {
    throw new Error(
      `fix_branch_template must compile to mushi/fix-{id6} or <type>/MUSHI-<reportId>-<slug>; got sample "${sample}"`,
    )
  }
}

export function formatFixCommitMessage(
  reason: string,
  reportId?: string,
  category?: string | null,
  trailers: readonly string[] = [],
  /** What changed and why (plan Q7): a body paragraph, wrapped at 72. */
  body?: string | null,
): string {
  // Host repos run commitlint (config-conventional): a standard type, a
  // lower-case scope and subject, a header within 100 characters. The branch
  // prefix (`bugfix/`) is not a commit type, so the type is mapped here, and
  // the report id moves to a trailer where its length and case are free.
  const type = conventionalCommitType(category)
  const head = `${type}(mushi): `
  let subject = reason.trim().replace(/\s+/g, ' ').replace(/[.。]+$/, '')
  subject = subject.charAt(0).toLowerCase() + subject.slice(1)
  const room = 72 - head.length
  if (subject.length > room) subject = subject.slice(0, room).replace(/\s+\S*$/, '') || subject.slice(0, room)
  const footer = [...trailers, ...(reportId ? [`Mushi-Report: ${reportId}`] : [])]
  const paragraph = wrapCommitBody(body ?? '')
  return [`${head}${subject}`, paragraph, footer.join('\n')].filter(Boolean).join('\n\n')
}

/** One plain paragraph wrapped at 72, capped at 12 lines; no line looks like a trailer. */
function wrapCommitBody(text: string): string {
  const words = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''
  for (const w of words) {
    if (line && line.length + 1 + w.length > 72) {
      lines.push(line)
      line = ''
    }
    line = line ? `${line} ${w}` : w.slice(0, 72)
  }
  if (line) lines.push(line)
  const kept = lines.slice(0, 12).map((l) => (/^[A-Za-z-]+: /.test(l) ? ` ${l}` : l))
  if (lines.length > 12) kept[11] = `${kept[11]!.slice(0, 70)}…`
  return kept.join('\n')
}

/** The conventional-commit type for a report category (what commitlint accepts). */
export function conventionalCommitType(category?: string | null): string {
  const c = (category ?? 'bug').toLowerCase()
  if (c === 'slow') return 'perf'
  if (c === 'feature') return 'feat'
  if (c === 'docs' || c === 'test' || c === 'ci' || c === 'refactor' || c === 'chore') return c
  if (c === 'other') return 'chore'
  return 'fix'
}

export function formatFixPrTitle(summary: string, reportId: string): string {
  const trimmed = summary.trim().slice(0, 120)
  return `fix(MUSHI-${reportId}): ${trimmed}`
}

/**
 * The branch a fix-worker fix is pushed to.
 *
 * No template (the default): `mushi/fix-<first 6 of the report id>`, longer
 * when `takenByOthers` (branches other reports in the project recorded)
 * already holds it (fix-pr-reuse.ts pickShortFixBranchName). A saved
 * template is kept as the owner wrote it. Tokens: {date}, {category},
 * {shortId} (8 characters), {id6}, {reportId}, {slug}. A template that
 * expands to `mushi/fix-{id6}` gets the same lengthening as the default.
 */
export function generateFixBranchName(
  reportId: string,
  template?: string | null,
  category?: string | null,
  descriptionSlug?: string | null,
  takenByOthers: ReadonlySet<string> = new Set(),
): string {
  const slug = slugifyDescription(descriptionSlug ?? category ?? 'fix')
  const defaultName = pickShortFixBranchName(reportId, takenByOthers)

  const effectiveTemplate = template && template.trim().length > 0 ? template.trim() : null
  if (!effectiveTemplate || effectiveTemplate === SHORT_FIX_BRANCH_TEMPLATE) {
    validateFixBranchName(defaultName)
    return defaultName
  }

  const date = new Date().toISOString().slice(0, 10)
  const categorySlug = slugifyDescription(category ?? 'fix', 20)
  const shortId = reportId.slice(0, 8)
  // replaceAll: a template may repeat a token (`{shortId}-{shortId}`).
  const fromTemplate = effectiveTemplate
    .replaceAll('{date}', date)
    .replaceAll('{category}', categorySlug)
    .replaceAll('{shortId}', shortId)
    .replaceAll('{id6}', shortFixBranchName(reportId).slice(SHORT_FIX_BRANCH_PREFIX.length))
    .replaceAll('{reportId}', reportId)
    .replaceAll('{slug}', slug)

  try {
    validateFixBranchName(fromTemplate)
    return fromTemplate
  } catch (templateErr) {
    // The stored fix_branch_template produced an invalid branch name. Fall back to the safe
    // default so the fix-worker can continue, but surface the bad template so it gets cleaned up.
    console.warn(
      `[fix-worker] fix_branch_template "${effectiveTemplate}" produced invalid branch name` +
        ` "${fromTemplate}" — falling back to default "${defaultName}".` +
        ` Template error: ${(templateErr as Error).message}`,
    )
    validateFixBranchName(defaultName)
    return defaultName
  }
}

export function generateCursorCloudBranchName(reportId: string, category?: string | null): string {
  const prefix = categoryToBranchPrefix(category)
  const name = `${prefix}/MUSHI-${reportId}-cursor-cloud`
  validateFixBranchName(name)
  return name
}
