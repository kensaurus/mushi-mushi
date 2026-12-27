/**
 * FILE: apps/admin/src/components/fixes/FixQualityPanel.tsx
 * PURPOSE: A fix's quality gate on /fixes (ADR 0102): who made it (agent,
 *          model, lane), the verdict for its PR's latest checked commit
 *          (Ship / Held / Needs you) with the reasons and every check, what was
 *          not checked, and one main action:
 *            - not merged and held or needs you → "Approve this commit";
 *            - merged → "Revert this fix" (opens a revert PR; the result
 *              lists every step);
 *          plus "Check again" for the PR's current commit.
 *          The main action is an owner's or admin's; a viewer only reads.
 */

import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Btn, Input } from '../ui'
import {
  approveFixQuality,
  CHECK_META,
  loadFixQuality,
  madeByLine,
  recheckFixQuality,
  scoreFixScreens,
  screensCoverageLine,
  screensRenamedNote,
  revertFix,
  VERDICT_META,
  type FixQualityView,
  type RollbackResult,
} from '../../lib/qualityGate'
import { LINK_ACCENT } from '../../lib/chipTone'
import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'
import { useFollowRun } from '../../lib/useFollowRun'
import { RunLine } from '../signal/RunLine'
import { HelpNote } from '../ui/HelpNote'
import { RollbackResultView } from './RollbackResultView'

interface Props {
  fixId: string
}

/** A capture waits for a worker and then serves the app twice, so it may take a while. */
const CAPTURE_LIMIT_MS = 30 * 60_000

