/**
 * FILE: apps/admin/src/components/repo/OpenPullRequests.tsx
 * PURPOSE: Every open pull request in the project's connected repos, with its
 *          required checks and a Merge button behind an in-page confirmation,
 *          so a release ships from the console (owner, 2026-10-08). Fixes and
 *          UX runs keep their own PR cards; this lists the rest too.
 *
 * Data: GET  /v1/admin/projects/:pid/pull-requests?limit=30 (more on "Show more"; it was a fixed 10)
 *       POST /v1/admin/projects/:pid/pull-requests/:owner/:repo/:number/merge { method, personProof? }
 *       (R4-2, the lead's decision on the owner's delegation, 2026-12-10: a pull request that folds
 *       a fix needing a person's read is refused with PERSON_PROOF_REQUIRED; "Verify it's you"
 *       opens and the merge is sent again with `personProof: true`.)
 * Nothing merges on its own (ADR 0017): a person reads the confirmation and clicks Confirm.
 * A Mushi Mushi fix PR shows its AI review (ADR 0030); a hold disables Merge here and
 * points to the fix, whose merge dialog shows the findings and the override.
 * Every merge runs the server's gates on the PR head (ADR 0088); a refusal
 * lists them, and an owner or admin can merge anyway with a reason.
 * A fix that needs a person's read of its diff (ADR 0132) opens the diff right here: the
 * refusal told people to open it and gave them nothing to press (owner, 2026-12-21).
 *
 * The list is grouped by what the person can do (console journeys 2026-10-27):
 * Mergeable now, Needs a fix, Hold, then Waiting (CI or a review still running,
 * drafts). Merge used to sit on every row, including Opus "hold" PRs.
 *
 * "Mushi check" (ADR 0116) shows on each row when the app has it on: its word,
 * why, Check again, Check this pull request now and Override with a reason. In
 * block mode a Hold or Not checked keeps Merge off and the row in Hold.
 *
 * One line a row (ADR 0147): number and title, the checks as marks with a word, then Merge. The
 * branch, the author, why Merge is off and the whole Mushi check open with the row; GitHub's
 * "Details" link (#mushi-check-<id>) opens its row.
 */

import { useEntitlements } from '../../lib/useEntitlements'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Btn, Callout, Card, ListRow, ListRows, SelectField } from '../ui'
import { InfoHint } from '../ui/fields'
import { StatusMark, type RunStatus } from '../signal/StatusMark'
import { StepLine } from '../signal/StepLine'
import { StatusWord } from '../ui/StatusWord'
import { IconExternalLink } from '../icons'
import { formatRelative } from '../ui/metrics'
import { apiFetchMutate } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { uxRequiredChecks, type UxPullRequest } from '../../lib/uxRuns'
import { fixDeepLinkPath } from '../../lib/fixDeepLink'
import { reviewTone, type FixReviewState } from '../../lib/fixReview'
import { mergeRefusalFrom, type MergeRefusal } from '../../lib/mergeGates'
import { diffAreaWords, diffReadBlocksMerge, fetchDiffRead, type DiffReadView } from '../../lib/diffRead'
import { MergeGateRefusal } from '../fixes/MergeGateRefusal'
import { FixDiffReader } from '../fixes/FixDiffReader'
import { AskForChanges } from '../fixes/AskForChanges'
import { prSteps, prWaitsFor, type PrStanding } from './prSteps'
import { SeeTheScreens } from './CheckScreens'
import { MushiCheckLine, shortReason } from './MushiCheckLine'
import { mushiCheckBlocker, mushiCheckState, screensNeedLook, type MushiCheckMode, type MushiCheckView } from '../../lib/mushiCheck'
import { StartingPointHint } from '../onboarding/StartingPointHint'
import { useVerifyItsYou } from '../security/VerifyItsYouDialog'
import { withPersonProof } from '../../lib/personProof'
import { HelpNote } from '../ui/HelpNote'

type MergeMethod = 'squash' | 'merge' | 'rebase'

