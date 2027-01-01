/**
 * FILE: apps/admin/src/components/Modal.tsx
 * PURPOSE: Single overlay/dialog primitive every modal in the admin uses.
 *
 *          Replaces the 5+ hand-rolled overlay snippets that each duplicated
 *          the same Tailwind string (ConfirmDialog/DialogShell,
 *          PromptEditorModal, PromptDiffModal, GroupsPanel merge,
 *          HelpOverlay). Those all suffered the same viewport bug: no
 *          max-height + no inner scroll, so on short screens the card
 *          clipped below the fold.
 *
 *          Design:
 *            - `dvh` (not `vh`) so mobile Safari's dynamic URL bar doesn't
 *              push the panel below the viewport.
 *            - `flex flex-col` + `min-h-0` on the body so the scroll lives
 *              inside the panel, never the page.
 *            - Focus trap + Esc-close + body scroll lock centralised here.
 *            - Backdrop click closes unless `dismissible={false}` (used while
 *              a destructive action is in flight so the user can't escape
 *              halfway).
 */

import { useEffect, useId, useRef } from 'react'
import type { ReactNode, MouseEvent } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { overlayTween } from '../lib/motion-tokens'
import { useMotionTransition, useOverlayVariants } from '../lib/useMotionTransition'
import { toBody } from '../lib/bodyPortal'

type ModalSize = 'sm' | 'md' | 'lg' | 'xl' | 'full'

const SIZE_CLASS: Record<ModalSize, string> = {
  sm: 'max-w-md',
  md: 'max-w-2xl',
  lg: 'max-w-4xl',
  xl: 'max-w-6xl',
  full: 'max-w-[min(96rem,95vw)]',
}

interface ModalProps {
  /** Whether the modal is mounted/visible. Conditionally render — hook order is safe. */
  open: boolean
  onClose: () => void
  title?: ReactNode
  /** Overrides the dialog's name; without it the title names it, as text or as an element. */
  ariaLabel?: string
  /** Right side of header, e.g. meta badge. */
  headerAction?: ReactNode
  /** Footer renders below the scrolling body with a top border. */
  footer?: ReactNode
  children: ReactNode
  size?: ModalSize
  /** Pass false to disable backdrop click + Esc (for in-flight destructive ops). */
  dismissible?: boolean
  /** Suppress the X close button (rare — use for wizards with explicit Cancel). */
  hideCloseButton?: boolean
  className?: string
  /** Extra classes on the scrollable body wrapper. */
  bodyClassName?: string
}

export function Modal({
  open,
  onClose,
  title,
  ariaLabel,
  headerAction,
  footer,
  children,
  size = 'md',
  dismissible = true,
  hideCloseButton,
  className = '',
  bodyClassName = '',
}: ModalProps) {
  const panelRef = useRef<HTMLDivElement | null>(null)
  const previouslyFocusedRef = useRef<HTMLElement | null>(null)
  const titleId = useId()
  const namedByHeading = !ariaLabel && Boolean(title) && typeof title !== 'string'
  const { backdrop, panel } = useOverlayVariants()
  const overlayTransition = useMotionTransition(overlayTween)

  // Ref-latch `onClose` — see `Drawer.tsx` for the full rationale.
  // Summary: ancestors re-render on every realtime `postgres_changes`
  // tick, callers pass inline arrows for `onClose`, so depending on
  // `onClose` identity would rip focus out of the modal every few
  // seconds. Refs can be written during render; this is the same shape
  // used by `useRealtimeReload`.
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return
    previouslyFocusedRef.current = document.activeElement as HTMLElement | null

    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const panel = panelRef.current
    // Focus the first focusable element in the panel for keyboard users.
    // Fallback to the panel itself so Esc / Tab work even when the body has
    // no focusable child (e.g. a bare info dialog).
    // A disabled control cannot take focus: it would stay on the page behind (Who pays keeps the
    // primary disabled until it knows who pays).
    const focusable = panel?.querySelectorAll<HTMLElement>(
      'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"]), a[href]',
    )
    const primary = panel?.querySelector<HTMLElement>('[data-primary]:not([disabled])')
    // A dialog whose first job is typing marks that field: it starts there, never on the close
    // button, where Enter would close it.
    const preferred = panel?.querySelector<HTMLElement>('[data-autofocus]:not([disabled])')
    ;(preferred ?? primary ?? focusable?.[0] ?? panel)?.focus()

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dismissible) {
        e.stopPropagation()
        onCloseRef.current()
        return
      }
      if (e.key !== 'Tab' || !panel) return
      const items = panel.querySelectorAll<HTMLElement>(
        'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"]), a[href]',
      )
      if (items.length === 0) return
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (e.shiftKey && active === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && active === last) {
        e.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.body.style.overflow = prevOverflow
      previouslyFocusedRef.current?.focus?.()
    }
  }, [open, dismissible])

  const onBackdropClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!dismissible) return
    if (e.target === e.currentTarget) onClose()
  }

  return toBody(
    <AnimatePresence>
      {open ? (
        <motion.div
          key="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={ariaLabel ?? (typeof title === 'string' ? title : undefined)}
          aria-labelledby={namedByHeading ? titleId : undefined}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-overlay backdrop-blur-sm p-3 pr-[var(--safe-3-right)] pb-[var(--safe-3-bottom)] pl-[var(--safe-3-left)] overflow-y-auto phone:items-end phone:p-0"
          onClick={onBackdropClick}
          initial="hidden"
          animate="visible"
          exit="hidden"
          variants={backdrop}
          transition={overlayTransition}
        >
          <motion.div
            ref={panelRef}
            data-sheet=""
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
            className={[
              'w-full flex flex-col rounded-md border border-edge bg-surface-raised shadow-raised',
              'max-h-[min(90dvh,48rem)] outline-none',
              SIZE_CLASS[size],
              // A phone: a sheet on the bottom edge, as wide as the screen; the safe area is inside it.
              'phone:max-w-none phone:max-h-[92dvh] phone:rounded-b-none phone:border-x-0 phone:border-b-0 phone:pb-[var(--safe-bottom)]',
              className,
            ].join(' ')}
            initial="hidden"
            animate="visible"
            exit="hidden"
            variants={panel}
            transition={overlayTransition}
          >
        {(title || headerAction || !hideCloseButton) && (
          <header className="flex items-center justify-between gap-3 px-4 pt-3 pb-2 flex-shrink-0">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {title && (
                <h3 id={titleId} className="min-w-0 text-base font-semibold text-fg wrap-break-word">{title}</h3>
              )}
              {headerAction}
            </div>
            {!hideCloseButton && (
              <button
                type="button"
                className="-mr-1.5 flex size-8 shrink-0 items-center justify-center self-start rounded-sm text-fg-muted hover:bg-surface-overlay hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus phone:-my-1.5 phone:-mr-3 phone:size-11"
                onClick={onClose}
                aria-label="Close"
                disabled={!dismissible}
              >
                <svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                  <path d="M6 6l12 12M18 6l-12 12" strokeLinecap="round" />
                </svg>
              </button>
            )}
          </header>
        )}
        <div className={['px-4 pb-3 pt-1 overflow-y-auto flex-1 min-h-0', bodyClassName].filter(Boolean).join(' ')}>{children}</div>
        {footer && (
          <footer className="flex flex-shrink-0 flex-wrap items-center justify-end gap-2 border-t border-rule-subtle px-4 py-3 phone:[&>button]:flex-auto">
            {footer}
          </footer>
        )}
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
