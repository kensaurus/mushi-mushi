// SPDX-License-Identifier: MIT
/**
 * What the studio's page says, run from the page itself: the part of its script between
 * "pure:start" and "pure:end" touches no page and no network.
 */
import { describe, expect, it } from 'vitest'
import { STUDIO_PAGE } from './studio-page.js'

const pure = STUDIO_PAGE.slice(STUDIO_PAGE.indexOf('/* pure:start */'), STUDIO_PAGE.indexOf('/* pure:end */'))
const page = new Function(`${pure}\nreturn { esc, rich, dur, differences, picturesOf, attemptWords, stopAdvice, withoutResume: typeof withoutResume === 'function' ? withoutResume : (t) => t, doneWords, costOf, payer, checkerWanted, sentence, keptForm: typeof keptForm === 'function' ? keptForm : (v) => v, wantsEyes: typeof wantsEyes === 'function' ? wantsEyes : () => false }`)() as Record<string, (...args: unknown[]) => any>

const probes = (x: object = {}) => ({ axe: [], overflowX: false, smallTargets: 0, consoleErrors: [], cls: 0, ...x })
const shot = (png: string, x: object = {}) => ({ png, penalty: 0, probes: probes(x) })
const attempt = (n: number, outcome: string, x: object = {}) => ({ n, outcome, reason: '', pixelDiff: {}, after: { mobile: shot(`iter${n}-mobile.png`), desktop: shot(`iter${n}-desktop.png`) }, ...x })
const screen = (iterations: object[], x: object = {}) => ({ surface: { key: 'home-1', label: 'Home' }, status: 'accepted', baseline: { mobile: shot('base-mobile.png'), desktop: shot('base-desktop.png') }, iterations, ...x })
const run = (x: object = {}) => ({ phase: 'failed', agent: 'claude-code', error: null, surfaces: [], options: { devCommand: 'npm run dev -- --port {port}' }, ...x })

describe('which pictures a screen shows', () => {
  // The last attempt's picture was shown even when it had been taken back, under a chip that said "Improved".
  it('shows the first picture against the last kept one, not against an attempt taken back later', () => {
    const p = page.picturesOf(screen([attempt(1, 'accepted'), attempt(2, 'accepted'), attempt(3, 'rejected')]), 'mobile', null)
    expect([p.kind, p.before.png, p.after.png]).toEqual(['kept', 'base-mobile.png', 'iter2-mobile.png'])
  })

  it('shows one attempt against the state it started from when it is picked', () => {
    const p = page.picturesOf(screen([attempt(1, 'accepted'), attempt(2, 'rejected'), attempt(3, 'rejected')]), 'mobile', 3)
    expect([p.kind, p.before.png, p.after.png]).toEqual(['back', 'iter1-mobile.png', 'iter3-mobile.png'])
  })

  it('shows what was tried when nothing was kept, and the first picture alone before any attempt', () => {
    expect(page.picturesOf(screen([attempt(1, 'rejected')], { status: 'reverted' }), 'desktop', null)).toMatchObject({ kind: 'back', after: { png: 'iter1-desktop.png' } })
    expect(page.picturesOf(screen([], { status: 'pending' }), 'mobile', null)).toMatchObject({ kind: 'before', after: null })
  })

  it('shows a screen that another change moved as it was kept and as it is now', () => {
    const p = page.picturesOf(screen([attempt(1, 'accepted')], { status: 'regressed' }), 'mobile', null)
    expect([p.kind, p.before.png, p.after.png]).toEqual(['moved', 'iter1-desktop.png', 'shots/home-1/regressed-desktop.png'])
  })
})