export interface OpenPullRequest {
  repo: string
  number: number
  title: string
  url: string
  draft: boolean
  author: string | null
  headRef: string
  baseRef: string
  updatedAt: string
  checks: UxPullRequest['checks']
  /** The AI review when this PR is a Mushi Mushi fix (ADR 0030). */
  review?: {
    state: FixReviewState
    label: string
    fixId: string | null
    verdict?: 'merge' | 'fix_first' | 'hold' | null
    /** ANY review linked to the PR is still running, not only the one shown. */
    pending?: boolean
  }
  /** "Mushi check" of the PR (ADR 0116); absent when the app never ran it. */
  mushiCheck?: MushiCheckView
}

const POLL_MS = 30_000
/** PRs per repo per read; "Show more" adds this many (the server reads at most 100). */
const PAGE = 30
const MAX_LIMIT = 100

const isRed = (i: OpenPullRequest['checks']['items'][number]) =>
  i.status === 'completed' && i.conclusion != null && !['success', 'neutral', 'skipped'].includes(i.conclusion)

/**
 * Pure: the PR's CI on its head commit, in one chip. When the base branch
 * requires checks, the chip follows them: six PRs read "CI failing" over a
 * "CI failing 0" tile, one of them under "Ready to merge", because a check
 * nobody requires had failed (live walk 2026-12-01). A red optional check
 * then gets its own quiet chip (`optionalFailing`). With no required checks,
 * every check counts, so a red CI is never hidden. @internal Exported for tests.
 */
export function prCiChip(checks: OpenPullRequest['checks']): { label: string; tone: 'ok' | 'danger' | 'info' | 'neutral'; optionalFailing: boolean } {
  const required = uxRequiredChecks(checks)
  if (required.length > 0) {
    const names = new Set(required.map((c) => c.name))
    const optionalFailing = checks.items.some((i) => !names.has(i.name) && isRed(i))
    if (required.some((c) => c.result === 'fail')) return { label: 'CI failing', tone: 'danger', optionalFailing }
    if (required.some((c) => c.result === 'pending')) return { label: 'CI running', tone: 'info', optionalFailing }
    return { label: 'CI passing', tone: 'ok', optionalFailing }
  }
  const items = checks.items
  if (items.length === 0) return { label: 'No CI', tone: 'neutral', optionalFailing: false }
  if (items.some(isRed)) return { label: 'CI failing', tone: 'danger', optionalFailing: false }
  if (items.some((i) => i.status !== 'completed')) return { label: 'CI running', tone: 'info', optionalFailing: false }
  return { label: 'CI passing', tone: 'ok', optionalFailing: false }
}

/**
 * How many listed PRs show "CI failing", reported through `onCounts`. The page's tile no longer
 * counts these: it counts fix PRs from the server (lib/ciFailingCount.ts, ADR 0131 N4).
 * @internal Exported for tests.
 */
export function countCiFailing(prs: ReadonlyArray<Pick<OpenPullRequest, 'checks'>>): number {
  return prs.filter((pr) => prCiChip(pr.checks).label === 'CI failing').length
}

/**
 * Why Merge is off for this PR, in words for the person; null when it can merge.
 * @internal Exported for tests only.
 */
export function openPrMergeBlocker(pr: Pick<OpenPullRequest, 'checks' | 'review' | 'mushiCheck'> & { draft?: boolean }, mode: MushiCheckMode | null = null): string | null {
  // Re-check 2026-12-01 night: draft #1602 had a live Merge button. A draft runs no required CI here.
  if (pr.draft) return 'Draft: mark it ready on GitHub first.'
  if (pr.review?.verdict === 'hold') return 'The AI review says hold: open the fix to read the findings.'
  const mushi = mushiCheckBlocker(pr.mushiCheck, mode)
  if (mushi) return mushi
  const checks = uxRequiredChecks(pr.checks)
  const failing = checks.filter((c) => c.result === 'fail').map((c) => c.name)
  if (failing.length) return `Required check failing: ${failing.join(', ')}.`
  const pending = checks.filter((c) => c.result === 'pending').map((c) => c.name)
  if (pending.length) return `Waiting for ${pending.join(', ')}.`
  return null
}

