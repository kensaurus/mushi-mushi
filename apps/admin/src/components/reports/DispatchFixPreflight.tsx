// mushi-ui: intentional overlay — not Modal/Drawer (reason: fixed-position preflight popover anchored to dispatch button in dense table rows)
/**
 * FILE: apps/admin/src/components/reports/DispatchFixPreflight.tsx
 * PURPOSE: Replaces the bare "Start a fix" button with a confirm
 *          popover that answers the user's "what does this button do?"
 *          question BEFORE we queue a worker. Inspired by Linear's
 *          create-PR confirm step and Vercel's deploy-preview dialog --
 *          the cheapest pre-commit is the one that requires no read
 *          of docs.
 *
 *          The popover stays inline (no full-screen modal) so dense
 *          triage sessions don't lose context. Once the user
 *          confirms, the parent's `onDispatch` runs and the row's
 *          existing "Dispatching..." state takes over.
 *
 *          Prerequisites checklist (May 2026): the popover now reads
 *          `usePreflight()` and renders each missing requirement with a
 *          deep-link "Fix this →" button. The Queue button is hard-
 *          blocked when any check fails, replacing the previous flow
 *          where the user discovered the gap only after a 500 came back
 *          from the dispatch endpoint (AUTOFIX_DISABLED / skipped due
 *          to indexing off, etc.).
 */

