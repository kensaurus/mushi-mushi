/**
 * FILE: apps/admin/src/lib/noAppCopy.ts
 * PURPOSE: The words of the one "this page needs an app" state (components/NoAppState.tsx).
 *
 *          Screens' signed-in check of 2026-12-10 (run 20261210-063248-n62a) judged every page of
 *          a workspace with no apps. Pages said "No project selected. Switch to a project at the
 *          top", an impossible next step with no apps, and called an app a project while the
 *          header said "app". Now one model: with no apps, "No apps yet" and one primary action,
 *          "Add your first app", to the guided setup (the header's "No apps yet" link too); with
 *          apps, "Choose an app" in the switcher. While the app list has not answered, it says it
 *          is loading, never "no apps" (useSetupStatus: gate "no project" copy on `resolved`).
 *          Decided by the lead, on the owner's delegation (review r4).
 */

/**
 * A person with no app goes to the guided setup: the app, its key and a test report in one flow
 * (lead, review r4). The Apps page's New app tab (/projects?tab=create) stays for another app.
 */
export const ADD_FIRST_APP_TO = '/onboarding'
export const ADD_FIRST_APP_LABEL = 'Add your first app'

/** Whether the person has an app to pick: `none` and `some` are answers, the rest are not. */
export type AppPresence = 'none' | 'some' | 'loading' | 'error'

export interface AppPresenceInput {
  data: { projects?: unknown } | null
  resolved: boolean
  hasAnyProject: boolean
  error: string | null
}

/**
 * The header's own rule: the app list of the active team when it is in hand, else the last
 * answer this browser had (resolved), else loading or failed. `none` only on an answer that
 * says so: an answer without an app list is not one.
 */
export function appPresence(setup: AppPresenceInput): AppPresence {
  if (setup.data) {
    const list = setup.data.projects
    if (Array.isArray(list)) return list.length > 0 ? 'some' : 'none'
    return 'loading'
  }
  if (setup.resolved) return setup.hasAnyProject === false ? 'none' : 'some'
  return setup.error ? 'error' : 'loading'
}

/**
 * Whether a page's own stats say "no app": only once its read answered, when an app is picked.
 * Before then the stats are the page's empty default (hasAnyProject false), not an answer, and a
 * banner gated on them said "Choose an app" over the app in the switcher (Screens check r8, run
 * f27bd011). With no app picked there is no read to wait for.
 */
export function pageSaysNoApp(input: { projectId: string | null; answered: boolean; hasAnyProject: boolean }): boolean {
  return !input.hasAnyProject && (input.projectId == null || input.answered)
}

export interface NoAppCopy {
  title: string
  description: string | null
  /** The one primary action, or null (pick in the switcher, or nothing to do yet). */
  action: { label: string; to: string } | null
  /** Offer a retry of the app list. */
  retry: boolean
}

/**
 * `purpose` finishes "Add your first app to …" / "Pick one in the app switcher at the top to …",
 * in plain words and without a full stop, e.g. "see its design system".
 */
export function noAppCopy(presence: AppPresence, purpose?: string): NoAppCopy {
  const to = purpose?.trim().replace(/[.\s]+$/, '')
  switch (presence) {
    case 'none':
      return {
        title: 'No apps yet',
        description: to ? `Add your first app to ${to}.` : 'Add your first app to start.',
        action: { label: ADD_FIRST_APP_LABEL, to: ADD_FIRST_APP_TO },
        retry: false,
      }
    case 'some':
      return {
        title: 'Choose an app',
        description: to ? `Pick one in the app switcher at the top to ${to}.` : 'Pick one in the app switcher at the top.',
        action: null,
        retry: false,
      }
    case 'error':
      return { title: 'Could not load your apps', description: 'Check your connection, then try again.', action: null, retry: true }
    case 'loading':
      return { title: 'Loading your apps…', description: null, action: null, retry: false }
  }
}