/**
 * The blocker in one word for the row's chip (text walls, owner 2026-12-15): the sentence stays in
 * its tooltip. Null when the PR can merge. @internal Exported for tests.
 */
export function mergeBlockerWord(pr: Pick<OpenPullRequest, 'checks' | 'review' | 'mushiCheck'> & { draft?: boolean }, mode: MushiCheckMode | null = null): string | null {
  if (pr.draft) return 'Draft'
  if (pr.review?.verdict === 'hold') return 'Held by review'
  // The row's own chip, word for word: a check that could not finish did not hold anything.
  if (pr.mushiCheck && mushiCheckBlocker(pr.mushiCheck, mode)) return `Mushi check: ${mushiCheckState(pr.mushiCheck, mode).word}`
  const checks = uxRequiredChecks(pr.checks)
  if (checks.some((c) => c.result === 'fail')) return 'CI failing'
  if (checks.some((c) => c.result === 'pending')) return 'CI running'
  return null
}

export type OpenPrGroup = 'mergeable' | 'needs_fix' | 'hold' | 'waiting'

/**
 * What a person can do with this PR now. A Mushi Mushi fix PR is mergeable on an
 * Opus "merge" about its latest commit (countDefinitions "Ready to merge");
 * a PR Opus did not review merges on its checks alone, as before (ADR 0030).
 * @internal Exported for tests only.
 */
function openPrGroup(pr: Pick<OpenPullRequest, 'checks' | 'review' | 'draft' | 'mushiCheck'>, mode: MushiCheckMode | null = null): OpenPrGroup {
  const state = pr.review?.state
  if (state === 'hold' || (pr.review?.verdict === 'hold' && state !== 'merge')) return 'hold'
  // ADR 0116: in block mode a held or unchecked commit waits for a fix or an owner's override.
  const mushi = pr.mushiCheck
  if (mushiCheckBlocker(mushi, mode) && mushi?.status === 'done') return 'hold'
  // Ready means green: with no required checks, every check of the commit counts (prCiChip).
  const ci = prCiChip(pr.checks).label
  if (ci === 'CI failing' || state === 'fix_first') return 'needs_fix'
  if (pr.draft || ci === 'CI running' || state === 'queued' || state === 'stale' || pr.review?.pending) return 'waiting'
  return 'mergeable'
}

/** Where it stands, for the drawing of its steps and the line under its title. */
function prStanding(pr: OpenPullRequest, mode: MushiCheckMode | null): PrStanding & { checksText: string } {
  const mushi = pr.mushiCheck && mode !== 'off' ? mushiCheckState(pr.mushiCheck, mode).word : null
  const required = uxRequiredChecks(pr.checks)
  const ci = prCiChip(pr.checks).label
  const named = required.filter((c) => c.result === (ci === 'CI failing' ? 'fail' : 'pending')).map((c) => c.name)
  return {
    draft: pr.draft,
    ci,
    review: pr.review ? (pr.review.verdict === 'hold' && pr.review.state !== 'merge' ? 'hold' : pr.review.state) : null,
    reviewRuns: pr.review?.pending === true,
    // Where the check only reports, nothing waits for it (ADR 0116): then it is no step of the way, only a chip.
    mushi: mushi === 'OK' ? 'ok' : !mushiCheckBlocker(pr.mushiCheck, mode) ? null : mushi === 'Needs you' ? 'held' : mushi === 'Running' ? 'running' : 'not_checked',
    checksText: checksPassedText(required.filter((c) => c.result === 'pass').length, required.length, pr.baseRef),
    checkNames: named.length || ci !== 'CI failing' ? named : pr.checks.items.filter(isRed).map((i) => i.name),
  }
}

const GROUP_MARK: Record<OpenPrGroup, RunStatus> = { mergeable: 'passed', needs_fix: 'failed', hold: 'slow', waiting: 'waiting' }

