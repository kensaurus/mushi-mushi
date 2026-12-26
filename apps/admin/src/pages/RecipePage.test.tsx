/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/pages/RecipePage.test.tsx
 * PURPOSE: The App blueprint: risk checks that are not met first, then the parts of the app, worst first,
 *          beside the one in hand (?item=). Checks that never ran and passing ones are folded, and a link
 *          to one opens its group. One lead button; none when the pane already shows the same.
 *          Run checks is followed until the result changes; Refresh says why it failed.
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  answers: new Map<string, unknown>(),
  wide: true as boolean | null,
  canEdit: true,
  project: 'p1' as string | null,
  reload: vi.fn(),
  mutate: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  following: false as boolean | undefined,
}))

vi.mock('../lib/supabase', () => ({ apiFetchMutate: mocks.mutate, apiFetch: vi.fn() }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string) => {
    const found = mocks.answers.get(path)
    const base = { reload: mocks.reload, lastFetchedAt: null, isValidating: false, loading: false, error: null as string | null, data: null as unknown }
    return found instanceof Error ? { ...base, error: found.message } : { ...base, data: found ?? null }
  },
}))
vi.mock('../lib/useWideBody', () => ({ useWideBody: () => [{ current: null }, mocks.wide] }))
vi.mock('../lib/useFocusRefresh', async (original) => ({ ...(await original<object>()), useFocusRefresh: (_: unknown, o: { enabled?: boolean }) => { mocks.following = o.enabled } }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: mocks.success, error: mocks.error }) }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => mocks.project }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ canEditProject: mocks.canEdit }) }))
vi.mock('../components/NoAppState', () => ({ NoAppState: ({ purpose }: { purpose: string }) => createElement('p', null, `Pick an app to ${purpose}`) }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ strip, children }: { strip?: ReactNode; children?: ReactNode }) => createElement('header', null, strip, children) }))
vi.mock('../components/recipe/RecipeFlow', () => ({ RecipeFlow: ({ onSelect }: { onSelect: (key: string) => void }) => createElement('button', { onClick: () => onSelect('env') }, 'Card') }))

import { RecipePage } from './RecipePage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const API = '/v1/admin/projects/p1'
const AT = '2026-12-20T09:00:00Z'
const KEYS = ['schema', 'design', 'routes', 'gates', 'ci', 'deploy', 'env', 'integrations']
const part = (key: string, o: Record<string, unknown> = {}) => ({ key, label: `Part ${key}`, lane: 'build', state: 'ok', reason: `${key} reason`, lastCheckedAt: AT, facts: {}, findingsCount: 0, links: [], ...o })
const LANES: Record<string, string> = { schema: 'sources', design: 'sources', routes: 'sources', deploy: 'deploy', env: 'runtime', integrations: 'runtime' }
const recipe = (over: Record<string, Record<string, unknown>> = {}, manifest: Record<string, unknown> = {}) => ({
  projectId: 'p1', organizationId: null, generatedAt: AT, worst: 'ok', snapshotHash: null,
  elements: Object.fromEntries(KEYS.map((k) => [k, part(k, { lane: LANES[k] ?? 'build', ...over[k] })])),
  manifest: { present: true, path: 'mushi.recipe.json', commitSha: null, capturedAt: AT, validationErrors: [], ...manifest },
})
const check = (ruleId: string, state: string, findings: Array<Record<string, unknown>> = [], o: Record<string, unknown> = {}) => ({
  ruleId, title: `Check ${ruleId}`, prevents: 'A surprise', source: 'public_probe', state, reason: `${ruleId} reason`, checkedAt: AT, from: null,
  findings: findings.map((f, i) => ({ id: `${ruleId}${i}`, severity: 'warn', message: 'Something is off', filePath: null, line: null, fix: 'Repair it.', target: null, ...f })), ...o,
})
const radar = (detectors: unknown[], checkedAt = AT) => ({ projectId: 'p1', checkedAt, ciCheckedAt: null, vulnsCheckedAt: null, status: 'fail', detectors })
const hole = (name: string, dev = false) => ({ groupKey: name, kind: 'package', package: name, installed: ['1.0.0'], target: '1.1.0', direct: true, dev, severity: 'high', kev: false, status: 'open', reportId: null, sources: [], advisories: [{}] })
const DEP = 'known_vulnerable_dependency'

let host: HTMLDivElement
let root: Root
let where = ''
function Where() {
  const at = useLocation()
  where = at.pathname + at.search
  return null
}
const answer = (path: string, value: unknown) => mocks.answers.set(`${API}/${path}`, value)