import { type CSSProperties, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import type { PreflightCheck, PreflightState } from '../../lib/useDispatchPreflight'
import { CHIP_TONE } from '../../lib/chipTone'
import { Badge, Btn, btnClassName, IntentDot } from '../ui'
import { HelpNote } from '../ui/HelpNote'

interface Props {
  busy: boolean
  severity: string | null
  blastRadius: number
  confidence: number | null
  onConfirm: () => void
  onOpenDetail?: () => void
  preflight?: PreflightState
  /** GitHub repo URL the fix PR will land on. Sourced from platform integrations. */
  repoUrl?: string | null
  /** Table row — shorter label, width-constrained trigger. Card = phone row, same label, 44px target. */
  variant?: 'default' | 'table' | 'card'
  /** Why this report cannot be dispatched (e.g. a feature request), from
   *  `dispatchBlock()` — the same gate the report page uses. */
  blockReason?: string | null
}

const POPOVER_PAD = 10

function clamp(n: number, min: number, max: number): number {
  return Math.min(Math.max(n, min), max)
}

export function DispatchFixPreflight({
  busy,
  severity,
  blastRadius,
  confidence,
  onConfirm,
  onOpenDetail,
  preflight,
  repoUrl,
  variant = 'default',
  blockReason = null,
}: Props) {
  const [open, setOpen] = useState(false)
  const [popoverStyle, setPopoverStyle] = useState<CSSProperties>({})
  const popoverId = useId()
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)

  // Compute position: fixed so the popover escapes overflow:auto + mask-image
  // on the scroll container and is never clipped inside the reports table.
  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const popW = popoverRef.current?.offsetWidth ?? 416
    const popH = popoverRef.current?.offsetHeight ?? 480
    const vw = window.innerWidth
    const vh = window.innerHeight
    const GAP = 4

    let top = rect.bottom + GAP
    // Right-align the popover with the trigger button's right edge.
    let left = rect.right - popW

    if (left < POPOVER_PAD) left = POPOVER_PAD
    if (left + popW > vw - POPOVER_PAD) left = vw - popW - POPOVER_PAD
    if (top + popH > vh - POPOVER_PAD) top = rect.top - popH - GAP
    top = clamp(top, POPOVER_PAD, Math.max(POPOVER_PAD, vh - popH - POPOVER_PAD))

    setPopoverStyle({ position: 'fixed', top, left, zIndex: 10_000 })
  }, [])

  useLayoutEffect(() => {
    if (!open) return
    updatePosition()
    const raf = requestAnimationFrame(updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    window.addEventListener('resize', updatePosition)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('scroll', updatePosition, true)
      window.removeEventListener('resize', updatePosition)
    }
  }, [open, updatePosition])

  useEffect(() => {
    if (!open) return
    const onDocClick = (e: MouseEvent) => {
      const t = e.target as Node | null
      if (!t) return
      if (popoverRef.current?.contains(t)) return
      if (triggerRef.current?.contains(t)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    window.addEventListener('mousedown', onDocClick)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDocClick)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const highBlast = blastRadius >= 3
  const lowConfidence = confidence != null && confidence < 0.6
  const sevHigh = severity === 'critical' || severity === 'high'

  // Preflight blocks the dispatch *before* it leaves the browser so the
  // user never sees `AUTOFIX_DISABLED` or a silent `skipped` outcome.
  // When no preflight prop is passed (legacy callers), the popover keeps
  // its old "always enabled" behaviour — so embedding pages can opt in
  // incrementally.
  const failingChecks = preflight?.failing ?? []
  const preflightBlocked = !!preflight && (!preflight.loading && !preflight.ready)
  const queueBlocked = preflightBlocked || Boolean(blockReason)

  const handleConfirm = () => {
    if (queueBlocked) return
    setOpen(false)
    onConfirm()
  }

  // `card` is the phone row: the table's short label on a 44px touch target.
  const isTable = variant === 'table' || variant === 'card'
  const isCard = variant === 'card'
  const triggerLabel = busy
    ? isTable
      ? 'Sending…'
      : 'Starting…'
    : isTable
      ? 'Fix →'
      : 'Start a fix →'

  return (
    <div className={isTable ? 'inline-flex min-w-0 max-w-full shrink-0' : 'inline-flex'}>
      <button
        type="button"
        ref={triggerRef}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={popoverId}
        onClick={(e) => {
          e.stopPropagation()
          if (busy) return
          setOpen((v) => !v)
        }}
        disabled={busy}
        // Fix is the red intent (lib/actionIntent.ts): the same hue as a Critical chip. In a row
        // (table, card) it is the quiet button every row has, with a red dot (ADR 0081); the
        // bug page keeps the red fill.
        className={btnClassName({
          ...(isTable ? { variant: 'ghost' as const } : { intent: 'fix' as const }),
          size: isCard ? 'md' : 'sm',
          className: `shrink-0 disabled:cursor-wait ${isCard ? 'min-h-11 px-3' : isTable ? 'max-w-full truncate' : ''}`,
        })}
      >
        {isTable ? <IntentDot intent="fix" /> : null}
        <span className="truncate">{triggerLabel}</span>
      </button>

      {open && typeof document !== 'undefined' && createPortal(
        <div
          id={popoverId}
          ref={popoverRef}
          role="dialog"
          aria-label="Start a fix"
          onClick={(e) => e.stopPropagation()}
          style={popoverStyle}
          // mushi-mushi-allowlist: hand-rolled surface (cn/template; not Card tile)
          className="w-[min(26rem,calc(100vw-1.25rem))] max-h-[min(32rem,calc(100vh-1.25rem))] overflow-y-auto rounded-md border border-edge-subtle bg-surface-raised shadow-xl p-3 text-left"
        >
          <div className="flex items-center justify-between gap-2 mb-1">
            <div className="text-xs font-medium text-fg">
              Start a fix
            </div>
            {repoUrl && (() => {
              // Extract owner/repo from the URL for a compact display
              const match = repoUrl.match(/github\.com\/([^/]+\/[^/]+)/i)
              const shortName = match?.[1] ?? repoUrl.replace(/^https?:\/\//, '')
              return (
                <Badge tone="neutral" className="font-mono font-normal" title={`PR will land on ${repoUrl}`} icon="📂">
                  {shortName}
                </Badge>
              )
            })()}
          </div>
          {/* What the dispatch does, inside its confirm: one visible line (text walls round 3, regression fix). */}
          <p className="text-2xs text-fg-secondary">Opens a draft PR on a new branch; you review and merge it.</p>
          <HelpNote>
            We&apos;ll queue a Mushi Mushi fix-worker that reads your repo, picks the
            file it thinks owns this bug, and drafts a pull request on a new
            feature branch.{' '}
            <span className="text-fg-faint">
              You stay in control: a fix opens a draft PR; you review and merge in the console or on GitHub.
            </span>
          </HelpNote>

          <ul className="mt-2 space-y-1 text-2xs text-fg-secondary">
            <li className="flex items-start gap-1">
              <span aria-hidden="true" className="text-fg-faint mt-0.5">→</span>
              <span>
                {/* The table row does not stream progress (it queues and
                    reloads); the report page and the Fixes page do. */}
                <span className="font-medium">
                  {isTable ? 'Progress shows on the Fixes page.' : 'Status streams here.'}
                </span>{' '}
                <span className="text-fg-muted">
                  Queued → running → PR ready (typically 2–6 minutes).
                </span>
              </span>
            </li>
            <li className="flex items-start gap-1">
              <span aria-hidden="true" className="text-fg-faint mt-0.5">→</span>
              <span>
                <span className="font-medium">PR lands on a branch</span>{' '}
                <span className="text-fg-muted">
                  named <code className="font-mono">mushi/fix-&lt;report-id&gt;</code>.
                </span>
              </span>
            </li>
            <li className="flex items-start gap-1">
              <span aria-hidden="true" className="text-fg-faint mt-0.5">→</span>
              <span>
                <span className="font-medium">No CI side effects.</span>{' '}
                <span className="text-fg-muted">
                  Draft PR — your branch protection rules still gate the merge.
                </span>
              </span>
            </li>
          </ul>

          {blockReason ? (
            <p className="mt-2 text-2xs text-fg-secondary" data-testid="dispatch-block-reason">
              {blockReason}
            </p>
          ) : null}

          {preflight && (
            <PreflightChecklist
              loading={preflight.loading}
              checks={preflight.checks}
              failing={failingChecks}
              onClose={() => setOpen(false)}
            />
          )}

          {(highBlast || lowConfidence || sevHigh) && (
            <div className="mt-2 rounded-sm p-2 text-2xs bg-warn-muted/50 text-warn-foreground border border-warn/25">
              <div className="font-medium mb-0.5">Heads up:</div>
              <ul className="space-y-0.5">
                {highBlast && (
                  <li>
                    This bug was felt by {blastRadius} distinct users — a single fix
                    attempt closes the whole group.
                  </li>
                )}
                {lowConfidence && (
                  <li>
                    The diagnosis was unsure of the cause. The worker may pick the wrong
                    file, so review the diff carefully.
                  </li>
                )}
                {sevHigh && (
                  <li>
                    Severity is {severity}. Consider reading the breadcrumbs first.
                  </li>
                )}
              </ul>
            </div>
          )}

          <div className="mt-3 flex items-center justify-between gap-2">
            {onOpenDetail ? (
              <Btn kind="open"
                type="button"
                variant="ghost"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation()
                  setOpen(false)
                  onOpenDetail()
                }}
                className="underline underline-offset-2 px-0"
              >
                Read first
              </Btn>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-1.5">
              <Btn kind="quiet"
                type="button"
                variant="ghost"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation()
                  setOpen(false)
                }}
              >
                Cancel
              </Btn>
              <Btn kind="fix"
                type="button"
                size="sm"
                variant="primary"
                disabled={queueBlocked}
                onClick={(e) => {
                  e.stopPropagation()
                  handleConfirm()
                }}
                title={
                  blockReason
                    ? blockReason
                    : preflightBlocked
                      ? `Fix the ${failingChecks.length} prerequisite${failingChecks.length === 1 ? '' : 's'} above first`
                      : undefined
                }
              >
                {blockReason ? 'Cannot start a fix yet' : preflightBlocked ? 'Resolve prerequisites first' : 'Queue fix worker →'}
              </Btn>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}

/** Live preflight checklist rendered inside the dispatch popover. */
function PreflightChecklist({
  loading,
  checks,
  failing,
  onClose,
}: {
  loading: boolean
  checks: PreflightCheck[]
  failing: PreflightCheck[]
  onClose: () => void
}) {
  if (loading) {
    return (
      <div className="mt-2 rounded-sm border border-edge bg-surface-overlay/40 p-2 text-2xs text-fg-muted">
        Checking prerequisites…
      </div>
    )
  }
  if (failing.length === 0) {
    return (
      <div className={`mt-2 rounded-sm ${CHIP_TONE.ok} p-2 text-2xs`}>
        <div className="flex items-center gap-1.5">
          <CheckIcon />
          <span className="font-medium">All {checks.length} prerequisites met</span>
        </div>
      </div>
    )
  }
  return (
    <div className="mt-2 rounded-sm border border-danger/30 bg-danger-muted/15 p-2 text-2xs">
      <div className="font-medium text-danger mb-1">
        Can&apos;t dispatch yet — {failing.length} prerequisite{failing.length === 1 ? '' : 's'} missing:
      </div>
      <ul className="space-y-1.5">
        {failing.map((c) => (
          <li key={c.key} className="flex items-start gap-1.5">
            <span aria-hidden="true" className="text-danger mt-0.5 shrink-0">✕</span>
            <div className="flex-1 min-w-0">
              <div className="font-medium text-fg">{c.label}</div>
              <div className="text-fg-muted text-pretty">{c.hint}</div>
              <Link
                to={c.fixHref}
                onClick={onClose}
                className="inline-block mt-0.5 text-accent hover:text-accent-hover underline-offset-2 hover:underline"
              >
                Fix this →
              </Link>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

function CheckIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M2 6.5L4.5 9L10 3.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
