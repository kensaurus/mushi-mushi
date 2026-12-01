import { describe, expect, it } from 'vitest'
import { appIdChoices, automationLine, livePr, screensCard } from './ScreensAutoCapture'

const base = { repo: 'acme/shop', connected: true, workflowPath: '.github/workflows/mushi-screens.yml', actionsUrl: null }
const pr = (state: 'open' | 'merged' | 'closed' | null) => ({ url: 'https://github.com/acme/shop/pull/483', number: 483, state, appId: 'com.example.shop' })

describe('Automatic captures', () => {
  it('says in one line where setup stands, and that dropping screenshots still works', () => {
    expect(automationLine({ repo: null, connected: false, installed: null })).toMatch(/Link your app's GitHub repo/)
    expect(automationLine({ repo: 'acme/shop', connected: false, installed: null })).toMatch(/Connect GitHub for acme\/shop.*drop screenshots/)
    expect(automationLine({ repo: 'acme/shop', connected: true, installed: true })).toMatch(/version and build/)
  })

  // Owner, 2026-12-01: nobody copies a key. One button does it all.
  it('not set up: one line and one button, "Set it up for me"', () => {
    const v = screensCard({ ...base, installed: false, pr: null, keyState: 'missing', variableState: 'missing' })
    expect(v).toMatchObject({ state: 'problem', primary: { action: 'setup', label: 'Set it up for me' } })
    expect(v.ticks.map((t) => [t.label, t.done])).toEqual([['Key set', false], ['Workflow merged', false], ['Last capture', false]])
  })

  // The test case (the-wanting-mind): the workflow merged (pull request 483), MUSHI_PROJECT_ID set, no MUSHI_API_KEY.
  it('workflow merged and the app id set, but no key: exactly that, fixed with one press', () => {
    const v = screensCard({ ...base, installed: true, pr: pr('merged'), keyState: 'missing', variableState: 'set' })
    expect(v.line).toBe('The capture workflow has no key, so captures cannot upload.')
    expect(v.primary).toEqual({ action: 'setup', label: 'Set it up for me' })
    expect(v.ticks.map((t) => t.done)).toEqual([false, true, false])
    expect(v.ticks[2]!.fix).toBeNull()
  })

  it('offers "Merge it" only when the pull request checks passed; otherwise it links to it', () => {
    const ready = screensCard({ ...base, installed: false, pr: pr('open'), prChecks: { passing: true, pending: 0, failing: 0 }, keyState: 'set', variableState: 'set' })
    expect(ready.primary).toEqual({ action: 'merge', label: 'Merge it' })
    const running = screensCard({ ...base, installed: false, pr: pr('open'), prChecks: { passing: false, pending: 2, failing: 0 }, keyState: 'set', variableState: 'set' })
    expect(running.primary).toEqual({ action: 'open_pr', label: 'Open the pull request' })
    expect(running.line).toMatch(/still running/)
  })

  it('collapses to "Working" once a capture landed', () => {
    const v = screensCard({ ...base, installed: true, pr: null, keyState: 'set', variableState: 'set', lastCapture: { at: '2026-12-01T10:00:00Z', platform: 'android', status: 'done' } })
    expect(v.state).toBe('working')
    expect(v.primary).toBeNull()
    expect(v.line).toMatch(/^Working\. Last capture/)
    expect(screensCard({ ...base, installed: true, pr: null, keyState: 'set', variableState: 'set' }).primary).toEqual({ action: 'capture', label: 'Capture now' })
  })

  it('a key older than the one Mushi set, or a wrong app id, is not set', () => {
    expect(screensCard({ ...base, installed: true, keyState: 'stale', variableState: 'set' }).ticks[0]).toMatchObject({ done: false, detail: 'GitHub holds an older key.' })
    expect(screensCard({ ...base, installed: true, keyState: 'set', variableState: 'wrong' }).ticks[0]!.done).toBe(false)
    expect(screensCard({ ...base, installed: true, keyState: 'set_by_hand', variableState: 'set' }).ticks[0]!.done).toBe(true)
  })

  it('a pull request GitHub did not answer about never counts as open or merged', () => {
    expect(livePr({ installed: false, pr: pr(null) })).toBeNull()
    expect(livePr({ installed: false, pr: pr('closed') })).toBeNull()
  })

  it('offers the ids the repo names in the server order, app-wide ones for both phones', () => {
    const c = appIdChoices({
      appIds: [
        { id: 'com.example.shop.debug', platform: 'android', from: 'android/app/build.gradle' },
        { id: 'com.example.ios', platform: 'ios', from: 'ios/App/App.xcodeproj/project.pbxproj' },
        { id: 'com.example.shop', platform: 'both', from: 'capacitor.config.ts' },
      ],
    })
    expect(c.android.map((f) => f.id)).toEqual(['com.example.shop.debug', 'com.example.shop'])
    expect(c.ios.map((f) => f.id)).toEqual(['com.example.ios', 'com.example.shop'])
    expect(appIdChoices(null)).toEqual({ android: [], ios: [] })
  })
})
