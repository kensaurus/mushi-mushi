/**
 * @vitest-environment jsdom
 *
 * Settings → AI keys, Supabase row (ADR 0115): "Use the Supabase token saved
 * for <other app>". One button; the result or the refusal in plain words.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  reload: vi.fn(),
  data: null as unknown,
  paths: [] as Array<string | null>,
}))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    mocks.paths.push(path)
    return { data: mocks.data, loading: false, error: null, reload: mocks.reload }
  },
}))
vi.mock('../ProjectSwitcher', () => ({ useActiveProjectId: () => 'p-tsumagoi' }))

import { SupabaseTokenReuse, candidateLine, groupByToken, type ReuseCandidates } from './SupabaseTokenReuse'

const GLOT = { keyId: 'k-glot', appName: 'glot.it', label: 'read-only', keyHint: '…a1b2', expiresAt: null }
const SBC = { keyId: 'k-sbc', appName: 'Solo Boss', label: null, keyHint: '…c3d4', expiresAt: null }
const base = (over: Partial<ReuseCandidates> = {}): ReuseCandidates => ({ refSet: true, hasWorkingToken: false, canReuse: true, candidates: [GLOT], ...over })

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  mocks.apiFetch.mockReset()
  mocks.reload.mockReset()
  mocks.paths = []
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render(onSaved = vi.fn()) {
  act(() => root.render(createElement(SupabaseTokenReuse, { onSaved })))
  return onSaved
}
const button = () => [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Use the token saved for'))

describe('when it shows', () => {
  it('asks this app’s list, and shows nothing for a non-admin (no list), an app with a working token, or no other token', () => {
    for (const data of [null, base({ hasWorkingToken: true }), base({ candidates: [], canReuse: false })]) {
      mocks.data = data
      render()
      expect(host.querySelector('[data-testid="supabase-token-reuse"]')).toBeNull()
    }
    expect(mocks.paths).toContain('/v1/admin/projects/p-tsumagoi/supabase-token/reuse')
  })

  it('one saved token: one sentence and one button named for its app', () => {
    mocks.data = base()
    render()
    expect(host.textContent).toContain("glot.it already has a Supabase token. If it can read this app's project too, use it here.")
    expect(button()?.textContent).toBe('Use the token saved for glot.it')
    expect(host.querySelector('select')).toBeNull()
  })

  it('no project ref yet: the button is off and the line says what to set first', () => {
    mocks.data = base({ refSet: false, canReuse: false })
    render()
    expect((button() as HTMLButtonElement).disabled).toBe(true)
    expect(host.textContent).toContain('Set this app’s Supabase project ref in Settings › General first.')
  })

  it('several: a picker with the app, the key name and its last characters', () => {
    mocks.data = base({ candidates: [GLOT, SBC] })
    render()
    const options = [...host.querySelectorAll('option')].map((o) => o.textContent)
    expect(options).toEqual(['glot.it (read-only, ending a1b2)', 'Solo Boss (ending c3d4)'])
    expect(candidateLine(SBC)).toBe('Solo Boss (ending c3d4)')
  })
})

// P7 (2026-12-05, live on tsumagoi): one shared token saved under five apps was listed five times.
describe('one choice per token', () => {
  const shared = (keyId: string, appName: string, label = 'Supabase read-only (mushi, sbc, kenji)') => ({ keyId, appName, label, keyHint: 'sbp_fcad664a…ab50', expiresAt: null })
  const LIVE = [
    { keyId: 'k-glot', appName: 'glot.it', label: 'glot-it-readonly', keyHint: 'sbp_fcbd888d…6f68', expiresAt: null },
    shared('k-lt', 'lets-talk'),
    shared('k-mushi', 'mushi-mushi'),
    shared('k-sbc', 'Solo Boss'),
    shared('k-twm', 'the-wanting-mind', 'Supabase read-only (mushi, sbc, kenji) (from lets-talk)'),
    shared('k-yy', 'yen-yen'),
  ]

  it('groups copies of one token, names every app, and copies from the first', async () => {
    expect(groupByToken(LIVE)).toEqual([
      { keyId: 'k-glot', apps: ['glot.it'], label: 'glot-it-readonly', keyHint: 'sbp_fcbd888d…6f68' },
      { keyId: 'k-lt', apps: ['lets-talk', 'mushi-mushi', 'Solo Boss', 'the-wanting-mind', 'yen-yen'], label: 'Supabase read-only (mushi, sbc, kenji)', keyHint: 'sbp_fcad664a…ab50' },
    ])
    mocks.data = base({ candidates: LIVE })
    render()
    expect([...host.querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'glot.it (glot-it-readonly, ending sbp_fcbd888d…6f68)',
      'lets-talk, mushi-mushi, Solo Boss, the-wanting-mind and yen-yen (Supabase read-only (mushi, sbc, kenji), ending sbp_fcad664a…ab50)',
    ])
    expect(host.textContent).toContain('Other apps in this workspace have 2 Supabase tokens between them.')
    const select = host.querySelector('select') as HTMLSelectElement
    await act(async () => {
      select.value = 'k-lt'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(button()?.textContent).toBe('Use the token saved for lets-talk and 4 other apps')
    mocks.apiFetch.mockResolvedValue({ ok: false, error: { code: 'PROOF_FAILED', message: 'no' } })
    await act(async () => button()!.click())
    expect(mocks.apiFetch).toHaveBeenCalledWith('/v1/admin/projects/p-tsumagoi/supabase-token/reuse', { method: 'POST', body: JSON.stringify({ sourceKeyId: 'k-lt' }) })
  })

  it('one token under several apps: one sentence, no picker', () => {
    mocks.data = base({ candidates: LIVE.slice(1, 3) })
    render()
    expect(host.querySelector('select')).toBeNull()
    expect(host.textContent).toContain("lets-talk and mushi-mushi share one Supabase token. If it can read this app's project too, use it here.")
    expect(button()?.textContent).toBe('Use the token saved for lets-talk and 1 other app')
  })

  it('keeps rows without a hint apart', () => {
    const a = { keyId: 'a', appName: 'A', label: 'x', keyHint: null, expiresAt: null }
    const b = { keyId: 'b', appName: 'B', label: 'x', keyHint: null, expiresAt: null }
    expect(groupByToken([a, b]).map((c) => c.keyId)).toEqual(['a', 'b'])
  })
})

describe('pressing it', () => {
  it('sends only the chosen key id, then says it is checked and in use', async () => {
    mocks.data = base()
    mocks.apiFetch.mockResolvedValue({ ok: true, data: { keyHint: '…a1b2', sourceApp: 'glot.it', ref: 'trlzfrwhqhznkdxttnaq' } })
    const onSaved = render()
    await act(async () => button()!.click())
    expect(mocks.apiFetch).toHaveBeenCalledWith('/v1/admin/projects/p-tsumagoi/supabase-token/reuse', { method: 'POST', body: JSON.stringify({ sourceKeyId: 'k-glot' }) })
    expect(onSaved).toHaveBeenCalledWith('Token from glot.it checked against project trlzfrwhqhznkdxttnaq and in use here.')
    expect(mocks.reload).toHaveBeenCalled()
  })

  it('a refused proof shows the server’s reason beside the button, and nothing is saved', async () => {
    mocks.data = base()
    mocks.apiFetch.mockResolvedValue({ ok: false, error: { code: 'PROOF_FAILED', message: 'The token saved for glot.it does not reach trlzfrwhqhznkdxttnaq, so Mushi did not save it here.' } })
    const onSaved = render()
    await act(async () => button()!.click())
    expect(host.textContent).toContain('does not reach trlzfrwhqhznkdxttnaq, so Mushi did not save it here.')
    expect(onSaved).not.toHaveBeenCalled()
  })
})
