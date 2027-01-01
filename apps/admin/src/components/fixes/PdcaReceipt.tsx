/**
 * FILE: apps/admin/src/components/fixes/PdcaReceipt.tsx
 * PURPOSE: At-a-glance PDCA receipt for a single auto-fix attempt. Translates
 *          the technical timeline (dispatched / branch / commit / pr / ci /
 *          completed) into the four canonical PDCA stages users actually
 *          recognise: Plan → Do → Check → Act. Each stage shows a stamp
 *          (pending / done / failed) and a one-line proof.
 *
 *          Audit P0 from 2026-04-19: every fix should *show* the loop closing
 *          for the user, not just emit a green status pill.
 */

import { Link } from 'react-router-dom'
import { PDCA_ORDER, PDCA_STAGES, type PdcaStageId } from '../../lib/pdca'
import { isFixMerged } from '../../lib/mergeFix'
import { STAMP_VISUAL, type StageStamp } from '../../lib/pdcaStamp'
import { ACT_BLOCKER_COPY, ACT_BLOCKER_LINK_LABEL, ACT_BLOCKER_STAMP, actBlocker, agentFlaggedFix } from '../../lib/pdcaAct'
import { fixRunStatus } from './fixRunStatus'
import type { FixAttempt } from './types'
import type { FixTimelineEvent } from '../FixGitGraph'
import { fixAgentInSentence } from '../../lib/fixAgentName'
import { Sign } from '../signal/Sign'

interface PdcaReceiptProps {
  fix: FixAttempt
  timeline?: FixTimelineEvent[]
  className?: string
}

interface StageReceipt {
  id: PdcaStageId
  stamp: StageStamp
  proof: string
  link?: { href: string; label: string }
}