describe('the measured difference in words', () => {
  it('names what got worse first, then what was fixed, then what is still there', () => {
    const contrast = { id: 'color-contrast', impact: 'serious', help: 'Elements must meet…', count: 3, targets: [] }
    const before = probes({ axe: [{ ...contrast, id: 'label', count: 2 }, contrast], overflowX: true })
    const after = probes({ axe: [contrast], smallTargets: 4 })
    expect(page.differences(before, after).map((d: { text: string }) => d.text)).toEqual([
      'Buttons or links too small to tap (under 24 px): 4 new',
      'Fields without a name: 2 → 0',
      'The page scrolls sideways: fixed',
      'Text too faint against its background: still 3',
    ])
    expect(page.differences(probes(), probes())).toEqual([])
  })

  it('says why an attempt was taken back without scores or rule names', () => {
    const worse = attempt(1, 'rejected', { reason: 'Rolled back: mobile: tap targets under 24 px 0 → 2 (problem score 0 → 4).', after: { mobile: shot('m.png', { smallTargets: 2 }), desktop: shot('d.png') } })
    expect(page.attemptWords(screen([worse]), worse)).toBe('Got worse: Buttons or links too small to tap (under 24 px): 2 new (phone).')
    // A page that broke comes first: a small fault beside it must not hide it.
    const broke = attempt(1, 'rejected', { reason: 'Rolled back: mobile: the page now answers HTTP 500; mobile: most of the page is gone (900 → 12 characters of text); mobile: tap targets under 24 px 0 → 2 (problem score 0 → 4).', after: worse.after })
    expect(page.attemptWords(screen([broke]), broke)).toBe('Got worse: The page shows an error (HTTP 500); Most of the page is gone; Buttons or links too small to tap (under 24 px): 2 new (phone).')
    const unmeasured = attempt(1, 'rejected', { reason: 'Rolled back: mobile: overlapping or oversized boxes 0 → 1 (problem score 0 → 2).' })
    expect(page.attemptWords(screen([unmeasured]), unmeasured)).toBe('Got worse: phone: overlapping or oversized boxes 0 → 1.')
    const noPicture = attempt(1, 'agent_failed', { after: {}, reason: 'Step 1/3: The agent exited with code 1.' })
    expect(page.attemptWords(screen([noPicture]), noPicture)).toBe('The agent exited with code 1.')
  })
})

describe('a kept change a person should look at', () => {
  const words = (reason: string) => {
    const i = attempt(1, 'accepted', { needsReview: true, reason, pixelDiff: { mobile: 0.12 } })
    return page.attemptWords(screen([i]), i)
  }
  it('says what to look at: code that shows nothing, or a button that is gone', () => {
    expect(words('Kept, needs your review: the edit changed 2 file(s) but nothing visible in a still screenshot (motion, haptics or another screen). Read the diff.')).toBe('Nothing visible changed: read the code before you merge.')
    expect(words('Kept, needs your review: a button or link is gone (“Sign in”). Problem score mobile 4→0.')).toBe('A button or link is gone (“Sign in”). Check that this is right before you merge.')
    expect(words('Step 2/4: Kept, needs your review: 5 buttons or links are gone (“A. Problem”, “B”, “C”, “D”, …). Problem score mobile 0→0, desktop 0→0.')).toBe('5 buttons or links are gone (“A. Problem”, “B”, “C”, “D”, …). Check that this is right before you merge.')
    expect(words('')).toBe('Look at this change before you merge.')
  })
})

// The header said "1 screen needs your eyes first" while every screen in the list said "Kept".
it('marks the same screens in the list as the finished line counts', () => {
  const surfaces = [screen([attempt(1, 'accepted', { needsReview: true }), attempt(2, 'accepted')]), screen([attempt(1, 'accepted')]), screen([attempt(1, 'accepted')], { status: 'regressed' }), screen([attempt(1, 'accepted', { needsReview: true })], { status: 'iterating' })]
  expect(surfaces.map((s) => page.wantsEyes(s))).toEqual([true, false, true, false])
  expect(page.doneWords(run({ phase: 'done', surfaces })).text).toMatch(/2 screens need your eyes first/)
})