const GROUPS: Array<{ id: OpenPrGroup; title: string; hint: string }> = [
  // "Any PR": Fixes' Queue counts only Mushi Mushi fixes ready to merge (re-check 2026-12-01 night: 2 there, 4 here).
  { id: 'mergeable', title: 'Ready to merge (any PR)', hint: 'Every open PR whose checks are green and that nothing holds, yours included; a Mushi Mushi fix also needs an AI review "merge" on its latest commit.' },
  { id: 'needs_fix', title: 'Needs a fix', hint: 'A check fails, or the AI review said fix first. Open the fix to send it back.' },
  { id: 'hold', title: 'Hold', hint: 'The AI review or Mushi check said hold: a person decides. Each row says why.' },
  { id: 'waiting', title: 'Waiting', hint: 'CI or a review is still running, or the PR is a draft.' },
]

/** "all 1 required checks passed" read as a template; say it for one or for many. @internal Exported for tests. */
export function checksPassedText(passed: number, total: number, baseRef: string): string {
  if (total === 0) return `${baseRef} requires no checks`
  if (total === 1) return passed === 1 ? 'its required check passed' : 'its required check has not passed'
  return passed === total ? `all ${total} required checks passed` : `${passed} of ${total} required checks passed`
}

/** How many open PRs can merge now: the page's status line leads with it. @internal Exported for tests. */
export function countMergeable(prs: ReadonlyArray<Pick<OpenPullRequest, 'checks' | 'review' | 'draft' | 'mushiCheck'>>, mode: MushiCheckMode | null = null): number {
  return prs.filter((pr) => openPrGroup(pr, mode) === 'mergeable').length
}

