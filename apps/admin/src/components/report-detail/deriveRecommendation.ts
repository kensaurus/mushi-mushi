import { severityLabel } from '../../lib/tokens'
import type { DispatchState } from '../../lib/dispatchFix'
import type { ReportDetail, ReportFixAttempt } from './types'
import { pickPrimaryFixAttempt } from '../../lib/mergeFix'
import { isReportClassified, reportDiagnosisView } from '../../lib/reportDiagnosis'
import { KNOWN_ISSUES_SEARCH_HREF } from '../../lib/settingsTabs'
import { NO_CODE_LOCATION_REASON } from '../../lib/reportCodeLocation'
import { machineGuessReason } from '../../lib/fixOffer'
import { actBlocker, verdictFromError } from '../../lib/pdcaAct'
import { isAgentOutOfUsageError } from '../../lib/agentOutOfUsage'
import type { DispatchSetupSteps } from '../../lib/dispatchSetupSteps'
import { consoleDate, consoleClock } from '../../lib/format'
import { docsUrl } from '../../lib/docsUrl'

/** GitHub limited the call that failed. The same rule as isGithubLimitText in the server's github-refusal.ts. */
function isGithubLimitText(error: string | null | undefined): boolean {
  return !!error?.startsWith('GitHub ') && (/rate limit/i.test(error) || /(?:→|Agent Tasks) 429\b/.test(error))
}

/** The opt-in's name as the fix worker quotes it in a skip reason. */
const WEB_SEARCH_SETTING_NAME = 'Search the web for known fixes'

interface RecommendationMeta {
  label: string
  value: string
  /** Optional tone hint so the surface can colour the chip. */
  tone?: 'neutral' | 'info' | 'ok' | 'warn' | 'danger'
}

interface RecommendationAction {
  label: string
  to?: string
  href?: string
  onClick?: () => void
  /** What `onClick` does, for the button's look (ADR 0130). Default: it starts a fix. */
  kind?: 'fix' | 'send'
  tone?: 'primary' | 'ghost' | 'danger'
  /** Set on "Retry dispatch" while the dispatch gate blocks it. */
  disabled?: boolean
}

export interface Recommendation {
  title: string
  description: string
  cta?: { label: string; onClick?: () => void; href?: string; disabled?: boolean; title?: string }
  tone: 'urgent' | 'info' | 'success' | 'neutral'
  /** Compact key/value chips shown under the title — used to surface "started
   *  3m ago", "agent: Sonnet 4.6", "files: 2 (+1 more)" without forcing the
   *  user to scroll down to FixProgressStream. */
  meta?: RecommendationMeta[]
  /** Inline recovery actions for non-happy paths. When the dispatch was
   *  skipped because codebase indexing is off, this surfaces an "Enable
   *  indexing & retry" link so the user fixes the prerequisite in one click
   *  instead of hunting through /integrations. */
  actions?: RecommendationAction[]
  /**
   * The card says only what the triage bar below already says and does (the
   * no-code-location reason and "Dispatch anyway"). The page shows the bar
   * alone: "Dispatch anyway" and the reason appeared twice (sweep 2026-11-18).
   */
  repeatsTriageBar?: boolean
  /**
   * Set when a dispatch control here is disabled only because the dispatch
   * setup is not finished: the card shows the steps left as links under its
   * button (DispatchSetupLine) instead of a "Cannot dispatch" chip.
   */
  setupSteps?: DispatchSetupSteps
}

/**
 * Format milliseconds as a human-friendly elapsed string ("47s", "3m 12s").
 * @internal Exported for tests only.
 */
