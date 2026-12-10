/**
 * FILE: packages/server/supabase/functions/_shared/acceptance-check.ts
 * PURPOSE: An acceptance check made from a report at triage (delegated decision D20, as changed by
 *          the owner's reviewer on 2026-12-09). The report's acceptance criteria become a QA story
 *          the cloud runner can run against the app's own address. It counts for E4 (ADR 0139)
 *          only when its first result, before the fix went live, was a failure, and it passed
 *          after (assessment.ts baselineFalsifies). A check that passed first proves nothing.
 *
 *   - Criteria: the reporter's own "Acceptance:" (or "Acceptance criteria:", "Done when:",
 *     "受け入れ条件:") list in the description. For the console's explicit action only, Stage 1's
 *     "expected" sentence stands in when the reporter wrote none.
 *   - Address: the app's address a person set (Settings, crawler_base_url; else the monitor
 *     address). Only the page path comes from the report, and only when the report's page is on
 *     that same host, so report text can never point the runner at another site.
 *   - The first result is stamped on the story by a database trigger (migration
 *     20261216123700): the first passed or failed run from a cloud runner after the script last
 *     changed. error and timeout are not results.
 *
 * Pure: no Deno, database or npm imports beyond the firecrawl sanitizer, so vitest imports it.
 */

import { usableFirecrawlScript } from './firecrawl-script.ts'
import { cloudTarget } from './qa-story-script.ts'

/** At most this many criteria are kept (the story prompt and the console list). */
export const ACCEPTANCE_CRITERIA_MAX = 8
const CRITERION_MAX = 300
/** Acceptance checks a project may make in 24 hours, from the console and from triage together. */
export const ACCEPTANCE_DAILY_MAX = 10
/** A daily run while the report is open: enough to see a deploy, cheap enough to leave on. */
export const ACCEPTANCE_SCHEDULE_CRON = '0 6 * * *'

export const ACCEPTANCE_MODES = ['off', 'review', 'auto'] as const
export type AcceptanceMode = (typeof ACCEPTANCE_MODES)[number]
export const isAcceptanceMode = (v: unknown): v is AcceptanceMode => typeof v === 'string' && (ACCEPTANCE_MODES as readonly string[]).includes(v)

const HEADING = /(?:^|[\s.(])(?:acceptance(?:\s+criteria)?|done\s+when|受け入れ(?:条件|基準))\s*[:：]\s*/i
const BULLET = /^\s*(?:[-*•・]|\d+[.)])\s+/

/**
 * The reporter's acceptance criteria: the text after the first "Acceptance:" heading up to a blank
 * line, one per bullet line, else one per ";". Empty when the reporter wrote none.
 */
export function acceptanceCriteriaFrom(description: string | null | undefined): string[] {
  if (typeof description !== 'string' || !description.trim()) return []
  const m = HEADING.exec(description)
  if (!m) return []
  const rest = description.slice(m.index + m[0].length).split(/\n\s*\n/)[0] ?? ''
  const lines = rest.split('\n').map((l) => l.trim()).filter(Boolean)
  const parts = lines.length > 1 && lines.slice(1).every((l) => BULLET.test(l)) ? lines : rest.split(/[;；]|\n/)
  const out: string[] = []
  for (const raw of parts) {
    const t = raw.replace(BULLET, '').trim().replace(/[.。]$/, '').trim()
    if (t.length < 3) continue
    out.push(t.length > CRITERION_MAX ? `${t.slice(0, CRITERION_MAX)}…` : t)
    if (out.length >= ACCEPTANCE_CRITERIA_MAX) break
  }
  return out
}

export interface CriteriaSource {
  criteria: string[]
  /** reporter: the report's own list. expected: Stage 1's "expected" sentence (the console action only). */
  from: 'reporter' | 'expected'
}

/** The criteria a check is made from; null when there is nothing to check. */
export function criteriaForCheck(
  report: { description?: string | null; stage1_classification?: unknown },
  opts: { allowExpected: boolean },
): CriteriaSource | null {
  const own = acceptanceCriteriaFrom(report.description)
  if (own.length > 0) return { criteria: own, from: 'reporter' }
  if (!opts.allowExpected) return null
  const expected = (report.stage1_classification as { expected?: unknown } | null | undefined)?.expected
  if (typeof expected !== 'string') return null
  const t = expected.trim()
  if (t.length < 3 || t.toLowerCase() === 'unknown') return null
  return { criteria: [t.length > CRITERION_MAX ? `${t.slice(0, CRITERION_MAX)}…` : t], from: 'expected' }
}

/**
 * Where the check runs: the app's own address, with the report's page path when that page is on
 * the same host. Null when the app has no public address set (the cloud runner has nowhere to go).
 */
export function acceptanceTarget(siteAddress: string | null | undefined, reportPageUrl: string | null | undefined): string | null {
  if (!siteAddress) return null
  let path: string | null = null
  try {
    const base = new URL(siteAddress)
    const page = reportPageUrl ? new URL(reportPageUrl) : null
    if (page && page.hostname.toLowerCase() === base.hostname.toLowerCase() && page.pathname && page.pathname !== '/') path = page.pathname
  } catch {
    // A bad address: cloudTarget returns null for the base, and a bad page URL only loses the path.
  }
  return cloudTarget([siteAddress], path ? [{ id: 'report-page', path }] : [])
}