export function PdcaReceipt({ fix, timeline, className = '' }: PdcaReceiptProps) {
  const receipts = buildReceipts(fix, timeline ?? [])
  return (
    <ol
      className={`grid grid-cols-2 lg:grid-cols-4 gap-2 ${className}`}
      aria-label="Each step of this fix attempt"
    >
      {PDCA_ORDER.map((id) => {
        const meta = PDCA_STAGES[id]
        const r = receipts[id]
        const v = STAMP_VISUAL[r.stamp]
        return (
          <li
            key={id}
            className={`relative px-2.5 py-2 rounded-md border ${v.shell}`}
            data-stamp={r.stamp}
          >
            <div className="flex items-center gap-1.5 text-2xs font-semibold">
              <span className={`inline-flex h-4 w-4 items-center justify-center rounded-sm font-semibold text-3xs ${meta.badgeBg} ${meta.badgeFg}`}>
                {meta.letter}
              </span>
              <span className={r.stamp === 'idle' ? 'text-fg-faint' : 'text-fg-muted'}>{meta.label}</span>
              <Stamp stamp={r.stamp} />
            </div>
            <p className={`mt-1 text-xs leading-snug line-clamp-2 ${r.stamp === 'idle' ? 'text-fg-faint' : 'text-fg-secondary'}`}>{r.proof}</p>
            {r.link && (
              r.link.href.startsWith('http') ? (
                <a
                  href={r.link.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-1 inline-block text-2xs text-accent hover:text-accent-hover underline-offset-2 hover:underline"
                >
                  {r.link.label}
                </a>
              ) : (
                // In-app paths go through the router so they keep the
                // console's base path (/mushi-mushi/admin/ in production).
                <Link
                  to={r.link.href}
                  className="mt-1 inline-block text-2xs text-accent hover:text-accent-hover underline-offset-2 hover:underline"
                >
                  {r.link.label}
                </Link>
              )
            )}
          </li>
        )
      })}
    </ol>
  )
}

function Stamp({ stamp }: { stamp: StageStamp }) {
  const v = STAMP_VISUAL[stamp]
  return (
    <span
      className={`ml-auto flex items-center gap-1 text-3xs font-semibold ${v.copy}`}
      aria-label={`Status: ${v.label}`}
    >
      <Sign char={v.glyph} />
      {v.label}
    </span>
  )
}

function buildReceipts(
  fix: FixAttempt,
  timeline: FixTimelineEvent[]
): Record<PdcaStageId, StageReceipt> {
  // Two evidence sources: (a) lazily-loaded timeline events, and (b) fields on
  // the FixAttempt record itself which we always have. The receipt should not
  // misreport a stage as "pending" just because the timeline hasn't been
  // expanded — the FixAttempt record is the source of truth for state.
  const has = (kind: FixTimelineEvent['kind']) => timeline.find((e) => e.kind === kind)
  const branched = has('branch') ?? null
  const committed = has('commit') ?? null
  const prOpened = has('pr_opened') ?? null
  const ciResolved = has('ci_resolved') ?? null
  const failedEvent = has('failed') ?? null

  const status = fix.status?.toLowerCase() ?? ''
  const hasBranch = !!fix.branch || !!branched
  const hasPr = !!fix.pr_url || !!prOpened
  const hasFiles = (fix.files_changed?.length ?? 0) > 0 || !!committed
  const ciConclusion = fix.check_run_conclusion?.toLowerCase() ?? null
  const isFailed = status === 'failed' || !!failedEvent
  const isCancelled = fixRunStatus(status) === 'cancelled'
  const shippedOnGithub = isFixMerged(fix)

  // PLAN — the report was classified and Mushi decided to dispatch a fix.
  // If the fix exists at all, planning happened; we only stay "pending" when
  // we genuinely don't know yet (in practice: never).
  const plan: StageReceipt = {
    id: 'plan',
    stamp: 'done',
    proof: `Sent to ${fixAgentInSentence(fix) ?? 'an agent'} from report ${fix.report_id.slice(0, 8)}…`,
    link: { href: `/reports/${fix.report_id}`, label: 'Open source report' },
  }

  // DO — agent ran, branch + commit landed, PR opened.
  let doStamp: StageStamp = 'idle'
  if (hasPr || hasFiles) doStamp = 'done'
  // Before the branch: a run that ended keeps its branch, and nobody works on it any more.
  else if (isFailed) doStamp = 'failed'
  else if (hasBranch && !isCancelled) doStamp = 'pending'
  const filesText = fix.files_changed?.length
    ? `${fix.files_changed.length} file${fix.files_changed.length === 1 ? '' : 's'}`
    : 'no files yet'
  const linesText = fix.lines_changed != null ? ` · ${fix.lines_changed} lines` : ''
  const doReceipt: StageReceipt = {
    id: 'do',
    stamp: doStamp,
    proof: hasPr
      ? `PR opened on ${fix.branch ?? 'branch'} (${filesText}${linesText})`
      : hasFiles
        ? `Commit landed (${filesText}${linesText})`
        : isFailed
          ? `Agent did not finish — ${fix.error ?? 'see error below'}`
          : isCancelled
            ? 'Cancelled before a pull request opened'
            : hasBranch
              ? `Branch ${fix.branch ?? '(unnamed)'} created — agent working`
              : 'Agent has not started yet',
    link: fix.pr_url ? { href: fix.pr_url, label: `PR${fix.pr_number ? ` #${fix.pr_number}` : ''}` } : undefined,
  }

  // CHECK — CI ran. Hard failures (CI red, timeouts) are 'failed'. The
  // agent's own self-flagged "needs review" signal is *not* a failure — it's
  // a request for human attention, so we keep the stamp 'pending' but note it
  // in the proof. This avoids over-flagging fixes that may still merge fine.
  let checkStamp: StageStamp = 'idle'
  if (ciConclusion === 'success') checkStamp = 'done'
  else if (ciConclusion === 'failure' || ciConclusion === 'timed_out') checkStamp = 'failed'
  else if (ciResolved || hasPr) checkStamp = 'pending'
  else if (isFailed && !hasPr) checkStamp = 'idle'
  const reviewSuffix = agentFlaggedFix(fix) ? ' · agent flagged for review' : ''
  const checkProof = ciConclusion
    ? `CI: ${ciConclusion.replace(/_/g, ' ')}${reviewSuffix}`
    : hasPr
      ? `CI running on the PR${reviewSuffix}`
      : 'No PR to verify yet'
  const check: StageReceipt = { id: 'check', stamp: checkStamp, proof: checkProof }

  // ACT — merged + report closed. A merged PR closes the loop unconditionally.
  // A closed PR, red CI or an agent review flag blocks it: none of those may
  // read "Awaiting merge" (see lib/pdcaAct.ts).
  const blocker = actBlocker({ ...fix, pr_url: fix.pr_url ?? prOpened?.detail ?? null })
  let actStamp: StageStamp = 'idle'
  if (shippedOnGithub) actStamp = 'done'
  else if (isFailed) actStamp = 'failed'
  else if (blocker) actStamp = ACT_BLOCKER_STAMP[blocker]
  // Checks can pass on a branch; without a pull request there is nothing to merge.
  else if (hasPr) actStamp = 'pending'
  const actProof = shippedOnGithub
    ? fix.merged_at
      ? 'Merged on GitHub — report closed as merged when the webhook ran'
      : 'Merged on GitHub — loop closed for this PR'
    : isFailed
      ? `Loop blocked — ${fix.error ?? 'fix attempt failed'}`
      : blocker
        ? ACT_BLOCKER_COPY[blocker]
        : actStamp === 'pending'
          ? ciConclusion === 'success'
            ? 'CI passed — awaiting merge from console or GitHub'
            : 'Awaiting merge'
          : isCancelled
            ? 'Nothing to merge'
            : 'Not yet — needs Do + Check first'
  const act: StageReceipt = {
    id: 'act',
    stamp: actStamp,
    proof: actProof,
    link:
      fix.pr_url && !shippedOnGithub && (actStamp === 'pending' || blocker)
        ? { href: fix.pr_url, label: blocker ? ACT_BLOCKER_LINK_LABEL[blocker] : 'View PR on GitHub' }
        : undefined,
  }

  return { plan, do: doReceipt, check, act }
}

/**
 * Helper export for cases where a caller wants the raw receipt shape (e.g.
 * to render a compact strip elsewhere). `StageStamp` is re-exported from
 * `lib/pdcaStamp` so all consumers share one type.
 */
export type { StageReceipt }
