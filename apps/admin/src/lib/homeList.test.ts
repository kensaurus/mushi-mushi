/**
 * FILE: apps/admin/src/lib/homeList.test.ts
 * PURPOSE: ADR 0176: Home, the menu and All apps put the same thing first, and none of them says "nothing" over a
 *          read that failed.
 */
import { describe, expect, it } from 'vitest'
import { appSignals } from './appSignals'
import { homeLead, homeTasks } from './homeFirst'
import { homeList, menuNeeds, setupLead, type HomeListInput, type SetupLead } from './homeList'
import type { PortfolioCard } from './portfolioTypes'
import type { FixFirstItem, NeedsYouItem } from './projectHome'
import type { SetupStep } from './useSetupStatus'

const P = '11111111-1111-4111-8111-111111111111'
const ok = <T>(data: T) => ({ status: 'ok' as const, data, connect: null, error: null })
const row = (id: string, over: Partial<NeedsYouItem> = {}): NeedsYouItem => ({ id, impact: 50, text: `Thing ${id}.`, action: { label: 'Open', to: `/${id}` }, ...over })
const SET_UP: SetupLead = { known: true, openStep: null, openStepAt: null, firstReport: false }
const COUNTS = { shipped: 10, unreviewed: 10, high: 7, highUnreviewed: 7, leadUnreviewed: 7, riskUnknown: 0, riskUnknownUnreviewed: 0, acknowledged: 0, highUnreadLeastMinutes: 0, agedOutUnread: 0, agedOutHigh: 0, agedOutLeastMinutes: 0, acceptedUnread: 0, acceptedSample: 0, reverted: 0 }
const SECURITY = { open: 8, reproduced: 0, verified: 8, suspected: 0, notRated: 0, held: 0, beingFixed: 0, fixWaiting: 0, waitingForRelease: 0, notStarted: 8, notStartedCritical: 0, notStartedHigh: 0, unsorted: 0 }

function list(over: Partial<HomeListInput> & { items?: NeedsYouItem[]; causes?: FixFirstItem[]; partial?: string[] } = {}) {
  const { items = [], causes = [], partial = [], ...rest } = over
  return homeList({
    projectId: P,
    home: { data: { needsYou: ok(items), fixFirst: ok(causes), ownerGates: [], partial }, failed: false },
    security: { data: { ...SECURITY, open: 0, verified: 0, notStarted: 0 }, failed: false },
    held: { kind: 'ready', counts: { ...COUNTS, unreviewed: 0, highUnreviewed: 0, leadUnreviewed: 0 } } as HomeListInput['held'],
    role: { canAct: true, operator: false, known: true, failed: false },
    setup: SET_UP,
    ...rest,
  })
}
const RED = row('ci_red', { count: 3, text: '3 code checks fail on your main branch.', action: { label: 'See what failed', to: '/ci' } })
const BUSY = {
  items: [row('fixes_need_you', { count: 1, text: '1 bug needs your decision.' }), RED, row('worker_run_stuck:c1')],
  causes: [{ id: 'k', key: 'k', part: 'ai_keys', severity: 'critical', title: 'The key is used up.', detail: '', affects: 4, fix: { kind: 'one_click', label: 'Fix it', to: '/fix/k' } } as FixFirstItem],
  security: { data: SECURITY, failed: false },
  held: { kind: 'ready', counts: COUNTS } as HomeListInput['held'],
}

