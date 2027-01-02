/**
 * @vitest-environment jsdom
 *
 * Security › Encryption (ADR 0136): one row per layer with one of the four status words, one
 * sentence, "Copy fix prompt" only when there is something to do, "Check it yourself" closed by
 * default, Check now posts to its route, and the page reads (comprehension guard). It never says
 * "secure" or "quantum-safe", and names the product "Mushi Mushi".
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { consoleDate } from '../../lib/format'
import { comprehensionProblems, visibleText } from '../../lib/comprehension'
import type { PqLayer, PqReadinessResponse } from '../../lib/pqReadinessView'

const state = vi.hoisted(() => ({ mutations: [] as Array<{ path: string; method?: string }>, reply: { ok: true, data: { queued: true } } as unknown }))
vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetchMutate: async (path: string, init?: { method?: string }) => {
    state.mutations.push({ path, method: init?.method })
    return state.reply
  },
}))

import { EncryptionSection } from './EncryptionSection'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const NOW = new Date('2026-12-09T06:00:00Z')
const REPO = 'Not checked: connect GitHub to check the repo.'
const layers: PqLayer[] = [
  { ruleId: 'pq_https_kex', title: '', state: 'ok', reason: "Visitors' browsers already use the new key exchange. Supabase's address does not offer it yet; that is Supabase's to turn on.", findings: [] },
  {
    ruleId: 'pq_cert_p256_ca', title: '', state: 'finding',
    reason: 'Chrome will stop trusting the certificate Supabase uses on 15 March 2027. Supabase has to replace it; nothing for you to do yet.',
    findings: [{ id: 'c1', severity: 'info', message: "Supabase's certificate chain for dxptnwrhwsqckaftyymj.supabase.co includes a P-256 CA (WE1). Supabase has to replace it before 15 March 2027.", filePath: null, line: null, fix: null, target: 'dxptnwrhwsqckaftyymj.supabase.co' }],
  },
  {
    ruleId: 'pq_jwt_legacy_secret', title: '', state: 'finding',
    reason: 'Sign-ins are signed with the legacy shared secret. Move to signing keys (Supabase guide).',
    findings: [{ id: 'j1', severity: 'warn', message: 'Sign-in tokens are signed with the legacy shared JWT secret.', filePath: null, line: null, fix: "Mushi Mushi's encryption check found that this Supabase project signs sign-in tokens with the legacy shared JWT secret.", target: null }],
  },
  { ruleId: 'pq_db_tls', title: '', state: 'unknown', reason: REPO, findings: [] },
  { ruleId: 'pq_db_ssl_enforcement', title: '', state: 'unknown', reason: 'Not checked: the saved token needs Database: Read only.', findings: [] },
  { ruleId: 'pq_runtime', title: '', state: 'unknown', reason: REPO, findings: [] },
  { ruleId: 'pq_mobile_stack', title: '', state: 'unknown', reason: REPO, findings: [] },
  { ruleId: 'pq_pinning', title: '', state: 'unknown', reason: REPO, findings: [] },
  { ruleId: 'pq_own_keys', title: '', state: 'unknown', reason: REPO, findings: [] },
]
const DATA: PqReadinessResponse = { checkedAt: '2026-12-09T05:40:00Z', status: 'warn', layers }

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  state.mutations = []
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render(data: PqReadinessResponse | null, reload = () => {}) {
  act(() => root.render(createElement(EncryptionSection, { projectId: 'p1', data, reload, now: () => NOW })))
}
const rows = () => [...host.querySelectorAll('[data-testid="encryption-row"]')]
const words = () => rows().map((r) => r.querySelector('[data-status-word]')!.getAttribute('data-status-word'))

describe('EncryptionSection', () => {
  it('shows nothing before its data has arrived', () => {
    render(null)
    expect(host.textContent).toBe('')
  })

  it('an older server answers without layers: one line, no rows, no button, no crash', () => {
    render({ available: false } as unknown as PqReadinessResponse)
    expect(host.textContent).toContain("This server doesn't have this check yet. Update it to see the result.")
    expect(rows()).toEqual([])
    expect(host.querySelector('[data-testid="encryption-check-now"]')).toBeNull()
  })

  it('one row per layer, Needs you first; the five repo layers share one Not checked row', () => {
    render(DATA)
    expect(words()).toEqual(['needs_you', 'not_checked', 'not_checked', 'ok', 'ok'])
    expect(rows()[0].textContent).toContain('Supabase sign-in keys')
    expect(rows()[1].getAttribute('data-layer')).toBe('pq_db_tls pq_runtime pq_mobile_stack pq_pinning pq_own_keys')
    expect(rows()[2].getAttribute('data-layer')).toBe('pq_db_ssl_enforcement')
    expect(host.querySelector('[data-testid="encryption-summary"]')!.textContent).toBe(`9 layers: 1 needs you, 6 not checked, 2 OK. Last checked ${consoleDate(DATA.checkedAt, { time: true })}.`)
  })

  it('Copy fix prompt only where there is something to do; Supabase-only P-256 is OK with no prompt', () => {
    render(DATA)
    const prompts = rows().map((r) => Boolean(r.querySelector('[data-testid="encryption-copy-prompt"]')))
    expect(prompts).toEqual([true, false, false, false, false])
    const p256 = rows().find((r) => r.getAttribute('data-layer') === 'pq_cert_p256_ca')!
    expect(p256.querySelector('[data-status-word]')!.getAttribute('data-status-word')).toBe('ok')
    expect(p256.querySelector('[data-testid="encryption-sentence"]')!.textContent).toBe('Chrome will stop trusting the certificate Supabase uses on 15 March 2027. Supabase has to replace it; nothing for you to do yet.')
  })

  it('"Check it yourself" is closed by default and holds the manual steps', () => {
    render(DATA)
    const manual = rows().find((r) => r.getAttribute('data-layer') === 'pq_https_kex')!.querySelector('[data-testid="encryption-manual"]') as HTMLDetailsElement
    expect(manual.open).toBe(false)
    expect(manual.textContent).toContain('X25519MLKEM768')
    expect(manual.textContent).toContain('nscurl --tls-diagnostics')
  })

  it('reads: no repeated sentence, no raw id or command outside a closed disclosure, only the four words', () => {
    render(DATA)
    expect(comprehensionProblems(host)).toEqual([])
    const text = visibleText(host)
    expect(text).not.toMatch(/\bsecure\b|quantum-safe/i)
    expect(text).not.toMatch(/\bMushi\b(?! Mushi)(?<!Mushi Mushi)/)
    // Opened, the disclosures still never say secure or quantum-safe, and name the product in full
    // (its explanation moved behind an (i), owner 2026-12-15: text walls).
    host.querySelectorAll('details').forEach((d) => d.setAttribute('open', ''))
    expect(host.textContent).not.toMatch(/\bsecure\b|quantum-safe/i)
    expect(host.textContent).toContain('Mushi Mushi')
    expect(host.textContent).not.toMatch(/\bMushi\b(?! Mushi)(?<!Mushi Mushi)/)
  })

  it('Check now posts to its route and marks every layer Running until the result lands', async () => {
    render(DATA)
    await act(async () => (host.querySelector('[data-testid="encryption-check-now"]') as HTMLButtonElement).click())
    expect(state.mutations).toEqual([{ path: '/v1/admin/projects/p1/pq-readiness/run', method: 'POST' }])
    expect(new Set(words())).toEqual(new Set(['running']))
    expect(rows().some((r) => r.querySelector('[data-testid="encryption-copy-prompt"]'))).toBe(false)
    // A newer result ends Running.
    render({ ...DATA, checkedAt: '2026-12-09T06:01:00Z' } as PqReadinessResponse)
    await act(async () => {})
    expect(words()).toEqual(['needs_you', 'not_checked', 'not_checked', 'ok', 'ok'])
    expect(host.querySelector('[data-testid="encryption-run"]')!.textContent).toContain('The check has ended.')
  })

  it('says so when no new result came, and Check now comes back', async () => {
    vi.useFakeTimers()
    try {
      render(DATA)
      const check = () => host.querySelector('[data-testid="encryption-check-now"]') as HTMLButtonElement
      await act(async () => check().click())
      expect(check().disabled).toBe(true)
      await act(async () => void vi.advanceTimersByTime(5 * 60_000))
      expect(host.querySelector('[data-testid="encryption-run"]')!.textContent).toContain('No new result after 5 minutes.')
      expect(check().disabled).toBe(false)
      expect(words()).toContain('needs_you')
    } finally {
      vi.useRealTimers()
    }
  })
})

// Text walls round 4: a partial read keeps its reason on screen, short; the full sentence is the tooltip.
describe('compactPqSentence', () => {
  it('shortens the partial-read and no-site sentences and keeps anything else', async () => {
    const { compactPqSentence } = await import('./EncryptionSection')
    expect(compactPqSentence('Not checked fully: Mushi Mushi read 80 files (its limit) and found no certificate pin in them.')).toBe('80 files read (its limit) · none found')
    expect(compactPqSentence('Not checked: this app declares no site address, so there is no site to test.')).toBe('Not checked: no site address declared')
    expect(compactPqSentence('Your server offers the new key exchange.')).toBeNull()
  })
})
