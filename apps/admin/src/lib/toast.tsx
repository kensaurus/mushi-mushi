/**
 * FILE: apps/admin/src/lib/toast.tsx
 * PURPOSE: Tiny toast system. Every mutation site uses this to surface
 *          success/error feedback. Replaces silent apiFetch failures across
 *          Projects, SSO, Storage, DLQ, Fine-Tuning, etc.
 *
 *
 *           - Pause auto-dismiss on hover/focus (so the user can read it)
 *           - Optional `action` slot for "Undo" / "View report" CTAs
 *           - Stack cap (3) — oldest auto-dismisses if a 4th arrives
 *           - On a phone one at a time: the next waits, and its time starts when it shows
 *           - `focus-visible` ring + larger hit-target on dismiss
 *           - Dismiss = real button (not a glyph) for screen readers
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { usePhone } from './phone'
import { Sign } from '../components/signal/Sign'

type ToastTone = 'success' | 'error' | 'info' | 'warn'
// `warning` is accepted as an alias for `warn` so existing call sites that
// say `tone: 'warning'` keep working alongside the canonical names.
type ToastInputTone = ToastTone | 'warning'

interface ToastAction {
  /** Visible button label (e.g. "Undo", "View report"). */
  label: string
  onClick: () => void
}

interface ToastItem {
  id: string
  tone: ToastTone
  title: string
  description?: string
  duration: number
  action?: ToastAction
  /** When true, the toast is animating out and will be unmounted shortly. */
  closing?: boolean
  /** When true, the auto-dismiss countdown is paused (hover/focus). The
   *  drain animation pauses with it so the user sees how long they have. */
  paused?: boolean
  /** On a phone: behind the one on screen, its time not started. */
  waiting?: boolean
}

const EXIT_ANIMATION_MS = 140
const STACK_LIMIT = 3

// `message` is accepted as an alias for `title` because most call sites in
// the admin console reach for the more colloquial property name. We map it
// down to `title` inside `push`.
type ToastInput = {
  tone: ToastInputTone
  title?: string
  message?: string
  description?: string
  duration?: number
  action?: ToastAction
}

interface ToastContextValue {
  push: (toast: ToastInput) => void
  success: (title: string, description?: string, action?: ToastAction) => void
  error: (title: string, description?: string, action?: ToastAction) => void
  info: (title: string, description?: string, action?: ToastAction) => void
  warn: (title: string, description?: string, action?: ToastAction) => void
}

const ToastContext = createContext<ToastContextValue | null>(null)

const TONE_CLS: Record<ToastTone, string> = {
  success: 'border-ok/40 text-ok',
  error: 'border-danger/40 text-danger',
  info: 'border-info/40 text-info',
  warn: 'border-warn/40 text-warn',
}

const TONE_ICON: Record<ToastTone, string> = {
  success: '✓',
  error: '✕',
  info: 'i',
  warn: '!',
}

/** Description copy on tinted toast surfaces — *-foreground tokens for AA contrast. */
const TOAST_ACTION_CLASS =
  'mt-1.5 inline-flex items-center gap-1 rounded-sm bg-brand px-2.5 py-1 text-2xs font-medium text-brand-fg hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 focus-visible:ring-offset-1 focus-visible:ring-offset-surface-raised motion-safe:transition-opacity'

