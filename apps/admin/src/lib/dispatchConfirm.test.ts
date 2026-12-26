// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { NOT_SENT } from './connection'
import { dispatchBlock, dispatchConfirmBody, dispatchErrorText, featureRequestDispatchBlock, shortRepoName } from './dispatchConfirm'

describe('featureRequestDispatchBlock (console mirror of the server gate)', () => {
  const widgetFeature = { user_category: 'other', user_intent: 'Feature request' }

  it('disables Dispatch on a feature request the classifier categorized (469f6962)', () => {
    expect(
      featureRequestDispatchBlock({ ...widgetFeature, category: 'visual', stage1_classification: { category: 'visual' } }),
    ).toMatch(/Feature request/)
    expect(featureRequestDispatchBlock({ user_category: 'feature', category: 'other' })).not.toBeNull()
  })

  it('enables it after a human re-categorization, and never blocks a bug', () => {
    expect(
      featureRequestDispatchBlock({ ...widgetFeature, category: 'bug', stage1_classification: { category: 'other' } }),
    ).toBeNull()
    expect(featureRequestDispatchBlock({ user_category: 'bug', category: 'bug' })).toBeNull()
  })

  it("enables it once a person confirms a category, even the classifier's own", () => {
    expect(
      featureRequestDispatchBlock({ ...widgetFeature, category: 'visual', stage2_analysis: { category: 'visual' }, category_confirmed_at: '2026-10-08T12:00:00Z' }),
    ).toBeNull()
  })
})

describe('shortRepoName', () => {
  it.each([
    ['https://github.com/example/my.app', 'example/my.app'],
    ['https://github.com/example/my.app.git', 'example/my.app'],
    ['git@github.com:example/shop.git', 'example/shop'],
    ['https://github.com/example/shop/', 'example/shop'],
    ['https://gitlab.com/example/shop.git', 'gitlab.com/example/shop'],
  ])('%s', (url, name) => expect(shortRepoName(url)).toBe(name))
})

describe('dispatchConfirmBody', () => {
  // user-walk 2026-12-07: a Cursor run uses Cursor credit, not the LLM budget, and the model is named.
  it('on Cursor, says whose credit pays and which model runs', () => {
    const body = dispatchConfirmBody({ repoUrl: 'https://github.com/acme/shop', baseBranch: 'main', cursor: { model: 'grok-4.7?reasoning_effort=xhigh' } })
    expect(body).toMatch(/^Cursor reads the code, drafts a change with the credit of the account below, and opens a draft PR on acme\/shop against the main branch\./)
    expect(body).toContain('It runs Grok 4.7')
    expect(body).not.toContain('LLM budget')
    expect(dispatchConfirmBody({ repoUrl: null, baseBranch: null, cursor: { model: null } })).not.toContain('It runs')
  })
  it('names no model as the one that will run while Mushi Mushi still has to pick it', () => {
    const body = (model: string | null) => dispatchConfirmBody({ repoUrl: null, baseBranch: null, cursor: { model, modelBy: 'mushi' } })
    expect(body('grok-4.7?context=500k&reasoning_effort=high')).toContain('Mushi Mushi picks the model when the fix starts, by what has worked and what it costs. The last fix ran Grok 4.7 (High, 500K).')
    expect(body('grok-4.7')).not.toContain('It runs')
    expect(body(null)).not.toContain('The last fix ran')
  })
  it('names the target repo, the base branch and the draft PR', () => {
    const body = dispatchConfirmBody({
      repoUrl: 'https://github.com/kensaurus/mushi-mushi',
      baseBranch: 'master',
    })
    expect(body).toContain('kensaurus/mushi-mushi')
    expect(body).toContain('the master branch')
    expect(body).toContain('opens a draft PR')
    expect(body).toContain('LLM budget')
  })

  it('stays honest when the repo or branch is unknown', () => {
    const body = dispatchConfirmBody({ repoUrl: null, baseBranch: null })
    expect(body).toContain('the connected repo')
    expect(body).toContain('its default branch')
  })

  it('reduces repo URLs to a short name', () => {
    expect(dispatchConfirmBody({ repoUrl: 'https://github.com/acme/shop.git', baseBranch: 'main' })).toContain(
      'on acme/shop against',
    )
    expect(dispatchConfirmBody({ repoUrl: 'https://gitlab.example.com/acme/shop', baseBranch: 'main' })).toContain(
      'on gitlab.example.com/acme/shop against',
    )
  })
})