describe('what to do next when a run ends early', () => {
  const next = (x: object, interrupted = false) => page.stopAdvice(run(x), interrupted)
  it('gives each failure its own next step', () => {
    expect(next({ stopped: true, error: 'Stopped from the studio.' })).toMatchObject({ tone: 'stopped', action: 'resume' })
    expect(next({ phase: 'install' }, true)).toMatchObject({ tone: 'stopped', action: 'resume' })
    expect(next({ error: 'Agent check failed: claude-code exited with code 1. The agent is not signed in.' })).toMatchObject({ title: 'Your coding agent is not signed in', command: 'claude auth login', action: 'resume' })
    // Resume would run the same broken command again.
    expect(next({ error: 'Dev server did not answer on http://localhost:59496 within 180s' })).toMatchObject({ title: 'Your app did not start', command: 'npm run dev -- --port {port}', action: 'change' })
    expect(next({ error: 'No screen to work on: mapping found no page.' })).toMatchObject({ title: 'No page was found in your app', action: 'change' })
    expect(next({ error: 'Install failed in the worktree: npm ci\nThe last lines it printed:\nnpm error' })).toMatchObject({ action: 'change' })
    expect(next({ error: "The run's worktree C:/x is gone, so this run cannot continue." })).toMatchObject({ action: 'change' })
    expect(next({ error: 'page.evaluate: Execution context was destroyed' })).toMatchObject({ title: 'The run stopped with an error', action: 'resume' })
  })

  it.each(['You’ve hit your session limit · resets 3pm', 'Weekly limit reached', 'Credit balance is too low', 'Claude AI usage limit reached|1767080000', 'You exceeded your current quota'])('knows a spent plan by the agent’s words and by the run’s own: %s', (said) => {
    const title = 'Your coding agent’s plan has no usage left'
    expect(next({ error: `Agent check failed: claude-code exited with code 1. It said: “${said}”` })).toMatchObject({ title, action: 'resume' })
    expect(next({ error: 'claude-code stopped on "Contact". Your plan has no usage left for now. Wait until it is back, or choose another agent or model.' })).toMatchObject({ title, action: 'resume' })
  })

  it('names what the project or the agent still needs, and offers Resume only where it can work', () => {
    expect(next({ error: 'This repository has no commit yet, and a run starts from one. Commit your app once, then start again.' })).toMatchObject({ title: 'Your project is not ready for a run', action: 'resume' })
    expect(next({ error: 'C:/x is not in a git repository. A run keeps its changes on a git branch.' })).toMatchObject({ title: 'Your project is not ready for a run' })
    expect(next({ error: 'git is not installed, or this terminal cannot find it.' })).toMatchObject({ title: 'Your project is not ready for a run' })
    expect(next({ error: 'There is no branch or commit called origin/x here.' })).toMatchObject({ title: 'Your project is not ready for a run' })
    expect(next({ error: 'Agent check failed: could not start codex: spawn codex ENOENT. Is it installed and on PATH? The agent is not installed, or this terminal cannot find it.' })).toMatchObject({ title: 'Your coding agent is not installed', action: 'resume' })
    expect(next({ error: 'The install did not finish within 15 minutes: npm ci' })).toMatchObject({ title: 'Your app’s packages did not install', action: 'change' })
    expect(next({ error: 'The run branch mushi-ux/x no longer holds its last kept commit 12345678: it was changed outside the run. Start a new run.' })).toMatchObject({ title: 'The branch of this run was changed', action: 'change' })
  })

  it('does not take the app’s own words for the agent’s', () => {
    expect(next({ error: 'No screen to work on: all 2 page(s) were skipped (HTTP 401).\nThe dev server said: Unauthorized' })).toMatchObject({ title: 'No page was found in your app' })
    expect(next({ error: 'Install failed in the worktree: npm ci\nThe last lines it printed:\nnpm error Disk quota exceeded' })).toMatchObject({ title: 'Your app’s packages did not install' })
  })

  it('treats a finished run without screens as one that found no page', () => {
    expect(next({ phase: 'done' })).toMatchObject({ title: 'No page was found in your app' })
  })

  it('counts a finished run by what was kept', () => {
    expect(page.doneWords(run({ phase: 'done', surfaces: [screen([attempt(1, 'accepted')]), screen([attempt(1, 'rejected')])] })).title).toBe('Finished: changes kept on 1 of 2 screens')
    expect(page.doneWords(run({ phase: 'done', surfaces: [screen([attempt(1, 'rejected')])] })).title).toBe('Finished: nothing was changed')
  })

  it('does not say that every attempt made something worse when the agent never finished one', () => {
    const cut = screen([attempt(1, 'agent_failed')], { status: 'blocked' })
    const { text } = page.doneWords(run({ phase: 'done', surfaces: [cut, screen([attempt(1, 'rejected')], { status: 'reverted' })] }))
    expect(text).toContain('1 screen was not finished')
    expect(text).not.toMatch(/every attempt/i)
  })

  // A view that cannot resume shows the command instead of naming a button that is not there.
  it('leaves whole sentences when there is no Resume button to press', () => {
    const errors = ['Agent check failed: The agent is not signed in.', 'Agent check failed: x', 'claude-code stopped on "Contact". Your plan has no usage left for now.', 'There is no branch or commit called origin/x here.', 'page.evaluate: Execution context was destroyed']
    for (const x of [{ stopped: true }, ...errors.map((error) => ({ error }))]) {
      const text = page.withoutResume(next(x).text)
      expect(text).toMatch(/[a-z]\.$/)
      expect(text).not.toMatch(/resume/i)
    }
    expect(page.withoutResume('Sign in once in a terminal, then press Resume.')).toBe('Sign in once in a terminal.')
  })
})

