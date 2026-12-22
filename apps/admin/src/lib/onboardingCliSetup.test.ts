import { describe, expect, it } from 'vitest'
import {
  isCliSetupMode,
  nextOnboardingTabParams,
  resolveDefaultOnboardingTab,
  shouldFocusCreateForm,
  shouldShowOnboardingCreateForm,
} from './onboardingCliSetup'

describe('onboardingCliSetup', () => {
  it('detects setup=cli mode', () => {
    expect(isCliSetupMode('tab=steps&setup=cli')).toBe(true)
    expect(isCliSetupMode(new URLSearchParams({ setup: 'cli' }))).toBe(true)
    expect(isCliSetupMode('tab=steps')).toBe(false)
  })

  it('focuses create form for cli setup or focus=create', () => {
    expect(shouldFocusCreateForm('setup=cli')).toBe(true)
    expect(shouldFocusCreateForm('focus=create')).toBe(true)
    expect(shouldFocusCreateForm('tab=overview')).toBe(false)
  })

  it('shows create form for CLI setup even when projects exist', () => {
    expect(shouldShowOnboardingCreateForm(true, true, false)).toBe(true)
    expect(shouldShowOnboardingCreateForm(false, true, false)).toBe(false)
    expect(shouldShowOnboardingCreateForm(true, false, false)).toBe(true)
    expect(shouldShowOnboardingCreateForm(true, true, true)).toBe(false)
  })

  // mushi-report: 7ee25d2d-23ab-4fa0-b57d-1180f8623be8
  it('defaults to steps in CLI mode and preserves explicit overview tab param so CLI mode does not snap back', () => {
    expect(resolveDefaultOnboardingTab(true)).toBe('steps')
    expect(resolveDefaultOnboardingTab(false)).toBe('overview')

    const cliOverview = nextOnboardingTabParams(new URLSearchParams('tab=steps&setup=cli'), 'overview', true)
    expect(cliOverview.get('tab')).toBe('overview')
    expect(cliOverview.get('setup')).toBe('cli')

    const normalOverview = nextOnboardingTabParams(new URLSearchParams('tab=sdk'), 'overview', false)
    expect(normalOverview.get('tab')).toBeNull()
  })
})
