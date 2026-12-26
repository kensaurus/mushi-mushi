/**
 * FILE: apps/admin/src/components/fixes/FixGateChecklist.tsx
 * PURPOSE: The merge checks for a fix's current PR head (Plan 024, ADR 0035):
 *          each gate as glyph + word + label (never colour alone), what to do
 *          when one has not passed, whether Mushi merged it on its own, and
 *          anything that broke after the merge with its revert PR. "Re-check"
 *          asks the server to evaluate the head again now.
 */

import { useCallback, useEffect, useState } from 'react'
import { Badge, Btn } from '../ui'
import type { StatusSeverity } from '../../lib/chipTone'
import { useEntitlements } from '../../lib/useEntitlements'
import { fetchFixVerification, recheckFixVerification } from '../../lib/fixVerification'
import { useFollowRun } from '../../lib/useFollowRun'
import type { FixVerification } from '../../lib/verifyTypes'
import { RunLine } from '../signal/RunLine'
import { autoMergeView, gateStatusMeta, gatesSummary, regressionLabel, revertLine } from '../../lib/verifyView'

function StatusChip({ glyph, word, tone }: { glyph: string; word: string; tone: StatusSeverity }) {
  return (
    <Badge tone={tone} icon={glyph} className="shrink-0">
      {word}
    </Badge>
  )
}

interface Props {
  fixId: string
}

/** The server looks again by itself every 10 minutes, so a re-check it lost is made up for. */
const RECHECK_LIMIT_MS = 5 * 60_000

export function FixGateChecklist({ fixId }: Props) {
  const { canEditProject } = useEntitlements()
  const [verification, setVerification] = useState<FixVerification | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [rechecking, setRechecking] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    const res = await fetchFixVerification(fixId)
    if (!quiet) setLoading(false)
    if (res.ok) {
      setVerification(res.verification)
      setError(null)
    } else if (!quiet) {
      setError(res.error)
    }
  }, [fixId])
  // The server only queues a re-check: it has ended once the gates carry another time.
  const checkedAt = verification?.evaluatedAt ?? null
  const { state: recheckState, start: followRecheck, clear: stopFollowing } = useFollowRun({ mark: checkedAt, read: () => void load(true), limitMs: RECHECK_LIMIT_MS })

  useEffect(() => {
    setVerification(null)
    setRefused(null)
    stopFollowing()
    void load()
  }, [load, stopFollowing])

  const recheck = async () => {
    setRechecking(true)
    setRefused(null)
    stopFollowing()
    const res = await recheckFixVerification(fixId)
    setRechecking(false)
    if (res.ok) {
      setVerification(res.verification)
      setError(null)
      followRecheck(checkedAt)
    } else {
      setRefused(res.error)
    }
  }

  const gates = verification?.gates ?? []
  const autoMerge = verification ? autoMergeView(verification.autoMerge.state, verification.autoMerge.detail) : null
  const shortSha = verification?.headSha ? verification.headSha.slice(0, 7) : null

  return (
    <section
      aria-label="Merge checks"
      data-testid="fix-gate-checklist"
      className="space-y-1.5 rounded-sm border border-edge-subtle bg-surface p-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h4 className="text-xs font-medium text-fg">Merge checks</h4>
          {verification && (
            <p className="text-xs text-fg-muted" data-testid="fix-gate-summary">
              {gatesSummary(gates)}
              {shortSha ? (
                <>
                  {' '}
                  on commit <code>{shortSha}</code>
                </>
              ) : null}
            </p>
          )}
        </div>
        {canEditProject && <Btn kind="run"
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void recheck()}
          disabled={rechecking || loading || recheckState === 'running'}
          loading={rechecking}
          title="Check this pull request's latest commit again now"
        >
          Re-check
        </Btn>}
      </div>

      {loading && !verification && !error && <p className="text-xs text-fg-faint">Loading the merge checks…</p>}
      {error && !verification && (
        <p className="text-xs text-fg-muted">
          Merge checks: could not load ({error}).{' '}
          <button
            type="button"
            className="text-accent-foreground underline underline-offset-2"
            onClick={() => void load()}
          >
            Try again
          </button>
        </p>
      )}
      {!loading && !error && !verification && (
        // A "Not checked" reason stays on screen (T6; text walls round 3, regression fix).
        <p className="text-xs text-fg-secondary" data-testid="fix-gate-unchecked">
          Not checked yet: it runs once the AI review has checked the latest commit.
        </p>
      )}

      {gates.length > 0 && (
        <ul className="space-y-1" aria-label="Checks">
          {gates.map((g) => {
            const meta = gateStatusMeta(g.status)
            return (
              <li key={g.id} data-testid={`fix-gate-${g.id}`} className="text-2xs leading-snug">
                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                  <StatusChip glyph={meta.glyph} word={meta.word} tone={meta.tone} />
                  <span className="text-fg-secondary">{g.label}</span>
                </div>
                {g.status !== 'pass' && g.detail && <p className="mt-0.5 text-fg-muted">{g.detail}</p>}
              </li>
            )
          })}
        </ul>
      )}

      {autoMerge && (
        <div className="text-2xs" data-testid="fix-gate-auto-merge">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-fg-faint">Automatic merge:</span>
            <StatusChip glyph={autoMerge.glyph} word={autoMerge.word} tone={autoMerge.tone} />
          </div>
          <p className="mt-0.5 text-fg-muted">{autoMerge.sentence}</p>
        </div>
      )}

      {verification && verification.regressions.length > 0 && (
        <div className="text-2xs" data-testid="fix-gate-regressions">
          <p className="font-medium text-fg">After the merge</p>
          <ul className="mt-0.5 space-y-1">
            {verification.regressions.map((r) => {
              const revert = revertLine(r.revertState)
              return (
                <li key={r.id} className="leading-snug">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {r.revertState === 'needs_person' ? (
                      <StatusChip glyph="?" word="Check" tone="warn" />
                    ) : (
                      <StatusChip glyph="⚠" word="Broke" tone="danger" />
                    )}
                    <span className="text-fg-secondary">{regressionLabel(r.signal)}</span>
                  </div>
                  {r.detail && <p className="mt-0.5 text-fg-muted">{r.detail}</p>}
                  {revert && <p className="mt-0.5 text-fg-muted">{revert}</p>}
                  {r.revertPrUrl && (
                    <a
                      href={r.revertPrUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-accent-foreground underline underline-offset-2"
                    >
                      Open the revert PR ↗
                    </a>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      <RunLine
        testId="fix-gate-notice"
        state={refused ? 'ended' : recheckState}
        running="Checking the latest commit now. This takes a few minutes."
        ended={refused ? { status: 'failed', text: refused } : { status: 'idle', text: 'Checked again just now.' }}
        late="No new result yet. Mushi Mushi also checks by itself every 10 minutes."
      />
    </section>
  )
}