export function OpenPullRequests({
  projectId,
  onCounts,
  footer,
  settings,
}: {
  projectId: string
  /** `ciFailing`: listed PRs whose chip says "CI failing" (prCiChip). */
  onCounts?: (c: { open: number; mergeable: number; ciFailing: number } | null) => void
  /** One last row inside the card (the page's "No fix branches yet", round 3). */
  footer?: ReactNode
  /** Under the header, beside the results it decides: Mushi check on pull requests (2026-12-05). */
  settings?: ReactNode
}) {
  const [limit, setLimit] = useState(PAGE)
  const mayMerge = useEntitlements().canEditProject
  // A longer list reads CI for more PRs: give it longer than the 15 s default.
  const list = usePageData<{ pullRequests: OpenPullRequest[]; repos: string[]; hasMore?: boolean; mushiCheckMode?: MushiCheckMode }>(
    `/v1/admin/projects/${projectId}/pull-requests?limit=${limit}`,
    limit > PAGE ? { timeoutMs: 60_000 } : undefined,
  )
  // "Show more" reads a longer list: keep the rows on screen while it loads.
  const last = useRef(list.data)
  if (list.data) last.current = list.data
  const shown = list.data ?? last.current
  const prs = shown?.pullRequests ?? []
  const mushiMode = shown?.mushiCheckMode ?? null
  const multiRepo = (shown?.repos.length ?? 0) > 1
  // Mushi's own check runs on the server after "Check again": it is followed like a required check on GitHub.
  const anyPending = prs.some((p) => uxRequiredChecks(p.checks).some((c) => c.result === 'pending') || (!!p.mushiCheck && !p.mushiCheck.stale && p.mushiCheck.status !== 'done'))
  const { reload } = list
  const loaded = shown != null
  const openCount = prs.length
  const mergeableCount = countMergeable(prs, mushiMode)
  const ciFailingCount = countCiFailing(prs)

  useEffect(() => {
    onCounts?.(loaded ? { open: openCount, mergeable: mergeableCount, ciFailing: ciFailingCount } : null)
  }, [onCounts, loaded, openCount, mergeableCount, ciFailingCount])

  useEffect(() => {
    if (!anyPending) return
    const id = window.setInterval(reload, POLL_MS)
    return () => window.clearInterval(id)
  }, [anyPending, reload])

  return (
    <Card className="flex flex-col gap-3 p-4">
      <h2 className="flex items-center gap-1 text-sm font-semibold text-fg">
        Open pull requests
        {loaded ? <span className="font-normal tabular-nums text-fg-muted">{openCount}</span> : null}
        <InfoHint content="Every open PR in this app’s repositories. Merge one here once its required checks pass; your repository’s release workflow runs on the merge." />
      </h2>
      {settings}
      {list.error && (
        <Callout tone={list.errorCode === 'GITHUB_NOT_CONNECTED' ? 'info' : 'danger'}>{list.errorMessage ?? list.error}</Callout>
      )}
      {list.loading && !shown && <p className="text-xs text-fg-muted">Reading pull requests from GitHub…</p>}
      {shown && prs.length === 0 && <p className="text-xs text-fg-muted">No open pull requests.</p>}
      {shown && prs.length === 0 && <StartingPointHint projectId={projectId} surface="pull_requests" />}
      {prs.length > 0 &&
        GROUPS.map((g) => {
          const mine = prs.filter((pr) => openPrGroup(pr, mushiMode) === g.id)
          if (mine.length === 0) return null
          return (
            <section key={g.id} aria-label={g.title} data-testid={`open-prs-${g.id}`}>
              {/* The page status line already says "N PRs ready to merge": that group's heading is for
                  screen readers only (round 3: the strip and a "Ready to merge" heading one under the other). */}
              <h3 className="flex items-center gap-1.5 text-xs font-semibold text-fg">
                <StatusMark status={GROUP_MARK[g.id]} />
                {g.title}
                <span className="font-normal tabular-nums text-fg-muted">{mine.length}</span>
                <InfoHint content={g.hint} />
              </h3>
              <ListRows aria-label={g.title} className="mt-1">
                {mine.map((pr, i) => (
                  <OpenPullRequestRow key={`${pr.repo}#${pr.number}`} projectId={projectId} mayMerge={mayMerge} pr={pr} showRepo={multiRepo} onMerged={reload} primary={g.id === 'mergeable' && i === 0} mushiMode={mushiMode} />
                ))}
              </ListRows>
            </section>
          )
        })}
      {shown?.hasMore && limit < MAX_LIMIT && (
        <div className="flex flex-wrap items-center gap-2" data-testid="open-prs-more">
          <span className="text-2xs text-fg-muted">Showing the {prs.length} most recently updated.</span>
          <Btn kind="open" glyph="down" size="sm" variant="ghost" loading={list.isValidating && !list.data} onClick={() => setLimit((l) => Math.min(MAX_LIMIT, l + PAGE))}>
            Show more pull requests
          </Btn>
        </div>
      )}
      {footer}
    </Card>
  )
}

/** The fix an open Mushi Mushi fix PR belongs to, in the shape "Ask for changes" reads: the list holds open PRs only. */
function askForChangesFix(projectId: string, pr: OpenPullRequest, fixId: string) {
  return {
    id: fixId,
    project_id: projectId,
    pr_url: pr.url,
    pr_number: pr.number,
    pr_state: pr.draft ? ('draft' as const) : ('open' as const),
    merged_at: null,
  }
}

