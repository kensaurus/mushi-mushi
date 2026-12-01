import { describe, expect, it } from 'vitest'
import { appIdChoices, automationLine, livePr, prBlockedReason, setupSteps } from './ScreensAutoCapture'

describe('Set up automatic captures', () => {
  it('says in one line where setup stands, and that dropping screenshots still works', () => {
    expect(automationLine({ repo: null, connected: false, installed: null })).toMatch(/Link your app's GitHub repo/)
    expect(automationLine({ repo: 'acme/shop', connected: false, installed: null })).toMatch(/Connect GitHub for acme\/shop.*drop screenshots/)
    expect(automationLine({ repo: 'acme/shop', connected: true, installed: false })).toMatch(/adds a small workflow to acme\/shop/)
    expect(automationLine({ repo: 'acme/shop', connected: true, installed: true })).toMatch(/version and build/)
  })

  // Live walk 2026-12-01: a reload forgot the pull request and the button stayed live.
  const pr = (state: 'open' | 'merged' | 'closed' | null) => ({ url: 'https://github.com/acme/shop/pull/1042', number: 1042, state, appId: 'com.example.shop' })

  it('shows three steps, each ticked only when GitHub says it is done', () => {
    expect(setupSteps({ installed: false, pr: pr('open'), keyPresent: true, variablePresent: null }).map((s) => [s.label, s.done])).toEqual([
      ['Add the key', false],
      ['Merge pull request #1042', false],
      ['Capture now', false],
    ])
    expect(setupSteps({ installed: false, pr: pr('merged'), keyPresent: true, variablePresent: true }).map((s) => s.done)).toEqual([true, true, false])
    expect(setupSteps({ installed: true, pr: null, keyPresent: null, variablePresent: null }).map((s) => s.done)).toEqual([false, true, false])
  })

  it('never offers a second pull request while one is open, and always says why the button is off', () => {
    expect(prBlockedReason({ installed: false, pr: pr('open') }, 'com.example.shop')).toBe('Pull request #1042 is open: merge it first.')
    expect(prBlockedReason({ installed: false, pr: pr(null) }, 'com.example.shop')).toMatch(/#1042 is open/)
    expect(prBlockedReason({ installed: false, pr: null }, '')).toBe("Enter your app's id.")
    expect(prBlockedReason({ installed: false, pr: null }, 'not an id')).toMatch(/com\.example\.app/)
    expect(prBlockedReason({ installed: false, pr: pr('closed') }, 'com.example.shop')).toBeNull()
    expect(livePr({ installed: false, pr: pr('closed') })).toBeNull()
  })

  it('offers the ids the repo names: app-wide ones for both phones', () => {
    const c = appIdChoices({
      appIds: [
        { id: 'com.example.shop', platform: 'both', from: 'capacitor.config.ts' },
        { id: 'com.example.shop', platform: 'android', from: 'android/app/build.gradle' },
        { id: 'com.example.shop.debug', platform: 'android', from: 'android/app/build.gradle' },
        { id: 'com.example.ios', platform: 'ios', from: 'ios/App/App.xcodeproj/project.pbxproj' },
      ],
    })
    expect(c.android.map((f) => f.id)).toEqual(['com.example.shop', 'com.example.shop.debug'])
    expect(c.ios.map((f) => f.id)).toEqual(['com.example.shop', 'com.example.ios'])
    expect(appIdChoices(null)).toEqual({ android: [], ios: [] })
  })
})
