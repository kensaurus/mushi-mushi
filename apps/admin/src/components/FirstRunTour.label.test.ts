/**
 * FILE: apps/admin/src/components/FirstRunTour.label.test.ts
 * PURPOSE: The /onboarding footer offered "Restart tour" to a new developer before any tour
 *          had run (new-developer walk 2026-12-05). It says "Start tour" until the tour ran to
 *          its end or was dismissed on this browser.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { tourFooterLabel } from './FirstRunTour'

describe('tourFooterLabel', () => {
  afterEach(() => window.localStorage.clear())

  it('says Start tour before any tour ran, Restart tour after', () => {
    window.localStorage.removeItem('mushi:tour-v1-completed')
    expect(tourFooterLabel()).toBe('Start tour')
    window.localStorage.setItem('mushi:tour-v1-completed', 'true')
    expect(tourFooterLabel()).toBe('Restart tour')
  })
})
