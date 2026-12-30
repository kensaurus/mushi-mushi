/**
 * @vitest-environment jsdom
 *
 * Each tester page has one filled button, the next step, and draws only what the page has whole: the share of
 * a tester's reports is left out while the page holds one of several server pages.
 */
import { act, createElement, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ asked: [] as string[], answers: {} as Record<string, unknown> }))
vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: vi.fn(async (path: string) => {
    state.asked.push(path)
    return { ok: true, data: state.answers[path.split('?')[0]!] ?? null }
  }),
}))

import { TesterAppsPage } from './TesterAppsPage'
import { TesterHomePage } from './TesterHomePage'
import { TesterSubmissionsPage } from './TesterSubmissionsPage'
import { TesterWalletPage } from './TesterWalletPage'
import { invalidateApiCache } from '../../lib/supabase'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const app = (slug: string, joined: boolean) => ({
  id: slug, slug, name: `App ${slug}`, tagline: null, description: null, heroUrl: null, platforms: ['web'], webUrl: null, appStoreUrl: null, playStoreUrl: null,
  maxBountyPoints: 100, bountySchedule: [], reputationMin: 0, targetCountries: null, joined, accepted30d: 0, submitted30d: 0, lastAcceptedAt: null,
  avgResponseHours: null, mySubmissions: 0, myAccepted: 0, myPointsEarned: 0, meetsReputationGate: true, myReputationScore: 0,
})
const report = (i: number) => ({ id: `r${i}`, appId: 'a', appName: 'App a', title: `Report ${i}`, description: '', status: i % 2 ? 'accepted' : 'pending', pointsAwarded: null, submittedAt: '2026-12-20', reviewedAt: null, reviewerNote: null })
const reports = (shown: number, total: number) => ({ items: Array.from({ length: shown }, (_, i) => report(i)), total })
const wallet = { balance: 1240, totalEarned: 2240, totalRedeemed: 1000, ytdGiftCardUsd: 10, kycThresholdUsd: 400, kycCapUsd: 599, kycRequired: false, kycCleared: false, nextRedemptionEtaHours: null, pendingRedemptions: [], recentLedger: [], catalog: [] }

let host: HTMLDivElement
let root: Root
const text = () => host.textContent ?? ''
const filled = () => [...host.querySelectorAll('.bg-brand')].filter((el) => el.matches('a,button')).map((el) => el.textContent?.trim())
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)
const open = async (Page: ComponentType, path: string, until: string) => {
  await act(async () => { root.render(createElement(MemoryRouter, { initialEntries: [path] }, createElement(Page))) })
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
    expect(text()).toContain(until)
  }, { timeout: 5_000 })
}

beforeEach(() => {
  state.asked.length = 0
  state.answers = {
    '/v1/me/tester-status': { isTester: true, handle: 'kit', reputation: 41, balance: 1240 },
    '/v1/tester/apps': [app('a', false), app('b', false)],
    '/v1/tester/submissions': reports(0, 0),
    '/v1/tester/wallet': wallet,
  }
  invalidateApiCache('/v1/')
  Element.prototype.scrollIntoView = () => {}
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('the next step', () => {
  it('is finding an app until one is joined, then reporting', async () => {
    await open(TesterHomePage, '/tester', 'Silver tester with 41 reputation')
    expect(filled()).toEqual(['Find an app to test'])

    act(() => root.unmount())
    root = createRoot(host)
    invalidateApiCache('/v1/')
    state.answers['/v1/tester/apps'] = [app('a', true), app('b', false)]
    await open(TesterHomePage, '/tester', 'Apps you test')
    expect(filled()).toEqual(['Report a bug'])
  })

  it('is joining the app a link named, and no app is pushed without one', async () => {
    await open(TesterAppsPage, '/tester/apps?highlight=b', 'You picked this')
    expect(filled()).toEqual(['Join'])
    expect(document.getElementById('tester-app-b')!.dataset.open).toBe('true')

    act(() => root.unmount())
    root = createRoot(host)
    await open(TesterAppsPage, '/tester/apps', 'App b')
    expect(filled()).toEqual([])
  })
})

describe('my reports', () => {
  it('draws what became of them when all are here', async () => {
    state.answers['/v1/tester/submissions'] = reports(4, 4)
    await open(TesterSubmissionsPage, '/tester/submissions', 'Report 3')
    expect(host.querySelector('[data-testid="stacked-share-bar"]')?.getAttribute('aria-label')).toContain('Accepted 2, Pending review 2')
    expect(button('Older')).toBeUndefined()
  })

  it('draws no share of one page, and turns to the older ones', async () => {
    state.answers['/v1/tester/submissions'] = reports(20, 45)
    await open(TesterSubmissionsPage, '/tester/submissions', '1 to 20 of 45')
    expect(host.querySelector('[data-testid="stacked-share-bar"]')).toBeNull()
    await act(async () => { button('Older')!.click() })
    await vi.waitFor(() => expect(state.asked).toContain('/v1/tester/submissions?page=2'))
  })
})

describe('the wallet', () => {
  it('draws the split only where the parts make up what was earned', async () => {
    await open(TesterWalletPage, '/tester/wallet', 'in your wallet')
    expect(host.querySelector('[data-testid="stacked-share-bar"]')).not.toBeNull()

    act(() => root.unmount())
    root = createRoot(host)
    invalidateApiCache('/v1/')
    state.answers['/v1/tester/wallet'] = { ...wallet, totalEarned: 3000 }
    await open(TesterWalletPage, '/tester/wallet', '3,000 earned')
    expect(host.querySelector('[data-testid="stacked-share-bar"]')).toBeNull()
  })

  it('asks before points are redeemed, and sends only on the answer', async () => {
    const reward = { id: 'gc10', name: '$10 gift card', description: '', pointsCost: 1000, valueUsd: 10, category: 'giftcard', icon: '', isAvailable: true, etaHours: null, conversionPreview: '' }
    state.answers['/v1/tester/wallet'] = { ...wallet, catalog: [reward] }
    state.answers['/v1/tester/wallet/redeem'] = {}
    const sent = () => state.asked.filter((path) => path.includes('/redeem')).length
    const press = async (name: string) => {
      await act(async () => { [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!.click() })
    }
    await open(TesterWalletPage, '/tester/wallet', '$10 gift card')

    await press('Redeem')
    const question = document.querySelector('[role="dialog"]')?.textContent ?? ''
    expect(question).toContain('Redeem $10 gift card?')
    expect(question).toContain('This spends 1,000 points. You keep 240.')
    expect(sent()).toBe(0)
    await press('Cancel')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(sent()).toBe(0)

    // Enter presses the button that has the focus: pressed twice on Redeem, it spends nothing.
    const enter = () => act(async () => { (document.activeElement as HTMLElement).click() })
    button('Redeem')!.focus()
    await enter()
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    expect(document.activeElement?.textContent?.trim()).toBe('Cancel')
    await enter()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(sent()).toBe(0)

    await press('Redeem')
    await press('Spend 1,000 points')
    await vi.waitFor(() => expect(sent()).toBe(1))
  })
})