let counter = 0

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const phone = usePhone()
  const phoneNow = useRef(phone)
  phoneNow.current = phone
  // We keep two parallel maps:
  //  - `dismissTimers`  → the auto-dismiss countdown (cancelled/restarted on hover)
  //  - `exitTimers`     → the unmount-after-animation timer (never paused)
  // and one `remaining` map that tracks how much of the auto-dismiss budget
  // is left, so a 2-second hover doesn't reset the toast back to its full
  // duration when the user moves the mouse away.
  const dismissTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const exitTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const remaining = useRef<Map<string, { startedAt: number; ms: number }>>(new Map())
  // The same toast on screen (tone, title and text) is shown once: a repeat restarts its timer.
  // A link that switched teams fired "Switched to team …" five times, stacked (2026-12-06).
  const liveByKey = useRef<Map<string, string>>(new Map())

  const dismiss = useCallback((id: string) => {
    const dt = dismissTimers.current.get(id)
    if (dt) {
      clearTimeout(dt)
      dismissTimers.current.delete(id)
    }
    remaining.current.delete(id)
    for (const [key, liveId] of liveByKey.current) if (liveId === id) liveByKey.current.delete(key)
    if (exitTimers.current.has(id)) return
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, closing: true } : t)))
    const exitTimer = setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
      exitTimers.current.delete(id)
    }, EXIT_ANIMATION_MS)
    exitTimers.current.set(id, exitTimer)
  }, [])

  const scheduleDismiss = useCallback((id: string, ms: number) => {
    const existing = dismissTimers.current.get(id)
    if (existing) clearTimeout(existing)
    remaining.current.set(id, { startedAt: Date.now(), ms })
    const timer = setTimeout(() => dismiss(id), ms)
    dismissTimers.current.set(id, timer)
  }, [dismiss])

  const pauseDismiss = useCallback((id: string) => {
    const t = dismissTimers.current.get(id)
    if (!t) return
    clearTimeout(t)
    dismissTimers.current.delete(id)
    const tracker = remaining.current.get(id)
    if (!tracker) return
    const elapsed = Date.now() - tracker.startedAt
    const left = Math.max(800, tracker.ms - elapsed)
    remaining.current.set(id, { startedAt: 0, ms: left })
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, paused: true } : t)))
  }, [])

  const resumeDismiss = useCallback((id: string) => {
    const tracker = remaining.current.get(id)
    if (!tracker) return
    if (dismissTimers.current.has(id)) return
    scheduleDismiss(id, tracker.ms)
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, paused: false } : t)))
  }, [scheduleDismiss])

  const push = useCallback<ToastContextValue['push']>(
    ({ tone, title, message, description, duration, action }) => {
      const id = `t${Date.now()}-${counter++}`
      const normalisedTone: ToastTone = tone === 'warning' ? 'warn' : tone
      const dur = duration ?? (normalisedTone === 'error' ? 6000 : 3500)
      const finalTitle = title ?? message ?? ''
      if (!finalTitle) return
      const key = `${normalisedTone}|${finalTitle}|${description ?? ''}`
      const live = liveByKey.current.get(key)
      if (live) {
        // The same words again: one message, whose button belongs to the latest (an Undo of the last change).
        setToasts((prev) => prev.map((t) => (t.id === live ? { ...t, action } : t)))
        if (dismissTimers.current.has(live)) scheduleDismiss(live, dur)
        return
      }
      const waiting = phoneNow.current && liveByKey.current.size > 0
      liveByKey.current.set(key, id)
      setToasts((prev) => {
        const next = [
          ...prev,
          { id, tone: normalisedTone, title: finalTitle, description, duration: dur, action, waiting },
        ]
        // On a phone, the answer to a press does not wait behind a piece of news.
        const news = waiting && normalisedTone !== 'info' ? prev.find((t) => t.tone === 'info' && !t.waiting && !t.closing) : undefined
        if (news) queueMicrotask(() => dismiss(news.id))
        // Cap the stack: when over the limit, dismiss the oldest non-closing
        // toast immediately so the new one has room. We don't dismiss closing
        // ones (already animating out) to avoid double-fire.
        if (next.length > STACK_LIMIT) {
          const overflow = next.find((t) => !t.closing)
          if (overflow) {
            queueMicrotask(() => dismiss(overflow.id))
          }
        }
        return next
      })
      if (!waiting) scheduleDismiss(id, dur)
    },
    [scheduleDismiss, dismiss],
  )

  // The one on screen is gone (or the phone was turned to a wide screen): the next one shows, and its time starts.
  useEffect(() => {
    const next = toasts.filter((t) => t.waiting)
    if (next.length === 0 || (phone && toasts.some((t) => !t.waiting))) return
    const show = phone ? next.slice(0, 1) : next
    setToasts((prev) => prev.map((t) => (show.some((s) => s.id === t.id) ? { ...t, waiting: false } : t)))
    for (const t of show) scheduleDismiss(t.id, t.duration)
  }, [toasts, phone, scheduleDismiss])

  useEffect(() => {
    const dt = dismissTimers.current
    const et = exitTimers.current
    return () => {
      for (const t of dt.values()) clearTimeout(t)
      for (const t of et.values()) clearTimeout(t)
      dt.clear()
      et.clear()
      remaining.current.clear()
      liveByKey.current.clear()
    }
  }, [])

  // Memoise the context value so consumers using `toast` in `useCallback` or
  // `useEffect` deps don't re-fire on every toast push/dismiss render. Without
  // this, e.g. QueryPage re-fetched /v1/admin/query/history every time any
  // toast appeared or auto-dismissed.
  const value = useMemo<ToastContextValue>(
    () => ({
      push,
      success: (title, description, action) => push({ tone: 'success', title, description, action }),
      error: (title, description, action) => push({ tone: 'error', title, description, action }),
      info: (title, description, action) => push({ tone: 'info', title, description, action }),
      warn: (title, description, action) => push({ tone: 'warn', title, description, action }),
    }),
    [push],
  )

  const foot = useFootHeight(phone && toasts.length > 0)

  return (
    <ToastContext.Provider value={value}>
      {children}
      {toasts.length > 0 ? (
      <div
        // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
        // A list beside a pane may end in a line you press ("Fix first", "Supervision"): stay above it.
        className="pointer-events-none fixed bottom-[var(--float-4-bottom)] [:root:has([data-pane-foot])_&]:bottom-[var(--float-14-bottom)] right-[var(--float-4-right)] z-(--z-toast) flex flex-col gap-2 w-[min(22rem,calc(100vw-2rem))]"
        role="region"
        aria-label="Notifications"
        style={foot > 0 ? { bottom: foot + 8 } : undefined}
        data-launcher-clear="toast"
      >
        {toasts.filter((t) => !t.waiting).map((t) => (
          <div
            key={t.id}
            role={t.tone === 'error' ? 'alert' : 'status'}
            aria-live={t.tone === 'error' ? 'assertive' : 'polite'}
            onMouseEnter={() => pauseDismiss(t.id)}
            onMouseLeave={() => resumeDismiss(t.id)}
            onFocusCapture={() => pauseDismiss(t.id)}
            onBlurCapture={() => resumeDismiss(t.id)}
            className={`relative overflow-hidden pointer-events-auto rounded-md border shadow-raised ring-1 ring-edge-subtle/80 ${TONE_CLS[t.tone]} bg-surface-raised p-3 flex items-start gap-2 ${t.closing ? 'motion-safe:animate-mushi-toast-out' : 'motion-safe:animate-mushi-toast-in'}`}
          >
            <span
              className={`shrink-0 inline-flex h-5 w-5 items-center justify-center rounded-full text-xs font-bold ${TONE_CLS[t.tone]}`}
              aria-hidden="true"
            >
              {TONE_ICON[t.tone]}
            </span>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium text-fg">{t.title}</div>
              {t.description && (
                <div className="mt-0.5 text-xs break-words text-fg-secondary">
                  {t.description}
                </div>
              )}
              {t.action && (
                <button
                  type="button"
                  onClick={() => {
                    t.action?.onClick()
                    dismiss(t.id)
                  }}
                  className={TOAST_ACTION_CLASS}
                >
                  {t.action.label}
                  <span aria-hidden="true">→</span>
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismiss(t.id)}
              className="-my-1.5 -mr-1.5 inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-xs leading-none text-fg-muted hover:bg-surface-overlay hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus phone:-my-3 phone:-mr-3 phone:size-11"
              aria-label="Dismiss notification"
            >
              <Sign char="✕" />
            </button>
            {!t.closing && (
              <span
                aria-hidden="true"
                className={`absolute bottom-0 left-0 h-0.5 w-full bg-current opacity-30 origin-left motion-safe:animate-mushi-toast-progress ${t.paused ? '[animation-play-state:paused]' : ''}`}
                style={{ animationDuration: `${t.duration}ms` }}
              />
            )}
          </div>
        ))}
      </div>
      ) : null}
    </ToastContext.Provider>
  )
}

