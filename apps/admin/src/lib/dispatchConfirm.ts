import { cursorModelLabel } from './cursorModelLabel'
import { noNetwork } from './connection'
import { repoFullName } from './githubConnect'
import { humanizeApiError, type HumanizedApiError } from './humanizeApiError'
import { ALLOW_ASKED_FIXES_CHECK } from './dispatchSetupSteps'

/**
 * Copy for the report-detail "Start a fix" confirm. One click used to spend
 * LLM budget and open a PR with no pause; the MCP tools already require the
 * agent to confirm first, so the console does too.
 */

/** `owner/repo` from a GitHub URL, else the URL without its scheme. */
export function shortRepoName(repoUrl: string): string {
  return repoFullName(repoUrl) ?? repoUrl.replace(/^https?:\/\//, '').replace(/\.git$/, '')
}

function lower(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function storedCategory(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const c = (value as { category?: unknown }).category
  return typeof c === 'string' && c ? c : null
}

/**
 * Why the console must not start a fix for this report, or null. Mirrors
 * `featureRequestDispatchBlock` in packages/server/supabase/functions/_shared/report-category.ts,
 * which the dispatch route, the shared dispatch helper and fix-worker enforce:
 * a reporter's feature request (user_category 'feature' or the widget's
 * user_intent 'Feature request') needs a human re-categorization first, seen
 * as a non-'other' category that differs from what the classifier stored.
 */
export function featureRequestDispatchBlock(report: {
  user_category?: unknown
  user_intent?: unknown
  category?: string | null
  stage1_classification?: unknown
  stage2_analysis?: unknown
  category_confirmed_at?: string | null
}): string | null {
  const isFeature =
    ['feature', 'feature request', 'feature_request'].includes(lower(report.user_category)) ||
    lower(report.user_intent) === 'feature request'
  if (!isFeature) return null
  if (report.category_confirmed_at && report.category && report.category !== 'other') return null
  const classifierCategory = storedCategory(report.stage2_analysis) ?? storedCategory(report.stage1_classification)
  if (report.category && report.category !== 'other' && report.category !== classifierCategory) return null
  return 'Feature request: set its Category in triage to start a fix.'
}

export function dispatchConfirmBody(input: {
  repoUrl: string | null | undefined
  baseBranch: string | null | undefined
  /** The fix runs on Cursor: Cursor credit pays, not the LLM budget (user-walk 2026-12-07). */
  cursor?: { model: string | null | undefined; modelBy?: 'setting' | 'mushi' | 'app' } | null
}): string {
  const repo = input.repoUrl ? shortRepoName(input.repoUrl) : 'the connected repo'
  const base = input.baseBranch ? `the ${input.baseBranch} branch` : 'its default branch'
  if (input.cursor) {
    const model = cursorModelLabel(input.cursor.model)
    // Mushi Mushi draws the model when the fix starts: name no model as the one that will run
    // (2026-12-23: the dialog said "Extra high", the app's saved model, and the fixes ran on "High").
    const runs = input.cursor.modelBy === 'mushi'
      ? ` Mushi Mushi picks the model when the fix starts, by what has worked and what it costs.${model ? ` The last fix ran ${model}.` : ''}`
      : model ? ` It runs ${model}.` : ''
    return (
      `Cursor reads the code, drafts a change with the credit of the account below, and opens a draft PR on ${repo} against ${base}. ` +
      `Your app changes only when that PR is merged.${runs}`
    )
  }
  return (
    `The fix agent reads the code, drafts a change with your LLM budget, and opens a draft PR on ${repo} ` +
    `against ${base}. Your app changes only when that PR is merged.`
  )
}

/**
 * Why a fix cannot be dispatched for this report right now, or null when it
 * can. The one gate every "Start a fix" / "Retry dispatch" control uses
 * (triage bar, recommendation card, /reports row): the recommendation card
 * used to call dispatch directly, skipping the confirm and this check.
 * `busy` (a dispatch already in flight) blocks without a reason to show.
 */
/** Same words as the server's signalDispatchBlock (_shared/report-signal.ts). */
const SIGNAL_DISPATCH_REASON = 'No person reported this. Promote it to a bug first, then send a fix.'

export function dispatchBlock(input: {
  report: Parameters<typeof featureRequestDispatchBlock>[0] & { status: string; lane?: string | null }
  preflight?: { loading: boolean; ready: boolean; error?: string | null; failing: ReadonlyArray<{ label: string; key?: string }> } | null
  busy?: boolean
  /** The report's fix PR that is still open: a second paid fix of the same bug is not offered (report 9831ade8). */
  openPr?: { number: number | null } | null
}): { blocked: boolean; reason: string | null } {
  const { report, preflight, busy, openPr } = input
  if (report.status === 'fixed' || report.status === 'dismissed') {
    return { blocked: true, reason: `This report is ${report.status === 'fixed' ? 'fixed' : 'dismissed'}; reopen it to start a fix.` }
  }
  if (openPr) {
    const pr = openPr.number ? `#${openPr.number}` : 'for this report'
    return { blocked: true, reason: `A fix PR is already open (${pr}). Review it, merge it or close it before paying for another fix.` }
  }
  // A machine guess gets no fix until a person promotes it (ADR 0075 §7; the server refuses too).
  if (report.lane === 'signal') return { blocked: true, reason: SIGNAL_DISPATCH_REASON }
  const feature = featureRequestDispatchBlock(report)
  if (feature) return { blocked: true, reason: feature }
  // The setup could not be read, which does not say that it is missing. Without a network the press itself says why.
  if (preflight?.error) return noNetwork() ? { blocked: Boolean(busy), reason: null } : { blocked: true, reason: 'The fix setup could not be checked. Try again in a minute.' }
  if (preflight && !preflight.loading && !preflight.ready) {
    // The dial's "Diagnose only" (ADR 0075 §5) in its own words, never "Autofix enabled" (F29).
    const missing = preflight.failing.map((c) => (c.key === 'autofix' ? ALLOW_ASKED_FIXES_CHECK : c.label)).join(', ')
    return { blocked: true, reason: missing ? `Set up first: ${missing}.` : 'Finish the fix setup first.' }
  }
  if (busy) return { blocked: true, reason: null }
  return { blocked: false, reason: null }
}

/**
 * A failed POST /v1/admin/fixes/dispatch in plain English, through
 * humanizeApiError, with its fix action when there is one. Never shows the
 * error code (the chip used to read "AUTOFIX_DISABLED: Enable Autofix…").
 */
export function humanizeDispatchError(error: { code?: string; message?: string } | null | undefined): HumanizedApiError {
  return (
    humanizeApiError(error?.message || 'Request failed', error?.code ?? null, { action: 'queue the fix' }) ?? {
      title: 'Could not queue the fix.',
      hint: 'Try again in a moment.',
      severity: 'soft',
      raw: '',
    }
  )
}

/** One-line form of {@link humanizeDispatchError} for chips and toasts. */
export function dispatchErrorText(error: { code?: string; message?: string } | null | undefined): string {
  const h = humanizeDispatchError(error)
  return `${h.title} ${h.hint}`
}