describe('one order for Home, the menu and All apps', () => {
  it('the menu lists Home\'s tasks, one for one and in Home\'s order', () => {
    const home = list(BUSY)
    const menu = menuNeeds(home, SET_UP)
    expect(menu.map((n) => n.id)).toEqual(homeTasks(home.tasks).map((t) => t.id))
    expect(menu.map((n) => `${n.count ?? ''} ${n.words}`.trim())).toEqual([
      '3 code checks fail', '8 possible security problems', '10 live changes to read', 'The key is used up', '1 bug to decide in Fixes', 'Thing worker_run_stuck:c1',
    ])
  })

  // Two newcomers were sent to two places by two pages about the same app (2027-01-01).
  it('failing code checks lead all three, whatever else waits', () => {
    const home = list(BUSY)
    const card: PortfolioCard = {
      projectId: P, name: 'Shop', slug: 'shop', kind: 'app', kindSource: 'declared', worst: 'drift', elements: {}, error: null, needsLook: [], sdk: [], latestRelease: null, lastDeploy: null,
      openReports: 40, ciFailsToday: 3, unreadable: [],
      radar: { checkedAt: null, status: 'pass', open: { error: 0, warn: 0, info: 0 }, unchecked: 0, errored: 0 },
      spend: { llmUsd30d: 0, llmCalls30d: 0, partial: false, autofixCapUsd: null, monthlyLlmBudgetUsd: null, capsKnown: true },
    }
    const app = appSignals(card, new Map(), Date.now())
    expect(homeLead(home.tasks, P, (s) => s)!.id).toBe('ci_red')
    expect(menuNeeds(home, SET_UP)[0]).toEqual({ id: 'ci_red', count: 3, words: 'code checks fail', to: '/ci' })
    expect(app.reasons.map((r) => r.id).slice(0, 2)).toEqual(['ci', 'bugs'])
  })

  it('leaves out what waits in another app, and puts an open setup step first as Home does', () => {
    const elsewhere = [row('gate_other_apps', { text: '2 bugs need your decision in Shop.' })]
    expect(menuNeeds(list({ items: [RED], elsewhere }), SET_UP).map((n) => n.id)).toEqual(['ci_red'])
    const openStep = { id: 'sdk_installed', label: 'Install the SDK in your app', description: '', complete: false, required: true, cta_to: '/onboarding', cta_label: 'Install' } as SetupStep
    const setup = { ...SET_UP, openStep, openStepAt: { at: 3, of: 4 } }
    const menu = menuNeeds(list({ items: [RED], setup }), setup)
    expect(menu.map((n) => n.id)).toEqual(['setup_step', 'ci_red'])
    expect(menu[0]!.words.replaceAll('\u00a0', ' ')).toBe('Add the report button (3 of 4)') // the box itself writes "First: "
  })

  it('counts an open setup step by its place, not by how many are done', () => {
    const step = (id: string, complete: boolean, required = true) => ({ id, label: id, description: '', complete, required, cta_to: '/onboarding', cta_label: '' })
    const lead = (done: boolean[], sdkFree = false) => {
      const steps = ['project_created', 'api_key_generated', 'sdk_installed', 'first_report_received'].map((id, i) => step(id, done[i]!))
      const activeProject = { steps: [step('github_connected', false, false), ...steps], report_count: 1 }
      return setupLead({ data: {}, error: null, activeProject, selectors: { done: false, required_complete: done.filter(Boolean).length, required_total: 4 }, isStepIncomplete: () => false } as never, { canEdit: true, sdkFree })
    }
    expect(lead([false, false, false, false])).toMatchObject({ openStep: { id: 'project_created' }, openStepAt: { at: 1, of: 4 } })
    // A test report from the console ticks step 4 before the button is in the app.
    expect(lead([true, true, false, true])).toMatchObject({ openStep: { id: 'sdk_installed' }, openStepAt: { at: 3, of: 4 } })
    expect(lead([true, true, false, false], true)).toMatchObject({ openStep: null, openStepAt: null })
  })
})

describe('"nothing" is only said when every read answered', () => {
  it('nothing waits', () => {
    expect(list()).toMatchObject({ settled: true, nothingWaits: true, partial: [] })
  })

  it.each<[string, Partial<HomeListInput> & { partial?: string[] }, string]>([
    ['the security read failed', { security: { data: null, failed: true } }, 'security'],
    ['the count of live fixes failed', { held: { kind: 'failed' } }, 'holds'],
    ['Home could not read a part', { partial: ['pipeline'] }, 'pipeline'],
  ])('%s', (_, over, part) => {
    const l = list(over)
    expect(l.nothingWaits).toBe(false)
    expect(l.partial).toEqual([part])
  })

  it('a read still out is neither nothing nor a failure', () => {
    for (const over of [{ security: { data: null, failed: false } }, { held: { kind: 'pending' } }, { home: { data: null, failed: false } }] as Array<Partial<HomeListInput>>) {
      expect(list(over)).toMatchObject({ settled: false, nothingWaits: false })
    }
  })
})
