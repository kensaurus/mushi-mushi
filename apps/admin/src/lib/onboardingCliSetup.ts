/**
 * FILE: apps/admin/src/lib/onboardingCliSetup.ts
 * PURPOSE: Pure helpers for CLI-driven onboarding deep links (`?setup=cli`).
 *
 * USAGE:
 * - OnboardingPage reads search params via these helpers
 * - Unit-tested for routing contract stability
 */

export function isCliSetupMode(params: URLSearchParams | string): boolean {
  const sp = typeof params === 'string' ? new URLSearchParams(params) : params
  return sp.get('setup') === 'cli'
}

export function shouldFocusCreateForm(params: URLSearchParams | string): boolean {
  const sp = typeof params === 'string' ? new URLSearchParams(params) : params
  return isCliSetupMode(sp) || sp.get('focus') === 'create'
}

/** Create form on Setup → Steps: first project always; CLI deep link always (even if org has projects). */
export function shouldShowOnboardingCreateForm(
  setupCliMode: boolean,
  hasAnyProject: boolean,
  hasCreatedProject: boolean,
): boolean {
  if (hasCreatedProject) return false
  return setupCliMode || !hasAnyProject
}

/**
 * Default landing tab when `tab` is missing or unrecognized: CLI deep links
 * land on Steps, normal visits land on Overview. An explicit valid tab always
 * wins so users in CLI mode can freely navigate to any other tab.
 */
export function resolveDefaultOnboardingTab(setupCliMode: boolean): 'steps' | 'overview' {
  return setupCliMode ? 'steps' : 'overview'
}

/**
 * Build the next URLSearchParams when switching tabs. In CLI setup mode,
 * selecting Overview keeps an explicit `tab=overview` param so it does not
 * fall back to the CLI landing tab (`steps`).
 */
export function nextOnboardingTabParams(
  current: URLSearchParams,
  nextTab: string,
  setupCliMode: boolean,
): URLSearchParams {
  const next = new URLSearchParams(current)
  if (nextTab === 'overview' && !setupCliMode) next.delete('tab')
  else next.set('tab', nextTab)
  return next
}