/** Room a message needs at the top of the screen when a sheet takes all the rest. */
const MESSAGE_ROOM = 104

/** On a phone: how much of the screen's lower edge a foot, a bar or an open sheet takes, so that a message stands above its buttons. */
function useFootHeight(on: boolean): number {
  const [height, setHeight] = useState(0)
  useLayoutEffect(() => {
    if (!on) return setHeight(0)
    const measure = () => {
      let taken = 0
      for (const el of document.querySelectorAll('[data-launcher-clear="foot"], [data-launcher-clear="bar"]')) {
        const box = el.getBoundingClientRect()
        if (box.height > 0 && box.bottom >= window.innerHeight - 1) taken = Math.max(taken, window.innerHeight - box.top)
      }
      const sheet = document.querySelector('[data-sheet]')?.getBoundingClientRect()
      if (sheet && sheet.height > 0) taken = Math.max(taken, Math.min(window.innerHeight - sheet.top, window.innerHeight - MESSAGE_ROOM))
      setHeight(taken)
    }
    measure()
    // The next bug's buttons come a moment after the message.
    const again = setInterval(measure, 250)
    return () => clearInterval(again)
  }, [on])
  return height
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext)
  if (!ctx) {
    // Stub fallback so components can call useToast() before the provider is
    // wired in tests or storybook contexts. Logs to console so failures aren't
    // truly silent.
    return {
      push: (t) =>
        console.warn(
          '[toast:nostore]',
          t.tone,
          t.title ?? t.message,
          t.description,
        ),
      success: (t, d) => console.log('[toast:success]', t, d),
      error: (t, d) => console.error('[toast:error]', t, d),
      info: (t, d) => console.info('[toast:info]', t, d),
      warn: (t, d) => console.warn('[toast:warn]', t, d),
    }
  }
  return ctx
}
