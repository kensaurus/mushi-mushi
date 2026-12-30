/**
 * FILE: apps/admin/src/lib/useTheme.ts
 * PURPOSE: Light / dark theme preference, persisted in localStorage and
 *          applied via `data-theme` on <html>. Defaults to `light` (owner,
 *          2026-11-17: "keep it light and high contrast… dark is really hard
 *          to see and read"); dark and `system` stay one click away and are
 *          persisted in localStorage.
 *
 *          Why light mode matters: the admin console is used in
 *          brightly-lit offices and outdoors (think: on-call rotations,
 *          café debugging, tablet triage). A `data-theme` attribute on
 *          <html> lets us layer token overrides in CSS without rewriting
 *          every component — `@theme` tokens in index.css stay dark
 *          (backwards-compat), and `html[data-theme="light"]` overrides
 *          them.
 */

import { useCallback, useEffect, useState } from 'react'

export type Theme = 'dark' | 'light' | 'system'
export type ResolvedTheme = 'dark' | 'light'

const STORAGE_KEY = 'mushi:theme:v1'

function readInitial(): Theme {
  if (typeof window === 'undefined') return 'light'
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === 'dark' || raw === 'light' || raw === 'system') return raw
  } catch {
    // ignore
  }
  return 'light'
}

function systemPrefersLight(): boolean {
  if (typeof window === 'undefined') return false
  return window.matchMedia('(prefers-color-scheme: light)').matches
}

function resolve(theme: Theme): ResolvedTheme {
  if (theme === 'system') return systemPrefersLight() ? 'light' : 'dark'
  return theme
}

function applyToDom(theme: Theme) {
  if (typeof document === 'undefined') return
  const resolved = resolve(theme)
  document.documentElement.setAttribute('data-theme', resolved)
  document.documentElement.style.colorScheme = resolved
  const themeColorMeta = document.querySelector('meta[name="theme-color"]')
  if (themeColorMeta) {
    const root = getComputedStyle(document.documentElement)
    const token =
      resolved === 'light' ? '--color-meta-theme-light' : '--color-meta-theme-dark'
    themeColorMeta.setAttribute('content', root.getPropertyValue(token).trim())
  }
}

export function useTheme(): {
  theme: Theme
  resolved: ResolvedTheme
  setTheme: (t: Theme) => void
} {
  const [theme, setThemeState] = useState<Theme>(readInitial)
  const [resolved, setResolved] = useState<ResolvedTheme>(() => resolve(readInitial()))

  useEffect(() => {
    applyToDom(theme)
    setResolved(resolve(theme))
  }, [theme])

  // When `theme === 'system'`, react to OS-level changes without forcing
  // the user to reload. Otherwise the listener is a no-op.
  useEffect(() => {
    if (theme !== 'system') return
    const mq = window.matchMedia('(prefers-color-scheme: light)')
    const onChange = () => {
      applyToDom('system')
      setResolved(resolve('system'))
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [theme])

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEY) return
      const v = e.newValue as Theme | null
      if (v === 'dark' || v === 'light' || v === 'system') setThemeState(v)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const setTheme = useCallback((t: Theme) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, t)
    } catch {
      // ignore
    }
    setThemeState(t)
  }, [])

  return { theme, resolved, setTheme }
}

/**
 * Light to dark or back, from what is on screen now. For a control outside the display settings: every
 * mounted `useTheme` follows, as it does for a change in another tab.
 */
export function toggleTheme(): void {
  const next: ResolvedTheme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'
  try {
    window.localStorage.setItem(STORAGE_KEY, next)
  } catch {
    // ignore
  }
  applyToDom(next)
  window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY, newValue: next }))
}

/** Apply the saved theme to <html> as early as possible — called from
 *  main.tsx so the first paint already reflects the preference. */
export function hydrateTheme(): void {
  applyToDom(readInitial())
}