it('counts again when any choice behind the estimate changes', () => {
  const estimate = STUDIO_PAGE.slice(STUDIO_PAGE.indexOf('function estimate()'), STUDIO_PAGE.indexOf('const accounts'))
  const read = new Set([...estimate.matchAll(/\$\('(f-[a-z]+)'\)\.(?:checked|value)|num\('(f-[a-z]+)'/g)].map((m) => m[1] ?? m[2]))
  const listened = /for \(const id of \[([^\]]*)\]\) \$\(id\)\.addEventListener\('input', estimate\)/.exec(STUDIO_PAGE)?.[1] ?? ''
  expect(read.size).toBeGreaterThan(3)
  expect([...read].filter((id) => !listened.includes(`'${id}'`))).toEqual([])
})

describe('what a run uses', () => {
  // The limits of loop.ts: a plan gets the attempt's minutes but no more than 6, and each plan and change 3 more to finish.
  it('counts attempts, the longest agent time, and the second look', () => {
    expect(page.costOf({ screens: 3, tries: 3, minutes: 8, steps: true, checker: 'claude-opus-5-5' })).toMatchObject({ tries: 9, worst: 126, money: [expect.closeTo(1.8), 4.5] })
    expect(page.costOf({ screens: 1, tries: 1, minutes: 5, steps: false, checker: null })).toMatchObject({ worst: 8, money: null })
  })

  it('says whose usage it is: a key in the terminal goes before the plan', () => {
    expect(page.payer({ name: 'claude-code', label: 'Claude Code' })).toBe('your own Claude plan')
    expect(page.payer({ name: 'claude-code', label: 'Claude Code', key: 'ANTHROPIC_API_KEY' })).toBe('the API key in this terminal (ANTHROPIC_API_KEY), billed per use')
  })

  // "None" was saved as null and read back as "not chosen", so the paid second look came back on.
  it('keeps the second look off once it was switched off', () => {
    expect(page.checkerWanted({ checkerModel: null }, true)).toBe('')
    expect(page.checkerWanted({}, true)).toBe('claude-code|claude-opus-5-5')
    expect(page.checkerWanted({}, false)).toBe('')
  })
})

it('says before the start that the written review is billed to the API key', () => {
  const estimate = STUDIO_PAGE.slice(STUDIO_PAGE.indexOf('function estimate()'), STUDIO_PAGE.indexOf('const accounts'))
  const shown = (review: boolean) => {
    const fields: Record<string, object> = { 'f-judge': { checked: review }, 'f-base': { value: 'HEAD' } }
    const $ = (id: string) => (fields[id] ??= {})
    const run = new Function('$', 'num', 'scope', 'paths', 'checkerPick', 'agentOf', 'options', `${pure}\n${estimate}\nestimate()`)
    run($, (_id: string, d: number) => d, () => 'whole', () => [], () => ({ model: null }), () => ({ name: 'claude-code' }), { head: 'main' })
    return (fields['f-estimate'] as { innerHTML: string }).innerHTML
  }
  expect(shown(true)).toMatch(/written review .*Anthropic API key/)
  expect(shown(false)).not.toMatch(/written review/)
})

it('does not take a list that could not load yet for the person’s choice', () => {
  // Signed out: Claude is not offered for the second look and no model is listed.
  const form = { agent: 'claude-code', devCommand: 'npm start', model: null, checkerModel: null, checkerVia: 'claude-code' }
  const unseen = { checker: false, models: false }
  const fresh = page.keptForm(form, null, unseen)
  expect(fresh).toEqual({ agent: 'claude-code', devCommand: 'npm start' })
  expect(page.checkerWanted(fresh, true)).toBe('claude-code|claude-opus-5-5')
  const saved = { agent: 'claude-code', model: 'm1', checkerModel: 'claude-sonnet-5-5', checkerVia: 'claude-code' }
  expect(page.keptForm(form, saved, unseen)).toMatchObject({ devCommand: 'npm start', model: 'm1', checkerModel: 'claude-sonnet-5-5' })
  expect(page.keptForm(form, { ...saved, agent: 'codex' }, unseen)).not.toHaveProperty('model')
  // Offered and switched off is a choice.
  expect(page.keptForm(form, saved, { checker: true, models: true })).toEqual(form)
})

describe('texts from outside', () => {
  it('never become markup', () => {
    expect(page.rich('<img src=x onerror=alert(1)> `a<b`')).toBe('&lt;img src=x onerror=alert(1)&gt; <code>a&lt;b</code>')
  })
})
