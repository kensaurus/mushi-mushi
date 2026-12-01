/**
 * FILE: apps/admin/src/lib/setupStepWords.test.ts
 * PURPOSE: The setup checklist in plain words. A test report ticks "Send a
 *          test report" before the report button is in the app; the row then
 *          says the button is still to do (journey walk, 2026-11-28), and its
 *          name is the one Set up uses (owner's walk, 2026-12-01).
 */

import { describe, expect, it } from 'vitest'
import { plainSetupSteps } from './setupStepWords'
import type { SetupStep } from './useSetupStatus'

const step = (id: string, complete: boolean): SetupStep => ({ id, label: id, description: '', complete, required: true, cta_to: '/onboarding', cta_label: 'Go' }) as unknown as SetupStep

describe('plainSetupSteps', () => {
  it('a test report that came before the button says the button is still to do', () => {
    const out = plainSetupSteps([step('sdk_installed', false), step('first_report_received', true)])
    expect(out[0]).toMatchObject({ label: 'Add the report button', complete: false })
    expect(out[1]).toMatchObject({ label: 'Send a test report', complete: true })
    expect(out[1]!.description).toContain('Add the report button')
  })

  it('keeps the same name once the button is in the app', () => {
    const out = plainSetupSteps([step('sdk_installed', true), step('first_report_received', true)])
    expect(out[1]!.label).toBe('Send a test report')
    expect(out[1]!.description).not.toContain('Add the report button')
  })

  it('names the four required steps as the action to take', () => {
    const out = plainSetupSteps(['project_created', 'api_key_generated', 'sdk_installed', 'first_report_received'].map((id) => step(id, false)))
    expect(out.map((s) => s.label)).toEqual(['Name your app', 'Make an app key', 'Add the report button', 'Send a test report'])
  })
})
