/**
 * FILE: apps/admin/src/components/NoAppState.tsx
 * PURPOSE: The one state for a page that needs an app and has none picked (words in
 *          lib/noAppCopy.ts). With no apps in the team: "No apps yet" and "Add your first app";
 *          with apps: "Choose an app" in the switcher. Two shapes, one model:
 *            - `empty` (default): the page body's empty state;
 *            - `banner`: a page's status banner slot.
 *          It is this screen's next step, so it claims the slot and the layout's next-step strip
 *          stands down instead of saying the same thing in other words. It shows once per screen:
 *          a page whose status banner and body both need an app (Explore, Fixes) shows the first
 *          one mounted, never the same sentence twice.
 */

import { useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { useSetupStatus } from '../lib/useSetupStatus'
import { useClaimNextStep } from '../lib/useNextStep'
import { appPresence, noAppCopy, type AppPresence } from '../lib/noAppCopy'
import { getActiveProjectIdSnapshot } from '../lib/activeProject'
import { asUserRetry } from '../lib/userRetry'
import { StatusBannerShell } from './StatusBannerShell'
import { Btn, EmptyState } from './ui'

export interface NoAppStateProps {
  /** Finishes "Add your first app to …", e.g. "see its design system". No full stop. */
  purpose?: string
  layout?: 'empty' | 'banner'
  /**
   * What the page's own fresh read already says (its stats: "this team has no apps"), used only
   * while the app list has not answered. Without it, an unanswered list reads as loading.
   */
  fallback?: 'none' | 'some'
}

/**
 * Whether this team has an app (lib/noAppCopy.ts): `none` only on an answer. A page whose status
 * line would read calm over nothing ("Nothing needs you") renders <NoAppState /> instead on `none`.
 */
export function useAppPresence(): AppPresence {
  return appPresence(useSetupStatus())
}

/* ── one per screen: the first mounted instance shows, the rest render nothing ─────────── */

let mounted: readonly number[] = []
let nextId = 0
const listeners = new Set<() => void>()
const shownId = () => mounted[0] ?? null
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function setMounted(next: readonly number[]) {
  mounted = next
  for (const l of listeners) l()
}

/** True for the one instance on screen that shows. A layout effect, so a second never paints. */
function useShownOnce(): boolean {
  const [id] = useState(() => ++nextId)
  useLayoutEffect(() => {
    setMounted([...mounted, id])
    return () => setMounted(mounted.filter((m) => m !== id))
  }, [id])
  const shown = useSyncExternalStore(subscribe, shownId, shownId)
  return shown === null || shown === id
}

export function NoAppState({ purpose, layout = 'empty', fallback }: NoAppStateProps) {
  const shownHere = useShownOnce()
  const setup = useSetupStatus()
  const listed = appPresence(setup)
  // An app picked in this browser is evidence the team has apps: while the list has not answered,
  // a page's "none" (often its empty default stats, not an answer) never wins over it. Spam & abuse
  // said "No apps yet … Add your first app" under "Loading team" with mushi-mushi picked (Screens
  // check r8, run f27bd011, /anti-gaming: "false empty states while app and event data are loading").
  const pageSaysNone = fallback === 'none' && getActiveProjectIdSnapshot() == null
  const presence = (listed === 'loading' || listed === 'error') && fallback && (fallback !== 'none' || pageSaysNone) ? fallback : listed
  const copy = noAppCopy(presence, purpose)
  useClaimNextStep('page', presence !== 'loading')

  const action = copy.action ? (
    <Btn kind="open" to={copy.action.to} size="sm" variant="primary" data-testid="no-app-add">
      {copy.action.label}
    </Btn>
  ) : copy.retry ? (
    <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={() => asUserRetry(setup.reload)}>
      Try again
    </Btn>
  ) : null

  if (!shownHere) return null
  if (layout === 'banner') {
    return (
      <div data-testid="no-app-state" data-presence={presence}>
        <StatusBannerShell
          tone={presence === 'error' ? 'warn' : 'info'}
          title={copy.title}
          subtitle={copy.description ?? undefined}
          action={action}
        />
      </div>
    )
  }
  return (
    <div data-testid="no-app-state" data-presence={presence}>
      <EmptyState title={copy.title} description={copy.description ?? undefined} action={action ?? undefined} />
    </div>
  )
}