export function formatElapsed(ms: number): string {
  if (ms < 0) return '0s'
  const s = Math.floor(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  const r = s % 60
  return r === 0 ? `${m}m` : `${m}m ${r}s`
}

/**
 * The attempt finished one way or another (failed, completed, skipped,
 * cancelled, or it has an end time). Live walk 2026-12-01: a report left in
 * status `fixing` after its attempt failed read "A fix is in progress ·
 * 2326m 38s elapsed · Typical ETA 2-6 min".
 */
export function attemptEnded(a: Pick<ReportFixAttempt, 'status'> & { completed_at?: string | null } | null | undefined): boolean {
  if (!a) return true
  const status = (a.status ?? '').toLowerCase()
  if (status === 'failed' || status === 'completed' || status === 'cancelled' || status === 'canceled' || status.startsWith('skipped')) return true
  return Boolean(a.completed_at)
}

/** Pull "started 47s ago" + agent + model + files into chip metadata.
 *  The `nowMs` parameter is injected by the caller (typically from useNow())
 *  so elapsed time can be live-ticked without re-mounting. */
function buildFixingMeta(
  report: ReportDetail,
  dispatchState: DispatchState,
  nowMs: number = Date.now(),
): RecommendationMeta[] {
  const meta: RecommendationMeta[] = []
  const latest = pickPrimaryFixAttempt(report.fix_attempts)
  // Elapsed and ETA only while the attempt runs: after it ended they count forever.
  const running = !attemptEnded(latest)
  const startedAtIso = running ? (latest?.started_at ?? null) : null
  if (startedAtIso) {
    const startedAt = new Date(startedAtIso)
    const elapsed = nowMs - startedAt.getTime()
    meta.push({
      label: 'Started',
      value: `${consoleClock(startedAt)} \u00b7 ${formatElapsed(elapsed)} elapsed`,
      tone: 'info',
    })
  }
  if (latest?.llm_model) meta.push({ label: 'Model', value: latest.llm_model, tone: 'neutral' })
  if (latest?.agent) meta.push({ label: 'Agent', value: latest.agent, tone: 'neutral' })
  if (latest?.files_changed && latest.files_changed.length > 0) {
    const shown = latest.files_changed.slice(0, 1).join(', ')
    const more = latest.files_changed.length - 1
    meta.push({
      label: 'Files',
      value: more > 0 ? `${shown} +${more} more` : shown,
      tone: 'neutral',
    })
  }
  // Typical PDCA loop is 2-6 min; show an ETA chip so first-time users
  // know whether to refresh in 30s or come back in 5 min. Suppressed once
  // we have a PR URL because the work is functionally done.
  if (!dispatchState.prUrl && (running || dispatchState.status === 'queueing' || dispatchState.status === 'queued' || dispatchState.status === 'running')) {
    meta.push({ label: 'Typical ETA', value: '2-6 min', tone: 'neutral' })
  }
  return meta
}

function mergeReadyRecommendation(
  _report: ReportDetail,
  prUrl: string,
  latest?: ReportFixAttempt | null,
): Recommendation {
  const ci = latest?.check_run_conclusion
  const meta: RecommendationMeta[] = []
  if (latest?.pr_number) {
    meta.push({ label: 'PR', value: `#${latest.pr_number}`, tone: 'neutral' })
  }
  if (ci) {
    meta.push({
      label: 'CI',
      value: ci,
      tone: ci === 'success' ? 'ok' : ci === 'failure' ? 'danger' : 'warn',
    })
  }
  // Red CI never reaches here (prReadyToMerge): the card no longer says "ready" beside "CI is failing".
  const ciNote = ci === 'success' ? ' CI passed.' : ''
  return {
    title: 'Draft PR is ready — merge when satisfied',
    description: `Review the diff on GitHub, then use Merge PR in console below (or merge on GitHub).${ciNote} Merging closes this report as merged and tells the reporter.`,
    cta: { label: 'View PR', href: prUrl },
    tone: 'success',
    meta: meta.length > 0 ? meta : undefined,
    actions: [{ label: 'Open Fixes \u2192', to: '/fixes', tone: 'ghost' }],
  }
}

/**
 * The recommendation card for a report. `onRequestDispatch` must be the
 * page's confirm-and-preflight path (useConfirmedDispatch().request), never
 * a raw dispatch: every "Start a fix" / "Retry dispatch" here goes through
 * it. `block` is the same gate the triage bar uses; while it blocks, those
 * controls render disabled and the reason shows as a chip.
 * `hasCodeLocation` is reportHasCodeLocation(report): when false, no card
 * leads with Dispatch; it becomes the ghost "Dispatch anyway" (BL-061).
 * `offerFix` is `bug_state.fix_offered` (else the console fallback,
 * lib/fixOffer.ts): when false (no person behind it, and the server says to
 * look first, ADR 0134), the same happens, with the server's reason
 * (review B1, 2026-11-30).
 */
export function deriveRecommendation(
  report: ReportDetail,
  dispatchState: DispatchState,
  commentCount: number,
  onRequestDispatch: () => void,
  nowMs: number = Date.now(),
  block: { blocked: boolean; reason: string | null; setup?: DispatchSetupSteps | null } = { blocked: false, reason: null },
  hasCodeLocation = true,
  onClose?: (patch: ReportClosePatch) => void,
  offerFix = true,
): Recommendation {
  const rec = recommendationFor(report, dispatchState, commentCount, onRequestDispatch, nowMs, hasCodeLocation, onClose, offerFix)
  if (!block.blocked) return rec
  const isDispatch = (onClick: (() => void) | undefined) => onClick === onRequestDispatch
  const touchesDispatch = isDispatch(rec.cta?.onClick) || (rec.actions ?? []).some((a) => isDispatch(a.onClick))
  if (!touchesDispatch) return rec
  const title = block.reason ?? undefined
  const ctaIsDispatch = Boolean(rec.cta && isDispatch(rec.cta.onClick))
  // Setup steps show as links under the disabled button; the chip said the same in one long string.
  const setupSteps = ctaIsDispatch && block.setup ? block.setup : undefined
  return {
    ...rec,
    cta: rec.cta && ctaIsDispatch ? { ...rec.cta, disabled: true, title } : rec.cta,
    actions: rec.actions?.map((a) => (isDispatch(a.onClick) ? { ...a, disabled: true } : a)),
    meta: !setupSteps && block.reason
      ? [...(rec.meta ?? []), { label: 'Cannot start a fix', value: block.reason, tone: 'warn' as const }]
      : rec.meta,
    ...(setupSteps ? { setupSteps } : {}),
  }
}

/** The page's status change (ReportDetailPage onTriage). */
export type ReportClosePatch = { status: 'fixed' } | { status: 'dismissed'; closed_reason?: string }

/** A failed attempt that is the agent's answer, not a breakage: what to say and offer. */
function verdictRecommendation(
  verdict: string,
  latest: ReportFixAttempt,
  meta: RecommendationMeta[],
  onDispatch: () => void,
  onClose?: (patch: ReportClosePatch) => void,
): Recommendation | null {
  const said = (latest.error ?? '').replace(/^[^:]{0,60}:\s*/, '').replace(/^\**\s*(?:Mushi )?Mushi verdict:\s*\w+\s*\**\s*/i, '').trim()
  const detail = said ? ` The agent wrote: “${said.slice(0, 400)}${said.length > 400 ? '…' : ''}”` : ''
  const sendAgain: RecommendationAction = { label: 'Still broken: send again', onClick: onDispatch, tone: 'ghost' }
  if (verdict === 'already_fixed') {
    return {
      title: 'The agent says this is already fixed',
      description: `Check it on your app. If the bug is gone, close the report; if not, send it again with what you still see.${detail}`,
      tone: 'info',
      meta,
      actions: [
        ...(onClose ? [{ label: 'It is fixed: close it', onClick: () => onClose({ status: 'fixed' }), kind: 'send' as const, tone: 'primary' as const }] : []),
        sendAgain,
      ],
    }
  }
  if (verdict === 'not_actionable' || verdict === 'wrong_repo') {
    return {
      title: verdict === 'wrong_repo' ? 'The agent says the code is in another repo' : 'The agent found nothing in the code to change',
      description:
        verdict === 'wrong_repo'
          ? `It is a real bug in code this app does not connect yet. Connect that repo (Integrations → GitHub), then send it again.${detail}`
          : `Often this is config, an outage or expected behaviour. Close it if so; send it again if you can point at the code.${detail}`,
      tone: 'info',
      meta,
      actions: [
        // Not for wrong_repo: closing as "working as intended" would tell the reporter a real bug is expected behaviour.
        ...(onClose && verdict === 'not_actionable' ? [{ label: 'Not a code bug: close it', onClick: () => onClose({ status: 'dismissed', closed_reason: 'working_as_intended' }), kind: 'send' as const, tone: 'primary' as const }] : []),
        ...(verdict === 'wrong_repo' ? [{ label: 'Connect the repo →', to: '/settings?tab=repos', tone: 'ghost' as const }] : []),
        sendAgain,
      ],
    }
  }
  if (verdict === 'needs_human') {
    return {
      title: 'The agent says a person must decide this',
      description: `It needs a product or access decision an agent should not make. Decide, then reply on the report or send it again with the decision.${detail}`,
      tone: 'urgent',
      meta,
      actions: [sendAgain],
    }
  }
  return null
}

/** Server states that say the PR is not one to merge now (bug-state.ts). */
const NOT_READY_STATES: ReadonlySet<string> = new Set(['fix_failed', 'needs_you', 'closed', 'merged', 'live'])

/**
 * Whether the page may say "Draft PR is ready — merge when satisfied". The
 * server's one status (bug_state) decides; a closed PR, red CI or a review
 * that said not to merge never reads "ready" (live bug page 2026-12-01: "a
 * fix agent can't act on it" above "Draft PR is ready" on a closed PR with
 * failing CI and a hold review).
 * @internal Exported for unit tests only.
 */
export function prReadyToMerge(report: Pick<ReportDetail, 'bug_state'>, latest: ReportFixAttempt | null | undefined): boolean {
  const state = report.bug_state?.state
  if (state && NOT_READY_STATES.has(state)) return false
  return actBlocker(latest as Parameters<typeof actBlocker>[0]) == null
}

function recommendationFor(
  report: ReportDetail,
  dispatchState: DispatchState,
  commentCount: number,
  onDispatch: () => void,
  nowMs: number,
  hasCodeLocation: boolean,
  onClose?: (patch: ReportClosePatch) => void,
  offerFix = true,
): Recommendation {
  // A triage card whose CTA would be Dispatch fix: with nothing for an agent
  // to edit, say so, point at "Not a code bug" and keep dispatch as a ghost.
  // A machine guess (offerFix false) gets the same ghost: read the evidence
  // first; the triage bar below says why.
  const triage = (rec: Recommendation): Recommendation => {
    if (!hasCodeLocation) {
      return {
        title: rec.title,
        description: `${NO_CODE_LOCATION_REASON} If it is config, an outage or expected behaviour, close it with Not a code bug below.`,
        tone: rec.tone,
        actions: [{ label: 'Start a fix anyway', onClick: onDispatch, tone: 'ghost' }],
        repeatsTriageBar: true,
      }
    }
    if (!offerFix) {
      return {
        title: rec.title,
        description: `${report.bug_state?.fix_offer_reason ?? machineGuessReason()} If it is not a real bug, close it with Not a code bug below.`,
        tone: rec.tone,
        actions: [{ label: 'Start a fix anyway', onClick: onDispatch, tone: 'ghost' }],
        repeatsTriageBar: true,
      }
    }
    return rec
  }

  const latestForMerge = pickPrimaryFixAttempt(report.fix_attempts)
  const prReady = prReadyToMerge(report, latestForMerge)
  // A PR this page's own dispatch just opened, before the report reloads with it, has no status yet to contradict.
  const freshPr = Boolean(dispatchState.prUrl) && !(report.fix_attempts ?? []).some((a) => a.pr_url === dispatchState.prUrl)
  if (dispatchState.status === 'completed' && dispatchState.prUrl && (prReady || freshPr)) {
    return mergeReadyRecommendation(report, dispatchState.prUrl, latestForMerge)
  }

  const openPrUrl = latestForMerge?.pr_url ?? dispatchState.prUrl ?? null
  if (
    openPrUrl &&
    prReady &&
    latestForMerge?.pr_state !== 'merged' &&
    report.status !== 'fixed' &&
    report.status !== 'dismissed' &&
    (latestForMerge?.status === 'completed' || dispatchState.status === 'completed' || report.status === 'fixing')
  ) {
    return mergeReadyRecommendation(report, openPrUrl, latestForMerge)
  }

  if (
    dispatchState.status === 'queueing' ||
    dispatchState.status === 'queued' ||
    dispatchState.status === 'running'
  ) {
    const meta = buildFixingMeta(report, dispatchState, nowMs)
    const description =
      dispatchState.status === 'queueing'
        ? 'Sending the fix request. It shows as queued in a second.'
        : dispatchState.status === 'queued'
          ? 'Waiting for a coding agent. The pull request usually opens 2 to 6 minutes after this.'
          : 'The agent is reading the code and drafting a change. You can close this page; the work goes on.'
    return {
      title: 'Agent is working on a fix',
      description,
      tone: 'info',
      meta: meta.length > 0 ? meta : undefined,
      actions: [{ label: 'Open Fixes \u2192', to: '/fixes', tone: 'ghost' }],
    }
  }

  if (report.status === 'fixed' || report.status === 'verified' || report.status === 'resolved') {
    return {
      title: 'Verify the fix and close out',
      description: 'Confirm the PR is merged and the report no longer reproduces.',
      tone: 'success',
    }
  }

  if (report.status === 'dismissed') {
    return {
      title: 'This report is dismissed',
      description:
        'No further action is needed. Reopen by changing the status above if it resurfaces.',
      tone: 'neutral',
    }
  }

  const fixingLatest = pickPrimaryFixAttempt(report.fix_attempts)
  if (report.status === 'fixing' && fixingLatest && !attemptEnded(fixingLatest)) {
    const meta = buildFixingMeta(report, dispatchState, nowMs)
    return {
      title: 'A fix is in progress',
      description:
        'A coding agent is working on it. Watch its progress below, or open Fixes for the full log.',
      tone: 'info',
      meta: meta.length > 0 ? meta : undefined,
      actions: [{ label: 'Open Fixes \u2192', to: '/fixes', tone: 'ghost' }],
    }
  }

  // A PR is open but not ready (red checks, or the review asked for changes):
  // say so plainly instead of "in progress".
  if (
    report.status === 'fixing' &&
    fixingLatest?.pr_url &&
    fixingLatest.status === 'completed' &&
    fixingLatest.pr_state !== 'merged' &&
    fixingLatest.pr_state !== 'closed' &&
    !prReady
  ) {
    return {
      title: 'The fix PR needs a look',
      description: 'Its checks failed or the review asked for changes. Open it to see why, then decide.',
      tone: 'urgent',
      cta: { label: fixingLatest.pr_number ? `Open PR #${fixingLatest.pr_number}` : 'Open the PR', href: fixingLatest.pr_url },
    }
  }

  // ---------------------------------------------------------------------------
  // Skipped / failed attempt — use structured status + failure_category fields
  // (written by categorizeFailure() in fix-worker) rather than substring
  // matching on the error string, which is brittle and locale-dependent.
  //
  // AUTOFIX_DISABLED is caught upstream in _shared/dispatch.ts before a
  // fix_attempt row is ever created, so it never appears here. That prereq is
  // surfaced via the DispatchPreflightBanner component on the report page.
  // ---------------------------------------------------------------------------
  const latest = pickPrimaryFixAttempt(report.fix_attempts)
  const isSkipped = latest?.status?.startsWith('skipped_')
  const isFailed = latest?.status === 'failed'

  if ((isSkipped || isFailed) && latest) {
    const lastAttemptMeta: RecommendationMeta[] = latest.started_at
      ? [
          {
            label: 'Last attempt',
            value: consoleDate(latest.started_at, { time: true }),
            tone: 'neutral' as const,
          },
        ]
      : []

    // The agent's verdict (already fixed, nothing to change, another repo,
    // needs a person) is an answer, not a breakage: "Retry dispatch" was the
    // wrong next step and nothing offered to close the report (sweep 2026-10-29).
    const verdict = latest.failure_category ?? verdictFromError(latest.error)
    const answered = verdict ? verdictRecommendation(verdict, latest, lastAttemptMeta, onDispatch, onClose) : null
    if (answered) return answered

    // context_assembly_failed: RAG embedding / retrieval pipeline error.
    // Checked BEFORE the skipped_no_context branch: the worker skips these
    // attempts with status skipped_no_context too, and a category is more
    // specific than a status. Ordered the other way, a revoked embedding key
    // read as "no relevant code found in the index" and sent the user to
    // re-index a repo whose index was fine (glot.it, 2026-09-23).
    if (latest.failure_category === 'context_assembly_failed') {
      return {
        title: 'Fix skipped \u2014 context assembly failed',
        description:
          'The agent could not build a code context: the RAG embedding or retrieval call failed. If the attempt mentions a 401 from the embedding provider, the BYOK OpenAI key is invalid or revoked \u2014 rotate it under Settings \u2192 AI keys. Otherwise this is usually transient; retry, and check the full log under Fixes if it keeps failing.',
        tone: 'urgent',
        meta: lastAttemptMeta,
        actions: [
          { label: 'Check AI keys \u2192', to: '/settings?tab=byok', tone: 'primary' },
          { label: 'Open Fixes \u2192', to: '/fixes', tone: 'ghost' },
          { label: 'Retry', onClick: onDispatch, tone: 'ghost' },
        ],
      }
    }

    // skipped_no_context | no_relevant_code: no matching files in codebase index
    if (
      latest.status === 'skipped_no_context' ||
      latest.failure_category === 'no_relevant_code'
    ) {
      // The worker appends WEB_SEARCH_OFF_HINT when a web search could have
      // filled the gap but the project has not turned it on.
      const webSearchOff = (latest.error ?? '').includes(WEB_SEARCH_SETTING_NAME)
      return {
        title: 'Fix skipped — no relevant code found in the index',
        description:
          'The agent searched the indexed codebase but found no files that match this bug. Enable codebase indexing on the correct repo, or expand path_globs to include the affected source files.' +
          (webSearchOff ? ' Turning on web search also helps: the agent then reads how others fixed this error.' : ''),
        tone: 'urgent',
        meta: lastAttemptMeta,
        actions: [
          { label: 'Configure codebase indexing \u2192', to: '/integrations/config#integrations-codebase', tone: 'primary' },
          ...(webSearchOff ? [{ label: 'Turn on web search \u2192', to: KNOWN_ISSUES_SEARCH_HREF, tone: 'ghost' as const }] : []),
          { label: 'Retry', onClick: onDispatch, tone: 'ghost' },
        ],
      }
    }

    // The coding agent's account ran out of credits: a retry goes to the same
    // empty account (2026-11-07 on: 274 runs, "You're out of usage").
    if (latest.status === 'failed' && isAgentOutOfUsageError(latest.error)) {
      return {
        title: "Fix stopped: the coding agent's account was out of credits",
        description:
          'While its credits are out, a retry stops the same way. Copy the fix prompt above into your editor, or run the fix with Claude Code on your own computer. Spend credits says whether the credits are back and when they come back.',
        tone: 'urgent',
        meta: lastAttemptMeta,
        actions: [
          { label: 'See what to do →', to: '/credits#agent-credits', tone: 'primary' },
          { label: 'Retry', onClick: onDispatch, tone: 'ghost' },
        ],
      }
    }

    // skipped_no_sandbox: the server's own setting, never the plan (fix-worker/index.ts)
    if (latest.status === 'skipped_no_sandbox') {
      return {
        title: 'Fix skipped: this server is not set up to draft fixes',
        description:
          'Whoever runs the server sets MUSHI_ALLOW_LOCAL_SANDBOX=1 on its functions. Then try again. The fix worker runs no code from your repository.',
        tone: 'urgent',
        meta: lastAttemptMeta,
        actions: [
          {
            label: 'How to set it \u2192',
            href: docsUrl('/self-hosting/operate#what-runs-your-fixes'),
            tone: 'primary',
          },
          { label: 'Retry', onClick: onDispatch, tone: 'ghost' },
        ],
      }
    }

    // skipped_unsupported_agent: the agent type chosen is not supported
    if (latest.status === 'skipped_unsupported_agent') {
      return {
        title: 'Fix skipped — agent type not supported',
        description:
          'The configured agent type cannot handle this report. Switch to the default Claude agent in project settings.',
        tone: 'urgent',
        meta: lastAttemptMeta,
        actions: [{ label: 'View project settings \u2192', to: '/integrations/config', tone: 'primary' }],
      }
    }

    // GitHub's own limit, before the AI provider's: older fixes have it under the other two.
    if (latest.failure_category === 'github_rate_limit' || (latest.failure_category === 'github_other_error' || latest.failure_category === 'llm_rate_limit') && isGithubLimitText(latest.error)) {
      return {
        title: 'Fix stopped: GitHub is limiting requests',
        description: 'Try again in a few minutes.',
        tone: 'urgent',
        meta: lastAttemptMeta,
        actions: [
          { label: 'Retry', onClick: onDispatch, tone: 'primary' },
          { label: 'See the full log \u2192', to: '/fixes', tone: 'ghost' },
        ],
      }
    }

    // Anthropic / LLM key failures
    if (
      latest.failure_category === 'llm_rate_limit' ||
      latest.failure_category === 'llm_invalid_json' ||
      latest.failure_category === 'llm_no_object' ||
      latest.failure_category === 'llm_other_error'
    ) {
      const isRateLimit = latest.failure_category === 'llm_rate_limit'
      return {
        title: isRateLimit ? 'Fix failed — Anthropic rate limit hit' : 'Fix failed — LLM response error',
        description: isRateLimit
          ? 'Your Anthropic account hit its rate limit. Wait a few minutes and retry, or upgrade your Anthropic plan.'
          : 'The LLM returned an unexpected response. This is usually transient — try the fix again.',
        tone: 'urgent',
        meta: lastAttemptMeta,
        actions: [
          { label: 'Retry', onClick: onDispatch, tone: 'primary' },
          {
            label: 'Check Anthropic dashboard \u2192',
            href: 'https://console.anthropic.com',
            tone: 'ghost',
          },
        ],
      }
    }

    // GitHub permission / not-found errors
    if (
      latest.failure_category === 'github_403' ||
      latest.failure_category === 'github_404' ||
      latest.failure_category === 'github_422' ||
      latest.failure_category === 'github_other_error'
    ) {
      const desc =
        latest.failure_category === 'github_403'
          ? "The integration token doesn't have write access to the target repo. Re-connect GitHub with a token that has repo write + PR permissions."
          : latest.failure_category === 'github_404'
            ? 'The target repository was not found. Check that the GitHub repo URL is correct in Integrations.'
            : 'The agent could not open a pull request. Open Fixes for the full error.'
      return {
        title: 'Fix failed — GitHub integration error',
        description: desc,
        tone: 'urgent',
        meta: lastAttemptMeta,
        actions: [
          { label: 'Re-connect GitHub \u2192', to: '/integrations/config#platform-card-github', tone: 'primary' },
          { label: 'See the full log \u2192', to: '/fixes', tone: 'ghost' },
        ],
      }
    }

    // Sandbox / validation failures
    if (
      latest.failure_category === 'sandbox_timeout' ||
      latest.failure_category === 'sandbox_error' ||
      latest.failure_category === 'validation_rejected' ||
      latest.failure_category === 'spec_violation' ||
      latest.failure_category === 'scope_blocked'
    ) {
      return {
        title: 'Fix failed — validation or sandbox error',
        description:
          latest.error ??
          'The patch was rejected by the validation step. Read the full log under Fixes, then try again.',
        tone: 'urgent',
        meta: lastAttemptMeta,
        actions: [
          { label: 'See the full log \u2192', to: '/fixes', tone: 'ghost' },
          { label: 'Retry', onClick: onDispatch, tone: 'primary' },
        ],
      }
    }

    // Generic failed with unknown / null failure_category
    if (isFailed) {
      return {
        title: 'Fix attempt failed',
        description:
          latest.error ?? 'An unexpected error stopped the agent. Open Fixes for the full log.',
        tone: 'urgent',
        meta: lastAttemptMeta,
        actions: [
          { label: 'See the full log \u2192', to: '/fixes', tone: 'ghost' },
          { label: 'Retry', onClick: onDispatch, tone: hasCodeLocation ? 'primary' : 'ghost' },
        ],
      }
    }
  }

  // One "classified?" answer for the whole page (lib/reportDiagnosis.ts): a
  // report with status 'classified' and a Stage-2 diagnosis but no Stage-1
  // object used to read "Classification pending" here (REPORT A2).
  const classified = isReportClassified(report)

  if (!classified && !report.processing_error) {
    return {
      title: 'Classification pending',
      description: 'The LLM pipeline is still processing this report. Refresh in a few seconds.',
      tone: 'neutral',
    }
  }

  if (report.processing_error && !classified) {
    return {
      title: 'Classification failed — triage manually',
      description:
        'Press Retry triage in the Progress line, or pick a status and severity by hand.',
      tone: 'urgent',
    }
  }

  const view = reportDiagnosisView(report)
  if (view.kind === 'waiting') {
    return {
      title: 'Not diagnosed yet: limit reached',
      description: view.message,
      tone: 'info',
      actions: [{ label: 'Open Billing', to: '/billing', tone: 'primary' }],
    }
  }

  if (report.status === 'new' && (report.severity === 'critical' || report.severity === 'high')) {
    return triage({
      title: `Confirm priority for this ${severityLabel(report.severity).toLowerCase()} bug`,
      description: 'Set the status to Sorted, then start a fix or hand off to engineering.',
      cta: { label: 'Start a fix', onClick: onDispatch },
      tone: 'urgent',
    })
  }

  if (report.status === 'classified' && commentCount === 0) {
    return triage({
      title: 'Triage this report',
      description: 'Add a triage note for context, or start a fix.',
      cta: { label: 'Start a fix', onClick: onDispatch },
      tone: 'info',
      // Only repeats the triage bar right below it ("Start a fix" twice in a row, 2026-11-24).
      repeatsTriageBar: true,
    })
  }

  if (report.status === 'new') {
    return triage({
      title: 'Start triage',
      description: 'Set the severity and update status, or start a fix if confidence is high.',
      cta: { label: 'Start a fix', onClick: onDispatch },
      tone: 'info',
      // Only repeats the triage bar right below it ("Start a fix" twice in a row, 2026-11-24).
      repeatsTriageBar: true,
    })
  }

  return {
    title: 'No suggested action',
    description: 'Use the triage row to update status or severity, or copy the fix prompt.',
    tone: 'neutral',
    // A card that says "nothing to suggest" only points at the triage row: leave it out (ADR 0069).
    repeatsTriageBar: true,
  }
}

/**
 * Why Merge is held while the server's status says the PR is not ready, or
 * null when it may merge.
 */
export function mergeHoldReason(state: string): string | null {
  switch (state) {
    case 'ready_to_review':
      return null
    case 'fix_failed':
      return 'Merge is off: the checks on this PR failed. Fix them first.'
    case 'needs_you':
      return 'Merge is off: the review asked for changes. Ask for changes, merge anyway with a reason, or close the PR.'
    case 'drafting':
      return 'Merge is off: the fix is still being written.'
    default:
      return 'Merge is off for this PR.'
  }
}