export interface AcceptanceStoryInput {
  projectId: string
  reportId: string
  summary: string | null | undefined
  criteria: string[]
  /** The model's Firecrawl YAML. */
  firecrawlActions: string | null | undefined
  targetUrl: string
  /** approved: made by a person in the console, or triage in `auto`; pending_review: triage in `review`. */
  approvalStatus: 'approved' | 'pending_review'
  automationMode: 'auto' | 'review' | 'approve'
  generationModel: string
  /** The person who asked for it on the bug page; null when triage made it (it then needs an approval to count). */
  approvedBy: string | null
  /** When they asked (ISO). */
  approvedAt: string | null
}

const PERSON_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The qa_stories row, or null when the model's actions cannot run in the cloud. */
export function acceptanceStoryRow(input: AcceptanceStoryInput): Record<string, unknown> | null {
  const script = usableFirecrawlScript(input.firecrawlActions)
  if (!script) return null
  const spec = JSON.parse(script) as { assertContains?: unknown[]; mustNotContain?: unknown[] }
  // A check with nothing to look for always passes: it could never fail first.
  if (!spec.assertContains?.length && !spec.mustNotContain?.length) return null
  const summary = (input.summary ?? '').trim()
  const approved = Boolean(input.approvedBy && PERSON_ID.test(input.approvedBy) && input.approvedAt && Number.isFinite(Date.parse(input.approvedAt)))
  return {
    project_id: input.projectId,
    name: summary ? `Acceptance: ${summary.slice(0, 100)}` : `Acceptance check for report ${input.reportId.slice(0, 8)}`,
    prompt: input.criteria.map((c) => `- ${c}`).join('\n').slice(0, 2000),
    script,
    script_lang: 'firecrawl-actions',
    browser_provider: 'firecrawl_actions',
    target_url: input.targetUrl,
    schedule_cron: ACCEPTANCE_SCHEDULE_CRON,
    byok_provider: null,
    source: 'test_gen_from_report',
    origin_report_id: input.reportId,
    approval_status: input.approvalStatus,
    automation_mode: input.automationMode,
    enabled: input.approvalStatus === 'approved',
    generation_model: input.generationModel,
    acceptance_check: true,
    acceptance_criteria: input.criteria,
    // Only a real person's id counts as an approval ('system' or a malformed id would fail the
    // uuid column, or worse, count without a person): fail closed to "needs an approval".
    acceptance_approved_by: approved ? input.approvedBy : null,
    acceptance_approved_at: approved ? input.approvedAt : null,
    // acceptance_script_at stays null: no run can predate the story, and a time from this clock
    // compared with the database's could drop the first run.
  }
}

// ── What the bug page says about the check ───────────────────────────────────

/**
 * needs_approval   made, waiting for a person to approve it before its first run;
 * not_in_cloud     its runner or address cannot speak for production;
 * waiting_first    approved, no first result yet, the fix not live;
 * cannot_run       approved, no first result, and its newest run errored or timed out (no Firecrawl
 *                  key, a page that does not load): it is not waiting, it is stuck;
 * caught_bug       failed first, before the fix went live: it can tell the bug from the fix;
 * passed_first     passed first: it cannot tell the bug from the fix and never counts;
 * too_late         its first result came after the fix went live (or will): it cannot prove this fix;
 * waiting_after    failed first; the fix is live and no result since;
 * confirmed        failed first, passed since the fix went live, and has not failed since;
 * failing_after    failed first, and its newest result since the fix went live is not a pass.
 */
export type AcceptanceState =
  | 'needs_approval'
  | 'not_in_cloud'
  | 'waiting_first'
  | 'cannot_run'
  | 'caught_bug'
  | 'passed_first'
  | 'too_late'
  | 'waiting_after'
  | 'confirmed'
  | 'failing_after'

export interface AcceptanceStateInput {
  approval_status?: string | null
  enabled?: boolean | null
  browser_provider?: string | null
  target_url?: string | null
  baseline_status?: string | null
  baseline_at?: string | null
  /** The story's newest run status (`qa_stories.last_run_status`). */
  last_run_status?: string | null
  /** The fix's first production deploy (fix-live.ts), or null. */
  liveAt: string | null
  /** Results since `liveAt`, any order: passed, failed, error, timeout (others are ignored). */
  runsAfterLive: ReadonlyArray<{ status: string | null; finished_at: string | null }>
}

const VERDICTS = new Set(['passed', 'failed', 'error', 'timeout'])
const CLOUD = new Set(['browserbase', 'firecrawl_actions'])
const t = (v: string | null | undefined) => (v ? Date.parse(v) : NaN)

export function acceptanceState(s: AcceptanceStateInput): AcceptanceState {
  if (!CLOUD.has(s.browser_provider ?? '') || !/^https?:\/\//i.test(s.target_url ?? '')) return 'not_in_cloud'
  const live = t(s.liveAt)
  const first = t(s.baseline_at)
  if (s.baseline_status === 'passed' && !(Number.isFinite(live) && first >= live)) return 'passed_first'
  if (s.baseline_status === 'failed' || s.baseline_status === 'passed') {
    if (Number.isFinite(live) && !(first < live)) return 'too_late'
  } else {
    if (Number.isFinite(live)) return 'too_late'
    if (s.approval_status !== 'approved' || !s.enabled) return 'needs_approval'
    return s.last_run_status === 'error' || s.last_run_status === 'timeout' ? 'cannot_run' : 'waiting_first'
  }
  if (!Number.isFinite(live)) return 'caught_bug'
  const after = s.runsAfterLive
    .map((r) => ({ status: (r.status ?? '').toLowerCase(), at: t(r.finished_at) }))
    .filter((r) => VERDICTS.has(r.status) && Number.isFinite(r.at) && r.at >= live)
    .sort((a, b) => a.at - b.at)
  if (after.length === 0) return 'waiting_after'
  return after[after.length - 1].status === 'passed' ? 'confirmed' : 'failing_after'
}
