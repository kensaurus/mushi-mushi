/**
 * Set up tracked progress four ways on one screen: the rail ("Your app is
 * wired up"), an "all steps done" card saying "the loop runs automatically",
 * a "You are here" stage strip, and setup gaps; its tabs read Steps, Verify,
 * SDK, Diagnose (2026-10-28, console sweep and the integrator's new-user
 * walk). The page is too heavy to render here, so the layout is pinned in
 * source.
 */

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const src = readFileSync(join(__dirname, 'OnboardingPage.tsx'), 'utf8')

describe('Set up page progress', () => {
  it('has no second "all done" card or stage strip beside the rail', () => {
    expect(src).not.toContain('Pipeline live')
    expect(src).not.toContain('the loop runs automatically')
    expect(src).not.toContain('<ProjectNarrativeStrip')
  })

  it('keeps the rail and the setup gaps', () => {
    expect(src).toContain('<SetupProgressRail')
    expect(src).toContain('<SetupGapsSection')
  })

  it('shows the setup-gaps warning on Set up and on Setup copilot', () => {
    // The section sits above the tabs, so the Fix a problem tab (Setup copilot) shows it too.
    expect(src.indexOf('<SetupGapsSection')).toBeLessThan(src.indexOf("effectiveTab === 'diagnose'"))
    const app = readFileSync(join(__dirname, '../App.tsx'), 'utf8')
    expect(app).toContain('setupCopilotRedirectTarget(search)')
  })

  it('names its tabs in plain words', () => {
    const tabs = src.slice(src.indexOf('const ONBOARDING_TABS'), src.indexOf('function isOnboardingTab'))
    const labels = [...tabs.matchAll(/label: '([^']+)'/g)].map((m) => m[1])
    expect(labels).toEqual(['Overview', 'More to connect', 'Test it', 'Install', 'Fix a problem'])
    // Page copy overrides these names; the base copy used to put the old
    // jargon back ("Steps", "Verify", "SDK"), so the page still showed it.
    const copy = readFileSync(join(__dirname, '../lib/copy.ts'), 'utf8')
    expect(copy).not.toMatch(/steps: 'Steps'|verify: 'Verify'|sdk: 'SDK'/)
    expect(copy).not.toContain('see the loop run')
  })

  // "Heartbeat", "loop", "pipeline" and "report key" were jargon on the
  // new-user path (integrator's walk, 2026-10-28).
  // The page read the activation payload (SDK step optional), so its
  // checklist said "You're set up, 3 of 3" under a rail saying 3 of 4, and it
  // listed the four steps a second time with its own progress bar
  // (first-time user test, 2026-10-28).
  it('reads the same setup as the rail and does not list the required steps twice', () => {
    expect(src).toMatch(/const project = legacySetup\.activeProject\r?\n/)
    expect(src).not.toContain('?? setup.activeProject')
    // Step checks use the same source, and the page waits for it.
    expect(src).not.toMatch(/[^y]setup\.isStepIncomplete\(/)
    expect(src).toContain('setup.loading || legacySetup.loading')
    expect(src).toMatch(/mode="wizard"\s+extrasOnly/)
    expect(src).not.toContain('Show setup steps')
    for (const phrase of ['Pipeline verified', 'ingest key', 'verify the full pipeline', 'open /reports', 'so the pipeline works']) {
      expect(src, phrase).not.toContain(phrase)
    }
  })

  it('says what happens in plain words on the new-user path', () => {
    for (const phrase of ['evolution loop', 'Watch the loop', 'pipeline live', 'generate a report key']) {
      expect(src, phrase).not.toContain(phrase)
    }
    const checklist = readFileSync(join(__dirname, '../components/SetupChecklist.tsx'), 'utf8')
    expect(checklist).not.toMatch(/'(SDK heartbeat|Heartbeat|Backend mismatch)'/)
    const readout = readFileSync(join(__dirname, '../components/onboarding/OnboardingSetupReadout.tsx'), 'utf8')
    expect(readout).not.toContain('No heartbeat yet')
  })

  // Round-2 review: the guide said "The rail above shows the next step" under
  // a rail with all four steps done, and Install had a second way out.
  it('reads the guide from the rail completion, with one way to Home', () => {
    expect(src).toContain('complete: wiredUp })')
    expect(src).toContain('project.required_complete >= project.required_total')
    expect(src).not.toContain('>Go to Dashboard</Btn>')
  })

  // The first-run screens said "Step 1 of 2" / "Step 2 of 2" beside a sidebar counting 4 (feedback 2026-11-22).
  it('counts the first-run screens with the rail, not a hard-coded two', () => {
    expect(src).not.toMatch(/>\s*Step [12] of 2\s*</)
    expect(src).toContain('buildSetupRail({ project: project ?? null, ttfd: null })')
    expect(src).toContain('setupProgress={firstRunProgress}')
    const screen = readFileSync(join(__dirname, '../components/onboarding/FirstDiagnosisScreen.tsx'), 'utf8')
    expect(screen).not.toMatch(/>\s*Step [12] of 2\s*</)
  })

  it('shows one Developer details bar on Fix a problem', () => {
    expect(src).toContain("!firstRun && effectiveTab !== 'diagnose'")
  })
})