export function FixQualityPanel({ fixId }: Props) {
  const [view, setView] = useState<FixQualityView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<null | 'recheck' | 'approve' | 'revert' | 'score'>(null)
  const [confirmRevert, setConfirmRevert] = useState(false)
  // Why it is reverted: required, kept in the audit log.
  const [revertReason, setRevertReason] = useState('')
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null)
  const [result, setResult] = useState<RollbackResult | null>(null)
  /** False: a capture of this commit was already waiting when the button was pressed. */
  const [queuedNow, setQueuedNow] = useState(true)

  const load = useCallback(async () => {
    const res = await loadFixQuality(fixId)
    if (res.ok && res.data) {
      setView(res.data)
      setError(null)
    } else {
      setError(res.error?.message ?? 'could not load')
    }
  }, [fixId])

  // The capture is done once the screens check says something else, or is about another commit.
  const screensNow = view?.quality ? `${view.quality.headSha} ${JSON.stringify(view.quality.checks.find((c) => c.id === 'screens') ?? null)}` : null
  const { state: capture, start: followCapture, clear: stopFollowing } = useFollowRun({ mark: view ? screensNow : undefined, read: () => void load(), limitMs: CAPTURE_LIMIT_MS })

  const { canEditProject, projectRole } = useEntitlements()
  const manage = mayManageActiveOrg(projectRole)

  useEffect(() => {
    setView(null)
    setResult(null)
    setNotice(null)
    setConfirmRevert(false)
    stopFollowing()
    void load()
  }, [load, stopFollowing])

  const recheck = async () => {
    setBusy('recheck')
    setNotice(null)
    const res = await recheckFixQuality(fixId)
    setBusy(null)
    if (res.ok && res.data) {
      setView((v) => (v ? { ...v, quality: res.data!.quality, policy: res.data!.policy } : v))
      setNotice({ ok: true, message: 'Checked the latest commit just now.' })
    } else {
      setNotice({ ok: false, message: res.error?.message ?? 'The check could not run.' })
    }
  }

  // ADR 0112: capture this fix's base and head on the app's worker now (again, when this commit was captured).
  const score = async (again: boolean) => {
    setBusy('score')
    setNotice(null)
    const res = await scoreFixScreens(fixId, again)
    setBusy(null)
    if (res.ok && res.data) {
      setQueuedNow(res.data.queued)
      followCapture(screensNow)
    } else {
      setNotice({ ok: false, message: res.error?.message ?? "The capture could not be queued." })
    }
  }

  const approve = async () => {
    if (!view?.quality) return
    setBusy('approve')
    setNotice(null)
    const res = await approveFixQuality(fixId, view.quality.headSha)
    setBusy(null)
    if (res.ok && res.data?.quality) {
      setView((v) => (v ? { ...v, quality: res.data!.quality } : v))
      setNotice({ ok: true, message: 'Approved. "Decide for me" may queue this commit now; a new commit is checked again.' })
    } else {
      setNotice({ ok: false, message: res.error?.message ?? 'Could not approve it.' })
    }
  }

  const revert = async (alsoUndo: string[] = []) => {
    setBusy('revert')
    setConfirmRevert(false)
    setResult(null)
    const res = await revertFix(fixId, revertReason.trim(), alsoUndo)
    setBusy(null)
    if (res.ok && res.data) {
      setResult(res.data)
      void load()
    } else {
      setResult({ ok: false, headline: res.error?.message ?? 'The revert could not start.', steps: [], revertPrUrl: null, deployRunUrl: null })
    }
  }

  if (error && !view) {
    return (
      <p className="text-xs text-fg-muted" data-testid="fix-quality-error">
        Quality gate: could not load ({error}).{' '}
        <button type="button" className="text-accent-foreground underline underline-offset-2" onClick={() => void load()}>
          Try again
        </button>
      </p>
    )
  }
  if (!view) return <p className="text-xs text-fg-faint">Loading the quality gate…</p>

  const q = view.quality
  const meta = q ? VERDICT_META[q.verdict] : null
  // A reason or a not-checked note that only repeats a check's own detail is said once, in that check.
  const inChecks = new Set((q?.checks ?? []).filter((c) => c.status !== 'pass' && c.status !== 'not_needed').map((c) => c.detail))
  const reasons = (q?.reasons ?? []).filter((r) => !inChecks.has(r))
  const notChecked = (q?.notChecked ?? []).filter((n) => !inChecks.has(n))
  // This commit already has a base/head capture (its screens check carries pair evidence): offer Score again.
  const screensPaired = q?.checks.some((c) => c.id === 'screens' && screensCoverageLine(c.evidence) !== null) ?? false
  const stopped = q && q.verdict !== 'ship' && !q.approvedAt
  const showApprove = manage && !view.merged && !!stopped
  const showRevert = manage && view.merged && view.canRevert && !result?.revertPrUrl
  // A screen change nobody compared yet: scoring it is the main action, approving it blind is not (ADR 0112).
  const scoreFirst = !view.merged && !!q && q.uiTouched && q.verdict === 'needs_you' && !screensPaired
    && q.checks.some((c) => c.id === 'screens' && (c.status === 'not_checked' || c.status === 'needs_person'))
  const scoreButton = canEditProject && !view.merged && (!q || q.uiTouched) && (
    <Btn kind="run"
      size="sm"
      variant={scoreFirst ? undefined : 'ghost'}
      onClick={() => void score(!!screensPaired)}
      loading={busy === 'score'}
      disabled={busy !== null || capture === 'running'}
      title="Serve this fix's base and head on the app's worker and compare the same pages"
      data-testid="fix-quality-score-screens"
      data-main={scoreFirst ? 'true' : undefined}
    >
      {screensPaired ? 'Score screens again' : "Score this fix's screens"}
    </Btn>
  )

  return (
    <section aria-label="Quality gate" data-testid="fix-quality" className="space-y-1.5 border-t border-rule-subtle pt-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h4 className="text-xs font-medium text-fg">Quality gate</h4>
          <p className="text-xs text-fg-muted" data-testid="fix-quality-made-by">
            Made by {madeByLine(view.madeBy)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {scoreFirst && scoreButton}
          {showApprove && (
            <Btn kind="send" glyph="check" size="sm" variant={scoreFirst ? 'ghost' : undefined} onClick={() => void approve()} loading={busy === 'approve'} disabled={busy !== null} data-testid="fix-quality-approve">
              Approve this commit
            </Btn>
          )}
          {showRevert && !confirmRevert && (
            <Btn kind="send" glyph="undo" size="sm" variant="danger" onClick={() => setConfirmRevert(true)} disabled={busy !== null} data-testid="fix-quality-revert">
              Revert this fix
            </Btn>
          )}
          {!scoreFirst && scoreButton}
          {canEditProject && !view.merged && (
            <Btn kind="run" size="sm" variant="ghost" onClick={() => void recheck()} loading={busy === 'recheck'} disabled={busy !== null} title="Check the pull request's latest commit again now">
              Check again
            </Btn>
          )}
        </div>
      </div>

      {!view.installed && <p className="text-xs text-fg-muted">The quality gate is not set up on this server yet.</p>}
      {view.installed && view.policy.mode === 'off' && <p className="text-xs text-fg-muted">The quality gate is off for this app (Fixes → Merge queue → Quality gate).</p>}
      {view.installed && view.policy.mode === 'warn' && <p className="text-xs text-fg-muted">Warn only: this verdict is shown but stops nothing (Fixes → Merge queue → Quality gate).</p>}

      {q && meta ? (
        <div className="space-y-1" data-testid="fix-quality-verdict" data-verdict={q.verdict}>
          <div className="flex flex-wrap items-center gap-1.5 text-2xs">
            <Badge tone={meta.tone} icon={meta.glyph} className="shrink-0">
              {meta.word}
            </Badge>
            <span className="text-fg-secondary">{q.approvedAt ? 'A person approved this commit.' : meta.sentence}</span>
            <span className="text-fg-faint">
              commit <code>{q.headSha.slice(0, 7)}</code>
            </span>
          </div>
          {q.verdict !== 'ship' && reasons.length > 0 && (
            <ul className="list-disc pl-4 text-2xs text-fg-secondary" data-testid="fix-quality-reasons">
              {reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          )}
          <ul className="space-y-0.5" aria-label="Checks">
            {q.checks.map((c) => {
              const cm = CHECK_META[c.status]
              return (
                <li key={c.id} className="text-2xs leading-snug" data-testid={`fix-quality-check-${c.id}`} data-status={c.status}>
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                    {c.status === 'not_needed' ? (
                      // A check that did not apply is plain text: a bordered chip read like a button (2026-12-05).
                      <span className="shrink-0 text-fg-faint" data-testid={`fix-quality-check-${c.id}-word`}>
                        {cm.word}:
                      </span>
                    ) : (
                      <Badge tone={cm.tone} icon={cm.glyph} className="shrink-0">
                        {cm.word}
                      </Badge>
                    )}
                    <span className="text-fg-secondary">{c.label}</span>
                  </div>
                  {c.status !== 'pass' && c.status !== 'not_needed' && <p className="mt-0.5 text-fg-muted wrap-anywhere">{c.detail}</p>}
                  {screensRenamedNote(c) && (
                    <p className="mt-0.5 text-fg-muted wrap-anywhere" data-testid="fix-quality-screens-renamed">
                      {screensRenamedNote(c)}
                    </p>
                  )}
                  {c.id === 'screens' && screensCoverageLine(c.evidence) ? (
                    <p className="mt-0.5 text-fg-faint" data-testid="fix-quality-screens-coverage">
                      {screensCoverageLine(c.evidence)}
                    </p>
                  ) : null}
                </li>
              )
            })}
          </ul>
          {notChecked.length > 0 && (
            <p className="text-xs text-fg-muted" data-testid="fix-quality-not-checked">
              Not checked: {notChecked.join(' ')}
            </p>
          )}
        </div>
      ) : (
        view.installed && (
          <p className="text-xs text-fg-muted" data-testid="fix-quality-unchecked">
            Not checked yet. Mushi checks a fix before "Decide for me" queues it{view.merged || !canEditProject ? '' : ', or press Check again'}.
          </p>
        )
      )}

      {view.mergedVia && (
        <p className="text-xs text-fg-muted">
          Shipped inside batch{' '}
          {view.mergedVia.url ? (
            <a href={view.mergedVia.url} target="_blank" rel="noopener noreferrer" className="text-accent-foreground underline underline-offset-2">
              #{view.mergedVia.number}
            </a>
          ) : (
            `#${view.mergedVia.number}`
          )}
          .
        </p>
      )}
      {view.revert?.url && !result && (
        <p className="text-xs text-fg-muted" data-testid="fix-quality-revert-open">
          A revert is {view.revert.state === 'pr_merged' ? 'merged' : 'open'}:{' '}
          <a href={view.revert.url} target="_blank" rel="noopener noreferrer" className="text-accent-foreground underline underline-offset-2">
            open the revert PR ↗
          </a>
        </p>
      )}

      {confirmRevert && (
        <div className="space-y-1 rounded-sm border border-danger/40 p-2 text-2xs" data-testid="fix-quality-revert-confirm">
          {/* The question this confirm asks stays visible (text walls round 3, regression fix). */}
          <HelpNote lead={<>Open a PR that puts this fix&apos;s files back? Nothing changes until you merge it.</>}>
              The pull request puts this fix&apos;s files back as they were before it merged. Nothing changes until you merge that pull request on GitHub.
              {view?.mergedVia ? ' It shipped in a batch: Mushi Mushi first checks whether another fix of that batch changed the same files, and asks again if so.' : ''}
            </HelpNote>
          <Input
            id="fix-quality-revert-reason"
            label="Why revert it? (kept in the audit log)"
            value={revertReason}
            onChange={(e) => setRevertReason(e.target.value)}
            maxLength={300}
            data-testid="fix-quality-revert-reason"
          />
          <div className="flex gap-1.5">
            <Btn kind="send" size="sm" variant="danger" disabled={revertReason.trim().length < 3} onClick={() => void revert()} loading={busy === 'revert'} data-testid="fix-quality-revert-go">
              Open the revert PR
            </Btn>
            <Btn kind="quiet" size="sm" variant="ghost" onClick={() => setConfirmRevert(false)}>
              Keep the fix
            </Btn>
          </div>
        </div>
      )}
      {result && <RollbackResultView result={result} testId="fix-revert-result" />}
      {result?.needsConfirm && result.alsoUndoes && result.alsoUndoes.length > 0 && (
        <div className="space-y-1 rounded-sm border border-danger/40 p-2 text-2xs" data-testid="fix-quality-revert-also">
          <p className="text-fg">Reverting this fix also undoes:</p>
          <ul className="list-disc space-y-0.5 pl-4">
            {result.alsoUndoes.map((o) => (
              <li key={o.id} data-testid={`fix-quality-revert-also-${o.id}`}>
                {o.prUrl ? (
                  <a href={o.prUrl} target="_blank" rel="noopener noreferrer" className="text-accent-foreground underline underline-offset-2">{o.title}</a>
                ) : (
                  o.title
                )}{' '}
                <span className="text-fg-muted">({o.files.join(', ')})</span>
              </li>
            ))}
          </ul>
          <div className="flex gap-1.5">
            <Btn kind="send" glyph="undo" size="sm" variant="danger" onClick={() => void revert(result.alsoUndoes!.map((o) => o.id))} loading={busy === 'revert'} data-testid="fix-quality-revert-also-go">
              Revert them together
            </Btn>
            <Btn kind="quiet" size="sm" variant="ghost" onClick={() => setResult(null)}>
              Keep them
            </Btn>
          </div>
        </div>
      )}

      <RunLine
        testId="fix-quality-capture"
        state={capture}
        runningMark="waiting"
        running={queuedNow ? "Queued: a worker of this app serves this fix's two versions and compares the pages." : 'A capture of this commit is already waiting for a worker.'}
        ended={{ status: 'idle', text: 'The screens are compared. The result is in the checks above.' }}
        late={<>No result yet. A worker of this app has to be on: <Link to="/pipeline?tab=workers" className={LINK_ACCENT}>see Workers</Link>.</>}
      />
      {notice && (
        <p role="status" data-testid="fix-quality-notice" className={`text-xs ${notice.ok ? 'text-fg-secondary' : 'text-warn'}`}>
          <span aria-hidden="true">{notice.ok ? '✓ ' : '! '}</span>
          {notice.message}
        </p>
      )}
    </section>
  )
}
