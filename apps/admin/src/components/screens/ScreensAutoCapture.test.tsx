import { describe, expect, it } from 'vitest'
import { appIdChoices, automationLine, captureOnRetry, captureStartedNote, capturesOnComputer, livePr, loadState, screensCard, workerRunLine } from './ScreensAutoCapture'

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
    // Ticks follow their order (R14): the merged workflow says "Merged." but waits for step 1's tick.
    expect(v.ticks.map((t) => t.done)).toEqual([false, false, false])
    expect(v.ticks[1]!.detail).toBe('Merged.')
    expect(v.ticks[2]!.fix).toBeNull()
  })

  // Re-check 2026-12-01 (R14): lets-talk ticked "✓ Last capture" while "Workflow merged" failed.
  it('never ticks a later step while an earlier one is not done', () => {
    const v = screensCard({ ...base, installed: false, pr: null, keyState: 'set', variableState: 'set', lastCapture: { at: '2026-11-20T10:00:00Z', platform: 'android', status: 'done' } })
    expect(v.ticks.map((t) => [t.id, t.done])).toEqual([['key', true], ['workflow', false], ['capture', false]])
    expect(v.ticks[2]!.detail).not.toBe('None yet.')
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

  // Live walk 2026-12-01: "Checking your repo…" never ended, and a failed read left the card blank.
  it('its own read always ends: checking, then slow, then the answer or an error to retry', () => {
    expect(loadState({ loading: true, error: null, hasData: false }, false)).toBe('checking')
    expect(loadState({ loading: true, error: null, hasData: false }, true)).toBe('slow')
    expect(loadState({ loading: false, error: 'The server took too long to answer.', hasData: false }, false)).toBe('failed')
    expect(loadState({ loading: false, error: null, hasData: false }, false)).toBe('failed')
    // A later reload that fails keeps the answer it had.
    expect(loadState({ loading: false, error: 'x', hasData: true }, false)).toBe('ready')
  })

  // Owner case 2026-12-01 (the-wanting-mind): three Capture now runs failed on GitHub, and the card said "Ready. No capture yet."
  it('a capture run that failed after the last capture is the problem, with its GitHub page', () => {
    const failed = { status: 'failed' as const, url: 'https://github.com/acme/shop/actions/runs/9', startedAt: '2026-12-01T09:00:00Z' }
    const v = screensCard({ ...base, installed: true, pr: null, keyState: 'set', variableState: 'set', lastRun: failed })
    expect(v.state).toBe('problem')
    expect(v.line).toMatch(/^The last capture run failed on GitHub/)
    expect(v.failedRun).toEqual({ url: failed.url, startedAt: failed.startedAt })
    expect(v.primary).toEqual({ action: 'capture', label: 'Capture again' })
    // A failure older than the last capture that landed is history: still Working.
    const older = screensCard({ ...base, installed: true, pr: null, keyState: 'set', variableState: 'set', lastRun: failed, lastCapture: { at: '2026-12-01T10:00:00Z', platform: 'android', status: 'done' } })
    expect(older.state).toBe('working')
  })

  // ADR 0079: GitHub builds the app; a computer of the person's takes the screens.
  describe('captures on your computer', () => {
    const ready = { ...base, installed: true, pr: null, keyState: 'set' as const, variableState: 'set' as const, workflowVersion: 2 as const }
    const k = { state: 'ready' as const, hostname: 'k', line: 'Captures run on your computer k.' }
    const run = (step: 'building' | 'waiting' | 'capturing' | 'done' | 'failed' | 'stopped', why: string | null = null) => ({ runId: '20261201-100000-ab12', status: 'x', step, startedAt: '2026-12-01T10:00:00Z', pages: 5, why })

    it('says where captures run, or the one thing missing', () => {
      expect(screensCard({ ...ready, worker: k }).computer).toEqual({ on: true, line: 'Captures run on your computer k.', update: null })
      const missing = screensCard({ ...ready, worker: { state: 'outdated', hostname: 'k', line: "Your worker k needs Android Studio's emulator. Install it, then restart the worker." } })
      expect(missing.computer).toEqual({ on: false, line: "Your worker k needs Android Studio's emulator. Install it, then restart the worker.", update: null })
      // An old CLI: the server sends the platform, and the card draws the update command for it.
      const old = screensCard({ ...ready, worker: { state: 'outdated', hostname: 'k', line: 'The Mushi CLI on k is too old to take captures. Update it there.', update: { platform: 'wsl2' } } })
      expect(old.computer).toEqual({ on: false, line: 'The Mushi CLI on k is too old to take captures. Update it there.', update: { platform: 'wsl2' } })
      expect(missing.primary).toEqual({ action: 'capture', label: 'Capture now' })
      expect(capturesOnComputer({ worker: { state: 'busy', hostname: 'k', line: '' } })).toBe(true)
      expect(capturesOnComputer({ worker: null })).toBe(false)
    })

    it('follows a capture from the build to the screens, with no button while it runs', () => {
      expect(screensCard({ ...ready, worker: k, workerRun: run('building') })).toMatchObject({ state: 'running', primary: null, line: 'Building your app on GitHub. Your computer takes the screens next.' })
      expect(screensCard({ ...ready, worker: k, workerRun: run('waiting') }).line).toBe('The build is ready. Waiting for k to take the screens.')
      expect(screensCard({ ...ready, worker: k, workerRun: run('capturing') }).line).toBe('Taking 5 screens on k.')
      expect(workerRunLine({ worker: k, workerRun: run('done') })).toBeNull()
    })

    // hhtp 2026-12-05: a Capture now (and iPhone) beside "Building your app"; the server now sends
    // only a capture that landed as lastCapture, so a failed one never reads as "Working".
    it('offers no second capture while one is on its way, and a failed one after the last landed is the problem', () => {
      const landed = { at: '2026-11-30T10:00:00Z', platform: 'android', status: 'done' }
      const building = screensCard({ ...ready, worker: k, workerRun: run('building'), lastCapture: landed })
      expect(building).toMatchObject({ state: 'running', primary: null })
      expect(building.ticks[2]).toMatchObject({ done: true, fix: null })
      expect(screensCard({ ...ready, worker: k, lastCapture: landed }).ticks[2]!.fix).toBe('capture')
      const failed = screensCard({ ...ready, worker: k, workerRun: run('failed', 'The capture failed while starting the emulator.'), lastCapture: landed })
      expect(failed).toMatchObject({ state: 'problem', primary: { action: 'capture', label: 'Capture again' } })
      expect(failed.line).toBe('The last capture on k did not finish: The capture failed while starting the emulator.')
    })

    it('a capture that did not finish is the problem, with its reason and Capture again', () => {
      const v = screensCard({ ...ready, worker: k, workerRun: run('failed', 'The capture failed while starting the emulator.') })
      expect(v).toMatchObject({ state: 'problem', primary: { action: 'capture', label: 'Capture again' } })
      expect(v.line).toBe('The last capture on k did not finish: The capture failed while starting the emulator.')
      // A build that failed on GitHub ends the wait: the GitHub run is the problem (the b6 line).
      const gh = { status: 'failed' as const, url: 'https://github.com/acme/shop/actions/runs/9', startedAt: '2026-12-01T10:00:30Z' }
      const built = screensCard({ ...ready, worker: k, workerRun: run('building'), lastRun: gh })
      expect(built.failedRun).toEqual({ url: gh.url, startedAt: gh.startedAt })
    })

    it('offers to update an old workflow that still starts an emulator on GitHub', () => {
      const v = screensCard({ ...ready, workflowVersion: 1, worker: k })
      expect(v.primary).toEqual({ action: 'setup', label: 'Update the workflow' })
      expect(v.line).toContain('k takes the screens')
      // Without a computer that can capture, the old workflow stays as it was.
      expect(screensCard({ ...ready, workflowVersion: 1, worker: null }).primary).toEqual({ action: 'capture', label: 'Capture now' })
    })
  })
})