beforeEach(() => {
  Object.assign(mocks, { wide: true, canEdit: true, project: 'p1', following: false })
  mocks.answers = new Map()
  answer('recipe', recipe({ design: { state: 'drift', findingsCount: 41 }, ci: { state: 'error', findingsCount: 3 }, deploy: { state: 'not_connected' } }))
  answer('radar', radar([check('privacy', 'finding'), check('stuck', 'error'), check(DEP, 'finding', [{ severity: 'error' }]), check('later', 'unknown'), check('good', 'ok')]))
  answer('vulnerabilities', { available: true, groups: [hole('next'), hole('esbuild', true)] })
  for (const f of [mocks.reload, mocks.mutate, mocks.success, mocks.error]) f.mockReset()
  mocks.mutate.mockResolvedValue({ ok: true, data: { started: true } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function render(url = '/recipe') {
  await act(async () => {
    root.render(createElement(MemoryRouter, { key: url, initialEntries: [url] }, createElement(RecipePage), createElement(Where)))
  })
}
const button = (text: string, within: ParentNode = document) => [...within.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(text))
const press = (el: HTMLElement | undefined) => act(async () => el!.click())
const names = () => [...host.querySelectorAll('[data-testid="recipe-row"]')].map((r) => r.getAttribute('data-pane-row'))
const head = () => host.querySelector('[data-testid="recipe-status"]')!
const text = () => host.textContent ?? ''

describe('the list', () => {
  // 2026-12-25: a part that is OK is folded, the plan above the list shows it.
  it('puts risk checks not met first, then the parts to look at, each worst first, and folds the rest', async () => {
    await render()
    expect(names()).toEqual([DEP, 'privacy', 'stuck', 'ci', 'design', 'deploy'])
    expect(button('Parts that are OK')!.getAttribute('aria-expanded')).toBe('false')
    await press(button('Parts that are OK'))
    expect(names().slice(6)).toEqual(['schema', 'routes', 'gates', 'env', 'integrations', 'file'])
    expect(button('Risk checks not checked yet')!.getAttribute('aria-expanded')).toBe('false')
    expect(button('Risk checks passing')!.getAttribute('aria-expanded')).toBe('false')
    // The number Checks shows for this page, and the split Health shows.
    expect(host.querySelector('[data-testid="recipe-parts"] h3')!.textContent).toContain('44 findings in all')
    expect(host.querySelector(`[data-pane-row="${DEP}"]`)!.textContent).toContain('1 ships to your users, 1 is development-only.')
    expect(host.querySelector('a[href="/fullstack-audit"]')).not.toBeNull()
  })

  it('draws all eight parts in the order they feed each other, and a press opens one', async () => {
    await render()
    const plan = host.querySelector('[data-testid="recipe-plan"]')!
    expect([...plan.querySelectorAll('[data-plan-part]')].map((b) => b.getAttribute('aria-label'))).toHaveLength(8)
    expect(plan.querySelector('[data-plan-part="ci"]')!.getAttribute('aria-label')).toBe('Part ci: Not checked')
    expect(plan.querySelector('[data-plan-part="deploy"]')!.getAttribute('data-state')).toBe('not_connected')
    await press(plan.querySelector<HTMLElement>('[data-plan-part="gates"]')!)
    expect(where).toBe('/recipe?item=gates')
    // Its folded group opens, so the list shows the row that is in hand.
    expect(names()).toContain('gates')
    expect(plan.querySelector('[aria-current]')!.getAttribute('data-plan-part')).toBe('gates')
  })

  it('shows the worst one in the pane, and the lead has no second button for it', async () => {
    await render()
    expect(head().textContent).toContain('3 risk checks need you. Start here: 1 dependency has known security holes')
    expect(host.querySelector('[data-testid="risk-check"]')!.getAttribute('data-rule')).toBe(DEP)
    expect(head().querySelector('button')).toBeNull()
    await press(host.querySelector<HTMLElement>('[data-plan-part="env"]')!)
    expect(where).toBe('/recipe?item=env')
    expect(host.querySelector('[data-testid="recipe-part"]')!.getAttribute('data-element')).toBe('env')
    expect(button('Fix all holes: copy prompt', head())).toBeDefined()
  })

  it('opens a folded group for the row a link names', async () => {
    await render('/recipe?item=good')
    expect(names()).toContain('good')
    expect(names()).not.toContain('later')
    expect(host.querySelector('[data-testid="risk-check"]')!.textContent).toContain('OK')
    await press(button('Risk checks not checked yet'))
    expect(names()).toContain('later')
  })

  it('says so when the row in the link is not here', async () => {
    await render('/recipe?item=nope')
    expect(host.querySelector('[data-testid="recipe-item-missing"]')).not.toBeNull()
  })

  it('a broken recipe file stands with the parts that need the person', async () => {
    answer('recipe', recipe({ design: { state: 'drift' } }, { validationErrors: [{ severity: 'error', code: 'x', message: 'Wrong.' }] }))
    await render('/recipe?item=file')
    expect(names().slice(3)).toEqual(['design', 'file'])
    expect(host.querySelector('[data-testid="recipe-file"]')!.textContent).toContain('Wrong.')
  })

  it('on a phone is the list alone, and a row takes its place', async () => {
    mocks.wide = false
    await render()
    expect(host.querySelector('[data-testid="risk-check"]')).toBeNull()
    expect(button('Fix all holes: copy prompt', head())).toBeDefined()
    await render('/recipe?item=privacy')
    expect(host.querySelector('[data-testid="risk-check"]')!.getAttribute('data-rule')).toBe('privacy')
    await press(button('Back to the list'))
    expect(where).toBe('/recipe')
  })
})

describe('the lead', () => {
  it('opens the part that needs a look when no check found anything', async () => {
    answer('radar', radar([check('good', 'ok')]))
    await render('/recipe?item=env')
    await press(button('Show how to fix Part ci', head()))
    expect(where).toBe('/recipe?item=ci')
    expect(button('Show how to fix', head())).toBeUndefined()
  })

  it('is never green without a result, and runs the checks', async () => {
    answer('recipe', recipe())
    answer('radar', radar([check('later', 'unknown')]))
    answer('vulnerabilities', { available: false, groups: [] })
    await render()
    expect(head().getAttribute('data-tone')).toBe('neutral')
    // One Run checks: the lead has it, so the header does not.
    expect([...host.querySelectorAll('button')].filter((b) => b.textContent === 'Run checks')).toHaveLength(1)
    await press(button('Run checks'))
    expect(mocks.mutate).toHaveBeenCalledWith(`${API}/radar/run`, { method: 'POST', body: '{}' })
  })
})

describe('Run checks and Refresh', () => {
  it('follows the run until the result changes', async () => {
    await render()
    expect(mocks.following).toBe(false)
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
    try {
      await press(button('Run checks', host.querySelector('header')!))
      expect(host.querySelector('[data-testid="recipe-running"]')!.textContent).toContain('The checks are running')
      expect(mocks.following).toBe(true)
      answer('radar', radar([check('good', 'ok')], '2026-12-20T10:00:00Z'))
      await press(button('Risk checks passing'))
      expect(host.querySelector('[data-testid="recipe-running"]')!.textContent).toContain('The checks have ended.')
      expect(mocks.following).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('says so when no new result came', async () => {
    vi.useFakeTimers()
    try {
      await render()
      await press(button('Run checks', host.querySelector('header')!))
      await act(async () => void vi.advanceTimersByTime(5 * 60_000))
      expect(host.querySelector('[data-testid="recipe-running"]')!.textContent).toContain('No new results after 5 minutes.')
    } finally {
      vi.useRealTimers()
    }
  })

  it('says why a run could not start', async () => {
    mocks.mutate.mockResolvedValue({ ok: false, error: { code: 'RATE_LIMITED', message: 'Once every 10 minutes.' } })
    await render()
    await press(button('Run checks', host.querySelector('header')!))
    expect(mocks.error.mock.calls[0]![0]).toBe('The checks could not start')
    expect(host.querySelector('[data-testid="recipe-running"]')!.textContent).toBe('')
  })

  it('says why a refresh failed, also when the answer itself was fine', async () => {
    mocks.mutate.mockResolvedValue({ ok: true, data: { ok: false, reason: 'No repo is connected.' } })
    await render()
    await press(button('Refresh'))
    expect(mocks.error).toHaveBeenCalledWith('Not refreshed', 'No repo is connected.')
    mocks.mutate.mockResolvedValue({ ok: true, data: { ok: true, reason: 'Read at abc1234.' } })
    await press(button('Refresh'))
    expect(mocks.success).toHaveBeenCalledWith('Refreshed', 'Read at abc1234.')
    expect(mocks.reload).toHaveBeenCalled()
  })

  it('a viewer reads everything and starts nothing', async () => {
    mocks.canEdit = false
    await render('/recipe?item=stuck')
    for (const name of ['Run checks', 'Refresh', 'Run again']) expect(button(name), name).toBeUndefined()
    expect(text()).toContain('You can look at this app, not change it.')
  })
})

describe('what could not be read', () => {
  it('the parts still stand when the risk checks fail, and the other way round', async () => {
    answer('radar', new Error('Radar is down'))
    await render()
    expect(text()).toContain('The risk checks could not be read')
    expect(names()).toContain('ci')
    answer('radar', radar([check('privacy', 'finding')]))
    answer('recipe', new Error('Recipe is down'))
    await render('/recipe?item=privacy')
    expect(text()).toContain('The parts of your app could not be read')
    expect(names()).toEqual(['privacy'])
  })

  it('says it once when nothing could be read', async () => {
    answer('radar', new Error('Down'))
    answer('recipe', new Error('Down'))
    await render()
    expect(text()).toContain('Your app’s parts and risk checks could not be read')
    expect(host.querySelector('[data-testid="recipe-list"]')).toBeNull()
  })

  it('without an app asks for one', async () => {
    mocks.project = null
    await render()
    expect(text()).toContain('Pick an app to see what it is built from')
  })
})

describe('the diagram', () => {
  it('has its own address, and a card opens its part in the list', async () => {
    await render()
    await press(host.querySelector<HTMLElement>('header [role="tab"]:nth-of-type(2), header [role="radio"]:nth-of-type(2)') ?? button('Diagram'))
    expect(where).toBe('/recipe?view=diagram')
    await act(async () => { await Promise.resolve() })
    await press(button('Card'))
    expect(where).toBe('/recipe?item=env')
    expect(host.querySelector('[data-testid="recipe-part"]')!.getAttribute('data-element')).toBe('env')
  })
})
