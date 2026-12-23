/**
 * FILE: apps/admin/src/components/sidebar/NavRailFamily.tsx
 * PURPOSE: One row of the rail for a page that has pages under it. The rail has no room for that list, so
 *          it opens beside the row: by pointing at it, or with the Right arrow from the row. Up and Down
 *          walk it; Left and Esc close it and go back to the row.
 */

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { NavRailTile, type NavRailLinkProps } from './NavRailLink'

interface RailFamilyPage {
  path: string
  label: string
  icon: React.ComponentType<{ className?: string }>
  current: boolean
  /** The same mark the wide sidebar draws after the label. */
  badge?: ReactNode
}

interface Props extends NavRailLinkProps {
  groups: { id: string; title: string | null; pages: RailFamilyPage[] }[]
}

const OPEN_AFTER = 120
const CLOSE_AFTER = 200
const EDGE = 8

export function NavRailFamily({ groups, ...row }: Props) {
  const panelId = useId()
  const rowRef = useRef<HTMLAnchorElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [open, setOpen] = useState(false)
  const [enter, setEnter] = useState(false)
  const [at, setAt] = useState({ top: 0, left: 0 })
  const count = groups.reduce((n, g) => n + g.pages.length, 0)

  const after = useCallback((ms: number, next: boolean) => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setOpen(next), ms)
  }, [])
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  const close = useCallback((back: boolean) => {
    if (timer.current) clearTimeout(timer.current)
    setOpen(false)
    if (back) rowRef.current?.focus()
  }, [])

  // Beside the row, and never past the bottom of the window.
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const r = rowRef.current?.getBoundingClientRect()
      const h = panelRef.current?.offsetHeight ?? 0
      if (r) setAt({ top: Math.max(EDGE, Math.min(r.top, window.innerHeight - h - EDGE)), left: r.right + 6 })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open])

  useEffect(() => {
    if (!open || !enter) return
    setEnter(false)
    panelRef.current?.querySelector<HTMLElement>('a')?.focus()
  }, [open, enter])

  // Esc closes it when it was only pointed at, too.
  useEffect(() => {
    if (!open) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      close(Boolean(panelRef.current?.contains(document.activeElement)))
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, close])

  const onPanelKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const links = [...(panelRef.current?.querySelectorAll<HTMLElement>('a') ?? [])]
    const i = links.indexOf(document.activeElement as HTMLElement)
    const next = e.key === 'ArrowDown' ? links[(i + 1) % links.length] : e.key === 'ArrowUp' ? links[(i - 1 + links.length) % links.length] : e.key === 'Home' ? links[0] : e.key === 'End' ? links.at(-1) : null
    if (next) {
      e.preventDefault()
      next.focus()
    } else if (e.key === 'ArrowLeft' || e.key === 'Tab') {
      // The panel is drawn at the end of the page: Tab goes on from the row, not from there.
      if (e.key === 'ArrowLeft') e.preventDefault()
      close(true)
    }
  }

  return (
    <>
      <NavRailTile
        {...row}
        ref={rowRef}
        description={`${row.description} Right arrow lists ${count === 1 ? 'the page' : `the ${count} pages`} under it.`}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onMouseEnter={() => after(OPEN_AFTER, true)}
        onMouseLeave={() => after(CLOSE_AFTER, false)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowRight') return
          e.preventDefault()
          setEnter(true)
          setOpen(true)
        }}
      />
      {open
        ? createPortal(
            <div
              ref={panelRef}
              id={panelId}
              role="group"
              aria-label={`Pages under ${row.label}`}
              style={{ position: 'fixed', top: at.top, left: at.left }}
              className="z-50 max-h-dvh w-56 overflow-y-auto border border-edge bg-surface-raised p-1.5 text-fg shadow-raised"
              onMouseEnter={() => after(0, true)}
              onMouseLeave={() => after(CLOSE_AFTER, false)}
              onKeyDown={onPanelKey}
              data-testid="nav-rail-family"
            >
              <p className="px-2 pb-1 pt-0.5 text-xs font-semibold" aria-hidden="true">{row.label}</p>
              {groups.map((g) => (
                <div key={g.id} className="space-y-0.5">
                  {g.title ? <p className="px-2 pt-1 text-xs font-semibold uppercase tracking-wider text-fg-muted">{g.title}</p> : null}
                  {g.pages.map(({ path, label, icon: Icon, current, badge }) => (
                    <Link
                      key={path}
                      to={path}
                      aria-current={current ? 'page' : undefined}
                      onClick={() => {
                        close(false)
                        row.onNavigate?.()
                      }}
                      className="nav-link"
                    >
                      <Icon className="nav-link-icon" />
                      <span>{label}</span>
                      {badge}
                    </Link>
                  ))}
                </div>
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