// Live re-capture 2026-12-04 (lets-talk): "Capture again" answered a capture already open, and the card said "Capture started".
describe('what Capture now says', () => {
  it('a capture already on its way is said as such, never as a new start', () => {
    expect(captureStartedNote({ runId: '20261204-133410-24vw', capturedOn: 'k', already: true })).toBe('A capture is already on its way on k. Its screens show here when it lands.')
    expect(captureStartedNote({ runId: '20261204-150000-abcd', capturedOn: 'k' })).toBe('Capture started. GitHub builds your app, then k takes the screens. This usually takes 15 to 60 minutes.')
    expect(captureStartedNote({ reason: 'No computer of yours can capture.' })).toBe('Capture started on GitHub. The new screens show here when it finishes, usually in 15 to 60 minutes. No computer of yours can capture.')
  })
})

describe('Capture again from the Overview', () => {
  it("starts a capture only when a capture is the card's own next step", () => {
    expect(captureOnRetry({ state: 'problem', primary: { action: 'capture', label: 'Capture again' } })).toBe(true)
    expect(captureOnRetry({ state: 'working', primary: null })).toBe(true)
    // One on its way, or a setup step first: the card's own button says what comes first.
    expect(captureOnRetry({ state: 'running', primary: null })).toBe(false)
    expect(captureOnRetry({ state: 'problem', primary: { action: 'setup', label: 'Set it up for me' } })).toBe(false)
    expect(captureOnRetry({ state: 'problem', primary: { action: 'merge', label: 'Merge it' } })).toBe(false)
  })
})
