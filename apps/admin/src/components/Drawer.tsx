/**
 * FILE: apps/admin/src/components/Drawer.tsx
 * PURPOSE: Right-anchored sliding panel primitive. Shares Modal's focus-
 *          trap, Esc-close, and backdrop-dismiss guarantees but leaves
 *          the page behind it readable so users can triage the stream
 *          while still seeing the list they're working on.
 *
 *          Used by ActivityDrawer (live fix_events feed) and
 *          SplitViewDrawer (report preview on /reports).
 */

import { useEffect, useRef } from 'react'
import type { ReactNode, MouseEvent } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { drawerBelowAppChromeClass } from '../lib/appChrome'
import { overlayTween } from '../lib/motion-tokens'
import { useDrawerVariants, useMotionTransition, useOverlayVariants } from '../lib/useMotionTransition'
import { toBody } from '../lib/bodyPortal'

type DrawerWidth = 'sm' | 'md' | 'lg' | 'xl'

const WIDTH_CLASS: Record<DrawerWidth, string> = {
  sm: 'w-full sm:w-[22rem]',
  md: 'w-full sm:w-[28rem]',
  lg: 'w-full sm:w-[36rem]',
  xl: 'w-full sm:w-[42rem]',
}

interface DrawerProps {
  open: boolean
  onClose: () => void
  title?: ReactNode
  ariaLabel?: string
  /** Optional toolbar rendered in the header, right of the title. */
  headerAction?: ReactNode
  footer?: ReactNode
  children: ReactNode
  width?: DrawerWidth
  dismissible?: boolean
  /** If false, the backdrop is transparent (no dimming) — use when the
   *  drawer needs to coexist with the page behind it, e.g. a split-view
   *  report preview where the list should stay readable. Defaults true. */
  dimmed?: boolean
  /** Override the outer fixed-container className. Defaults to
   *  `drawerBelowAppChromeClass` (clears beta banner + desktop sub-header).
   *  Pass a custom value only when a drawer needs a non-standard inset. */
  containerClassName?: string
  /** Extra classes on the sliding panel (e.g. themed surfaces). */
  panelClassName?: string
  /** Sets `data-surface` on the panel for scoped theme CSS. */
  surface?: string
  /**
   * Give the body the header's inset (16 × 12 px). For a drawer whose content is plain fields and
   * text; leave it off when the content pads itself. Live 2026-12-19: the reading-time drawer's
   * text and fields sat flush against the panel's edge.
   */
  padded?: boolean
}

export function Drawer({
  open,
  onClose,
  title,
  ariaLabel,
  headerAction,
  footer,
  children,
  width = 'md',
  dismissible = true,
  dimmed = true,
  containerClassName,
  panelClassName,
  surface,
  padded = false,
}: DrawerProps) {
  const panelRef = useRef<HTMLDivElement | null>(null)
  const prevFocusRef = useRef<HTMLElement | null>(null)

  // Ref-latch `onClose` so the main effect can read the latest callback
  // without listing it as a dependency. Parents almost always pass an
  // inline arrow (`() => setActivityOpen(false)`), which means its
  // identity changes on every parent re-render — and `Layout`
  // re-renders on every realtime `postgres_changes` event via
  // `useNavCounts`. If we depended on `onClose`, the effect would tear
  // down and rebuild on every realtime tick; the cleanup calls
  // `prevFocusRef.current?.focus?.()`, which yanks focus out of
  // whatever the user is typing in (e.g., Ask Mushi's textarea)
  // and the re-run then re-focuses the drawer's first focusable, so
  // the user loses their caret every ~1–2s while a PR is being
  // created. Same direct-assignment pattern as `useRealtimeReload` in
  // `src/lib/realtime.ts`.
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return
    prevFocusRef.current = document.activeElement as HTMLElement | null

    const prevOverflow = document.body.style.overflow
    // Dimmed drawers suppress body scroll to match the Modal convention;
    // undimmed drawers leave the page scrollable so the user can keep
    // reading the main content while the drawer sits open.
    if (dimmed) document.body.style.overflow = 'hidden'

    const panel = panelRef.current
    const focusable = panel?.querySelectorAll<HTMLElement>(
      'input, select, textarea, button, [tabindex]:not([tabindex="-1"]), a[href]',
    )
    // The first stop is often the header's own button: then its title is read first, and nobody who came by
    // finger or mouse meets a ring around "Close".
    const first = focusable?.[0]
    const inHeader = first?.closest('[data-drawer-head]')
    ;(inHeader ? (inHeader.querySelector<HTMLElement>('h2') ?? panel) : (first ?? panel))?.focus()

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
      prevFocusRef.current?.focus?.()
    }
  }, [open, dismissible, dimmed])

  const { backdrop } = useOverlayVariants()
  const drawerPanel = useDrawerVariants()
  const overlayTransition = useMotionTransition(overlayTween)

  // When `dimmed`, the backdrop `<div>` covers the outer wrapper with
  // `absolute inset-0` — clicks on the dim area land on the backdrop itself,
  // so the Modal-style `e.target === e.currentTarget` check on the outer
  // wrapper always fails. Attach the dismiss handler to each dismissable
  // layer directly rather than gating on target equality.
  const onBackdropClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!dismissible) return
    if (e.target === e.currentTarget) onClose()
  }

  return toBody(
    <AnimatePresence>
      {open ? (
        <motion.div
          key="drawer-shell"
          role="dialog"
          aria-modal="true"
          aria-label={typeof title === 'string' ? title : ariaLabel}
          className={containerClassName ?? drawerBelowAppChromeClass}
          onClick={onBackdropClick}
          initial={false}
        >
          {dimmed && (
            <motion.div
              aria-hidden="true"
              onClick={dismissible ? onClose : undefined}
              className="absolute inset-0 bg-overlay backdrop-blur-sm"
              initial="hidden"
              animate="visible"
              exit="hidden"
              variants={backdrop}
              transition={overlayTransition}
            />
          )}
          <motion.div
            ref={panelRef}
            tabIndex={-1}
            data-surface={surface}
            initial="hidden"
            animate="visible"
            exit="hidden"
            variants={drawerPanel}
            transition={overlayTransition}
            className={`relative h-full ${WIDTH_CLASS[width]} bg-surface-root border-l border-edge/60 pr-[var(--safe-right)] pb-[var(--safe-bottom)] shadow-raised flex flex-col focus-visible:outline-none${panelClassName ? ` ${panelClassName}` : ''}`}
          >
        {(title || headerAction) && (
          <header data-drawer-head="" className="flex items-center gap-3 px-4 py-2.5 border-b border-edge/60">
            <div className="min-w-0 flex-1">
              {typeof title === 'string' ? (
                <h2 tabIndex={-1} className="text-base font-semibold text-fg truncate rounded-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60">{title}</h2>
              ) : (
                title
              )}
            </div>
            {headerAction}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="-mr-1.5 inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-fg-muted hover:bg-surface-overlay hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus phone:-mr-3 phone:-my-1 phone:size-11"
            >
              <svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                <path d="M6 6l12 12M18 6l-12 12" strokeLinecap="round" />
              </svg>
            </button>
          </header>
        )}
        <div className={`flex-1 min-h-0 overflow-y-auto${padded ? ' px-4 py-3' : ''}`} data-drawer-body>{children}</div>
        {footer && <div className="border-t border-edge/60 px-4 py-2.5">{footer}</div>}
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