describe('dispatchBlock (one gate for every dispatch control, #19)', () => {
  const ready = { loading: false, ready: true, failing: [] }
  it('blocks fixed and dismissed reports', () => {
    expect(dispatchBlock({ report: { status: 'fixed' }, preflight: ready }).blocked).toBe(true)
    expect(dispatchBlock({ report: { status: 'dismissed' }, preflight: ready }).reason).toMatch(/dismissed/)
  })
  it('blocks a feature request until it is re-categorized', () => {
    const r = dispatchBlock({ report: { status: 'new', user_category: 'feature', category: 'other' }, preflight: ready })
    expect(r.reason).toMatch(/Feature request/)
  })
  it('blocks a machine guess until a person promotes it (ADR 0075 §7)', () => {
    expect(dispatchBlock({ report: { status: 'classified', lane: 'signal' }, preflight: ready })).toEqual({
      blocked: true,
      reason: 'No person reported this. Promote it to a bug first, then send a fix.',
    })
    expect(dispatchBlock({ report: { status: 'classified', lane: 'bug' }, preflight: ready }).blocked).toBe(false)
    expect(dispatchErrorText({ code: 'SIGNAL_NOT_PROMOTED' })).toMatch(/Promote it to a bug first/)
  })
  it('blocks on failing preflight and names what is missing', () => {
    const r = dispatchBlock({
      report: { status: 'new' },
      preflight: { loading: false, ready: false, failing: [{ label: 'Autofix enabled' }] },
    })
    expect(r).toEqual({ blocked: true, reason: 'Set up first: Autofix enabled.' })
  })
  it('a setup that could not be read is not called missing; without a network the press says why', () => {
    const unread = { loading: false, ready: false, error: 'Failed to fetch', failing: [] }
    expect(dispatchBlock({ report: { status: 'new' }, preflight: unread })).toEqual({ blocked: true, reason: 'The fix setup could not be checked. Try again in a minute.' })
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    expect(dispatchBlock({ report: { status: 'new' }, preflight: unread })).toEqual({ blocked: false, reason: null })
    expect(dispatchBlock({ report: { status: 'fixed' }, preflight: unread }).blocked).toBe(true)
    online.mockRestore()
  })
  it('blocks without a reason while a dispatch is in flight, and allows otherwise', () => {
    expect(dispatchBlock({ report: { status: 'new' }, preflight: ready, busy: true })).toEqual({ blocked: true, reason: null })
    expect(dispatchBlock({ report: { status: 'classified' }, preflight: ready })).toEqual({ blocked: false, reason: null })
    // Preflight still loading never blocks on its own.
    expect(dispatchBlock({ report: { status: 'new' }, preflight: { loading: true, ready: false, failing: [] } }).blocked).toBe(false)
  })
})

describe('dispatchErrorText (#86)', () => {
  it('without a network, says that it is not sent later', () => {
    expect(dispatchErrorText({ code: 'NETWORK_ERROR', message: NOT_SENT })).toBe(NOT_SENT)
    expect(dispatchErrorText({ code: 'NETWORK_ERROR', message: 'Failed to fetch' })).not.toContain('not sent later')
  })
  it('never shows the error code', () => {
    for (const code of ['AUTOFIX_DISABLED', 'FEATURE_REQUEST', 'ALREADY_DISPATCHED', 'DISPATCH_FAILED', undefined]) {
      const text = dispatchErrorText({ code, message: 'Enable Autofix in project settings first' })
      expect(text).not.toMatch(/[A-Z]{3,}_[A-Z_]+/)
    }
    expect(dispatchErrorText({ code: 'AUTOFIX_DISABLED' })).toMatch(/Auto-fix is off/)
  })
})