function OpenPullRequestRow({
  projectId,
  mayMerge,
  pr,
  showRepo,
  onMerged,
  primary,
  mushiMode,
}: {
  projectId: string
  /** False for a viewer: the server refuses their merge, their check and their "Ask for changes". */
  mayMerge: boolean
  pr: OpenPullRequest
  showRepo: boolean
  onMerged: () => void
  /** Mergeable now: Merge is the row's main button; elsewhere it is secondary. */
  primary: boolean
  /** The app's Mushi check setting (ADR 0116); null on a server without it. */
  mushiMode: MushiCheckMode | null
}) {
  const [confirming, setConfirming] = useState(false)
  const [method, setMethod] = useState<MergeMethod>('squash')
  const [merging, setMerging] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [merged, setMerged] = useState(false)
  const [refusal, setRefusal] = useState<MergeRefusal | null>(null)
  const [override, setOverride] = useState(false)
  const [overrideReason, setOverrideReason] = useState('')
  const inFlight = useRef(false)
  const proof = useVerifyItsYou()
  const fixId = pr.review?.fixId ?? null
  const [diffRead, setDiffRead] = useState<DiffReadView | null>(null)
  const [diffOpen, setDiffOpen] = useState(false)
  const loadDiffRead = useCallback(() => {
    if (!fixId) return
    void fetchDiffRead(fixId).then((d) => {
      setDiffRead(d)
      // Read now: a refusal that was only about the read no longer holds.
      if (d && !diffReadBlocksMerge(d)) setRefusal((r) => (r?.gates.every((g) => g.code === 'DIFF_NOT_READ') ? null : r))
    })
  }, [fixId])
  useEffect(() => {
    if (confirming) loadDiffRead()
  }, [confirming, loadDiffRead])
  const unread = diffReadBlocksMerge(diffRead) || refusal?.gates.some((g) => g.code === 'DIFF_NOT_READ') === true
  const blocker = openPrMergeBlocker(pr, mushiMode)
  const blockerWord = mergeBlockerWord(pr, mushiMode)
  // Any linked review still running (the server says which); older servers only send the shown state.
  const reviewPending = pr.review?.pending === true || pr.review?.state === 'queued'
  const ci = prCiChip(pr.checks)
  const ready = openPrGroup(pr, mushiMode) === 'mergeable'
  const standing = prStanding(pr, mushiMode)
  const { checksText } = standing
  // As Sign-offs writes it: "AI: hold", never a bare word beside a button of the same name.
  const verdict = pr.review?.label.replace(/^AI review: /, 'AI: ')

  async function merge() {
    if (inFlight.current) return
    inFlight.current = true
    setMerging(true)
    setError(null)
    const [owner, repo] = pr.repo.split('/')
    const sent = await withPersonProof(
      proof.ask,
      { title: "Verify it's you: merge", action: 'merge a high-risk fix', items: [`#${pr.number} ${pr.title}`], gate: true },
      (withProof) =>
        apiFetchMutate<{ merged: boolean; alreadyMerged: boolean; message?: string }>(
          `/v1/admin/projects/${projectId}/pull-requests/${owner}/${repo}/${pr.number}/merge`,
          {
            method: 'POST',
            // An owner or admin merging past a refused gate sends the reason (ADR 0088).
            body: JSON.stringify({
              ...(override ? { method, override: true, overrideReason: overrideReason.trim() } : { method }),
              ...(withProof ? { personProof: true } : {}),
            }),
          },
        ),
      { upfront: false },
    )
    inFlight.current = false
    setMerging(false)
    if (!sent) return
    const res = sent
    if (res.ok && (res.data?.merged || res.data?.alreadyMerged)) {
      setMerged(true)
      setConfirming(false)
      setRefusal(null)
      onMerged()
      return
    }
    const refused = mergeRefusalFrom(res)
    if (refused && refused.gates.length > 0) {
      setRefusal(refused)
      setError(null)
      return
    }
    setError((res.ok ? res.data?.message : res.error?.message) ?? 'GitHub did not merge the PR.')
  }

  // The stored check in one word, or "Not checked" while the app has it on; the open row holds the rest.
  const mushi = merged || pr.draft ? null : pr.mushiCheck ? mushiCheckState(pr.mushiCheck, mushiMode) : mushiMode && mushiMode !== 'off' ? { word: 'Not checked' as const, tone: 'neutral' as const, line: 'This pull request was open before Mushi check was on.' } : null
  const mushiWhy = pr.mushiCheck && mushi && mushi.word !== 'OK' ? shortReason(mushi.line, pr.mushiCheck) : null
  const linked = pr.mushiCheck != null && typeof window !== 'undefined' && window.location.hash === `#mushi-check-${pr.mushiCheck.id}`

  const linkedId = linked ? pr.mushiCheck!.id : null
  useEffect(() => {
    if (linkedId) document.getElementById(`mushi-check-${linkedId}`)?.scrollIntoView?.({ block: 'center' })
  }, [linkedId])

  // In the row where a line has room for it; under 1024 px in the opened row, so the title keeps its width.
  const askable = mayMerge && !merged && pr.review?.fixId != null
  const askForChanges = askable ? <AskForChanges fix={askForChangesFix(projectId, pr, pr.review!.fixId!)} onDone={onMerged} /> : null

  return (
    <>
    <ListRow
      toggleLabel={`More on #${pr.number} ${pr.title}`}
      defaultOpen={linked}
      mark={<StepLine label={`#${pr.number}`} steps={prSteps(standing, ready)} />}
      title={
        <a href={pr.url} target="_blank" rel="noreferrer" title={pr.title} className="text-fg hover:underline">
          #{pr.number} {withoutBugId(pr.title)}
          <IconExternalLink className="ml-1 inline h-3 w-3" />
        </a>
      }
      sub={
        mushiWhy && mushi && pr.mushiCheck && screensNeedLook(pr.mushiCheck) ? (
          // The closed row cuts its line: the padding keeps the link's focus frame whole.
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 py-1">
            <span className="min-w-0 truncate">{mushiWhy}</span>
            <SeeTheScreens link projectId={projectId} number={pr.number} checkId={pr.mushiCheck.id} />
          </span>
        ) : (mushiWhy ?? (merged ? null : prWaitsFor(standing, ready)))
      }
      meta={
        <>
          {pr.draft && <span title="Draft: mark it ready on GitHub first."><Badge tone="neutral">Draft</Badge></span>}
          {/* What passed is drawn at the row's start; a chip says what did not. */}
          {pr.review && pr.review.state !== 'merge' && (
            <Badge tone={reviewTone({ state: pr.review.state, verdict: pr.review.verdict ?? null })}>
              {pr.review.fixId ? <Link to={fixDeepLinkPath(pr.review.fixId)} className="hover:underline">{verdict}</Link> : verdict}
            </Badge>
          )}
          {mushi && mushi.word !== 'OK' && <span title={mushi.line}><Badge tone={mushi.tone}>Mushi check: {mushi.word}</Badge></span>}
          {ci.optionalFailing && <span title="A check GitHub does not require failed."><Badge tone="neutral">Optional ✕</Badge></span>}
          {ci.label === 'CI passing' ? null : <span title={checksText}><Badge tone={ci.tone}>{ci.label}</Badge></span>}
        </>
      }
      actions={
        <>
          {/* A review path beside Merge (user walk 2026-12-06): the same dialog as the fix panel, for a Mushi Mushi fix PR. */}
          {askable ? <span className="max-lg:hidden">{askForChanges}</span> : null}
          {merged ? (
            <Badge tone="ok">Merged</Badge>
          ) : blocker != null ? (
            // Why is a chip on the row already (Draft, CI failing, a held review), in words in the tooltip and in the open row.
            <span className="whitespace-nowrap text-2xs text-fg-muted" title={blocker} data-testid="open-pr-merge-off">
              Merge off<span className="sr-only"> · {blockerWord ?? 'Blocked'}</span>
            </span>
          ) : !mayMerge ? null : (
            <Btn kind="send" glyph="merge" size="sm" variant={primary && !confirming ? 'primary' : 'ghost'} className="whitespace-nowrap" disabled={merging} aria-expanded={confirming} onClick={() => { setConfirming(true); setError(null); setRefusal(null); setOverride(false); setOverrideReason('') }}>
              Merge
            </Btn>
          )}
        </>
      }
      detail={
        <div className="flex flex-col gap-1.5">
          <p className="text-sm text-fg-secondary wrap-break-word">
            {showRepo ? `${pr.repo} · ` : ''}
            <code>{pr.headRef}</code> → <code>{pr.baseRef}</code>
            {pr.author ? ` · ${pr.author}` : ''} · updated {formatRelative(pr.updatedAt)}
          </p>
          <p className="text-sm text-fg-secondary">
            {checksText.charAt(0).toUpperCase() + checksText.slice(1)}.
            {pr.review ? <>{' '}{pr.review.fixId ? <Link to={fixDeepLinkPath(pr.review.fixId)} className="text-link underline-offset-2 hover:underline">{pr.review.label}</Link> : pr.review.label}.</> : null}
          </p>
          {blocker && !merged ? <p className="text-sm text-fg-secondary">Merge is off. {blocker}</p> : null}
          {askable ? <p className="text-sm lg:hidden">{askForChanges}</p> : null}
          {!merged && !pr.draft && (
            <MushiCheckLine projectId={projectId} repo={pr.repo} number={pr.number} check={pr.mushiCheck} mode={mushiMode} canCheck={mayMerge} onChanged={onMerged} />
          )}
        </div>
      }
    />
    {proof.dialog}
    {(confirming && !merged && blocker == null) || error ? (
    // Under its row, across the list: the confirmation belongs to the button just pressed.
    <li className="border-t-0! pb-2.5 sm:col-span-full">
      {confirming && !merged && blocker == null && (
        <Callout tone="warn">
          <div className="flex flex-col gap-2">
            <HelpNote lead={<>Merge #{pr.number} into {pr.baseRef}?</>} className="text-sm text-fg">
              {reviewPending ? 'Its AI review is still running; Mushi Mushi merges once it finishes, or an owner or admin can merge anyway. ' : ''}Your repository’s CI runs on {pr.baseRef} after the merge; for a mobile app this can start a store release.
            </HelpNote>
            <div className="flex flex-wrap items-end gap-2">
              <SelectField label="Merge method" value={method} disabled={merging} onChange={(e) => setMethod(e.target.value as MergeMethod)}>
                <option value="squash">Squash</option>
                <option value="merge">Merge commit</option>
                <option value="rebase">Rebase</option>
              </SelectField>
              <Btn kind="send" glyph="merge" size="sm" variant="primary" loading={merging} disabled={merging || (unread && fixId != null) || (override && !overrideReason.trim())} onClick={() => void merge()}>
                {merging ? 'Merging…' : override ? 'Merge anyway' : 'Confirm merge'}
              </Btn>
              <Btn kind="quiet" size="sm" variant="ghost" disabled={merging} onClick={() => setConfirming(false)}>
                Cancel
              </Btn>
            </div>
            {unread && (
              <div data-testid="open-pr-diff-read">
                <div className="flex flex-wrap items-center gap-1.5 text-sm">
                  <StatusWord state="needs_you" />
                  {fixId ? (
                    <Btn kind="open" type="button" size="sm" variant="ghost" aria-expanded={diffOpen} onClick={() => setDiffOpen((v) => !v)}>
                      Open the diff to review
                    </Btn>
                  ) : (
                    <a href={`${pr.url}/files`} target="_blank" rel="noreferrer" className="text-link hover:underline">
                      Review the diff on GitHub
                    </a>
                  )}
                  <span className="text-fg-secondary">
                    It touches {diffAreaWords(diffRead?.areas ?? [])}. Confirm merge turns on once a person has read it.
                  </span>
                </div>
                {fixId && diffOpen && <FixDiffReader fixId={fixId} prUrl={pr.url} onRead={loadDiffRead} />}
              </div>
            )}
            {refusal && (
              <MergeGateRefusal
                refusal={refusal}
                override={override}
                reason={overrideReason}
                onOverrideChange={setOverride}
                onReasonChange={setOverrideReason}
              />
            )}
          </div>
        </Callout>
      )}
      {error && <Callout tone="danger">{error}</Callout>}
    </li>
    ) : null}
    </>
  )
}

/** "fix: … (MUSHI-ec70e4b8-…)" without the bug's id: the whole title is the link's tooltip and opens with GitHub. */
function withoutBugId(title: string): string {
  return title.replace(/\s*\(MUSHI-[0-9a-f-]{8,}\)\s*$/i, '')
}
