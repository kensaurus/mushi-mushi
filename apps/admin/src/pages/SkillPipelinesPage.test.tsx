/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/pages/SkillPipelinesPage.test.tsx
 * PURPOSE: /skills console QA QA 22 — the catalog search box lost focus on
 *          every keystroke because a skeleton (loading) or an empty state
 *          (no match) replaced the whole tab, input included. The same input
 *          element must stay mounted and focused through both, and stay
 *          editable after a no-match query. Also QA 245: `?tab=foo` renders
 *          the catalog instead of crashing. The Sources form keeps a visible
 *          GitHub repository label (with an owner/repo hint) and a Branch
 *          label after the placeholders are covered. Also: with an app
 *          already selected, Catalog and Sources do not paint the empty
 *          stats placeholder as "pick a project" or "add kensaurus/skills",
 *          and Pipeline Runs does not flash its empty state while a fetch
 *          is still in flight.
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type PageDataState = { data: unknown; loading: boolean; error: string | null; isValidating: boolean }

const SKILLS = [
  { id: '1', slug: 'audit-ux', category: 'audit', title: 'Audit UX', description: 'd', chain_slugs: [], updated_at: '' },
]

const state = vi.hoisted(() => ({
  catalog: (_path: string): PageDataState => ({ data: null, loading: true, error: null, isValidating: true }),
  other: (_path: string): PageDataState => ({ data: null, loading: false, error: null, isValidating: false }),
}))

vi.mock('../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: null })) }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    const base = { reload: vi.fn(), lastFetchedAt: null }
    if (!path) return { ...base, data: null, loading: false, error: null, isValidating: false }
    if (path.startsWith('/v1/admin/skills?')) return { ...base, ...state.catalog(path) }
    return { ...base, ...state.other(path) }
  },
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../components/skills/SkillsRunningNow', () => ({ SkillsRunningNow: () => createElement('div', { 'data-testid': 'skills-running-now' }) }))
vi.mock('../lib/realtime', () => ({ useRealtime: () => undefined }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => undefined }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ strip }: { strip?: ReactNode }) => strip ?? null }))
import { SkillPipelinesPage, skillsTabSearch } from './SkillPipelinesPage'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  state.other = () => ({ data: null, loading: false, error: null, isValidating: false })
  vi.useFakeTimers()
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

function render(url = '/skills?tab=catalog') {
  act(() => {
    root.render(
      createElement(MemoryRouter, { initialEntries: [url] }, createElement(SkillPipelinesPage)),
    )
  })
}

function searchBox(): HTMLInputElement | null {
  return host.querySelector('input[aria-label="Search skills"]')
}

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('SkillPipelinesPage catalog search (QA 22)', () => {
  it('keeps the same focused input while a search loads and when nothing matches', () => {
    state.catalog = (path) =>
      path.includes('q=')
        ? { data: null, loading: true, error: null, isValidating: true }
        : { data: { data: SKILLS, grouped: { audit: SKILLS }, total: 1 }, loading: false, error: null, isValidating: false }
    render()
    const input = searchBox()
    expect(input).not.toBeNull()
    input!.focus()

    type(input!, 'a')
    expect(searchBox()).toBe(input)
    type(input!, 'au')
    act(() => vi.advanceTimersByTime(400))
    // The debounced query is now loading: the skeleton sits under the box.
    expect(searchBox()).toBe(input)
    expect(document.activeElement).toBe(input)

    // The query matched nothing: the box is still there and editable.
    state.catalog = () => ({ data: { data: [], grouped: {}, total: 0 }, loading: false, error: null, isValidating: false })
    type(input!, 'zzz')
    act(() => vi.advanceTimersByTime(400))
    expect(host.textContent).toContain('No skills match')
    expect(searchBox()).toBe(input)
    expect(document.activeElement).toBe(input)
    expect(input!.value).toBe('zzz')
  })
})

describe('SkillPipelinesPage catalog layout', () => {
  const workflows = Array.from({ length: 8 }, (_, i) => ({
    id: `w${i}`,
    slug: `workflow-${i}`,
    category: 'workflow',
    title: i === 0 ? 'workflow-0' : `Workflow ${i}`,
    description: 'd',
    chain_slugs: [],
    updated_at: '',
  }))
  const audits = [{ id: 'a1', slug: 'audit-ux', category: 'audit', title: 'Audit UX', description: 'd', chain_slugs: [], updated_at: '' }]
  const all = [...workflows, ...audits]

  function buttonByText(text: string): HTMLButtonElement | undefined {
    return [...host.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(text))
  }

  beforeEach(() => {
    state.catalog = () => ({
      data: { data: all, grouped: { workflow: workflows, audit: audits }, total: all.length },
      loading: false,
      error: null,
      isValidating: false,
    })
  })

  it('opens Workflows with 6 cards, keeps other categories closed, and expands on Show all', () => {
    render()
    expect(host.textContent).toContain('Workflow 5')
    expect(host.textContent).not.toContain('Workflow 6')
    expect(host.textContent).not.toContain('Audit UX')
    act(() => buttonByText('Show all 8')!.click())
    expect(host.textContent).toContain('Workflow 7')
  })

  // Fresh-eyes 2026-11-18: 18 framed category cards, each holding framed skill cards.
  it('lists categories as rows of one card, with skills as rows inside', () => {
    render()
    const list = host.querySelector('[data-testid="skill-categories"]')!
    const rows = list.querySelectorAll('[data-testid="skill-category"]')
    expect(rows.length).toBeGreaterThan(1)
    for (const row of Array.from(rows)) expect(row.className).not.toMatch(/shadow-card|rounded-lg/)
    const skill = Array.from(list.querySelectorAll('button')).find((b) => b.textContent?.includes('Workflow 1'))!
    expect(skill.className).toContain('!border-transparent')
  })

  it('filters to one category from its chip', () => {
    render()
    act(() => buttonByText('Audit')!.click())
    expect(host.textContent).toContain('Audit UX')
    expect(host.textContent).not.toContain('Workflow 1')
  })

  // Design review of #1362: the name in words, without the hyphenated id repeated under it on
  // every card. The id stays in the skill's detail panel, where a person copies it.
  it('names each skill in words and does not repeat its id on the card', () => {
    render()
    // The id would show in the code face (a <code>, or a mono line before 2026-12-18).
    const monoTexts = [...host.querySelectorAll('p.font-mono, code')].map((p) => p.textContent)
    const names = [...host.querySelectorAll('p.font-semibold')].map((p) => p.textContent)
    expect(names).toContain('Workflow 1')
    expect(names).toContain('Workflow 0')
    expect(names).not.toContain('workflow-0')
    expect(monoTexts).not.toContain('workflow-1')
    expect(monoTexts).not.toContain('workflow-0')
  })

  it('reads a hyphenated skill id as words on its card', () => {
    render()
    const card = [...host.querySelectorAll('button')].find((b) => b.querySelector('p.font-semibold')?.textContent === 'Workflow 0')
    expect(card).toBeTruthy()
    expect(card!.querySelector('p.font-mono, code')).toBeNull()
  })
})

describe('SkillPipelinesPage tab guard (QA 245)', () => {
  it('renders the catalog for an unknown ?tab instead of crashing', () => {
    state.catalog = () => ({ data: { data: SKILLS, grouped: { audit: SKILLS }, total: 1 }, loading: false, error: null, isValidating: false })
    render('/skills?tab=foo')
    expect(searchBox()).not.toBeNull()
    expect(host.textContent).toContain('Audit UX')
  })
})

/** True when `el` or an ancestor up to the test host is not shown on screen. */
function isVisuallyHidden(el: HTMLElement): boolean {
  let node: HTMLElement | null = el
  while (node && node !== host) {
    if (node.hidden || node.getAttribute('aria-hidden') === 'true') return true
    if (/(?:^|\s)sr-only(?:\s|$)/.test(node.className)) return true
    if (node.style.display === 'none' || node.style.visibility === 'hidden') return true
    node = node.parentElement
  }
  return false
}

/**
 * The label from `input.labels` (a `for` label or a wrapping label) must show
 * `expected` and stay on screen. An empty lookup must fail, including when the
 * label is a separate screen-reader-only `label[for]`.
 */
function expectVisibleFieldLabel(input: HTMLInputElement, expected: string) {
  const label = input.labels?.[0] ?? null
  expect(label).not.toBeNull()
  const caption =
    [...label!.querySelectorAll('span')].find((span) => !span.querySelector('input, textarea, select')) ?? label!
  expect(isVisuallyHidden(label!)).toBe(false)
  expect(isVisuallyHidden(caption)).toBe(false)
  const text = (caption.textContent ?? '').replace(/\s+/g, ' ').trim()
  const value = input.value.trim()
  const name = value && text.endsWith(value) ? text.slice(0, -value.length).replace(/\s+$/, '') : text
  expect(name).toBe(expected)
}

/** A format hint associated with the input, still present after the placeholder is gone. */
function expectAssociatedHint(input: HTMLInputElement, format: RegExp) {
  const ids = (input.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean)
  const hint = ids
    .map((id) => host.querySelector<HTMLElement>(`#${CSS.escape(id)}`))
    .find((el) => format.test(el?.textContent ?? ''))
  expect(hint).toBeTruthy()
  expect(isVisuallyHidden(hint!)).toBe(false)
}

describe('SkillPipelinesPage sources form', () => {
  it('keeps a visible GitHub repository label, format hint, and Branch label after the fields have values', () => {
    render('/skills?tab=sources')
    const repo = host.querySelector<HTMLInputElement>('input[placeholder="owner/repo"]')
    const branch = host.querySelector<HTMLInputElement>('input[placeholder="main"]')
    expect(repo).not.toBeNull()
    expect(branch).not.toBeNull()
    expectVisibleFieldLabel(repo!, 'GitHub repository')
    expectVisibleFieldLabel(branch!, 'Branch')
    expectAssociatedHint(repo!, /owner\/repo/)

    type(repo!, 'kensaurus/skills')
    type(branch!, 'develop')
    expect(repo!.value).toBe('kensaurus/skills')
    expect(branch!.value).toBe('develop')
    expectVisibleFieldLabel(repo!, 'GitHub repository')
    expectVisibleFieldLabel(branch!, 'Branch')
    expectAssociatedHint(repo!, /owner\/repo/)
  })
})

describe('SkillPipelinesPage sources picture', () => {
  it('reads the skills again when a sync ended or a repo left, and not on every look', () => {
    const reload = vi.fn()
    const source = (at: string) => ({ id: 's', repo_slug: 'acme/skills', ref: 'main', enabled: true, last_synced_at: at, last_synced_count: 1, last_sync_error: null, last_sync_stats: { synced: 1, unchanged: 0 } })
    const show = (sources: unknown[]) => {
      state.catalog = () => ({ data: { data: SKILLS, total: 1 }, loading: false, error: null, isValidating: false, reload }) as PageDataState
      state.other = (path) => ({ data: path.includes('/sources') ? sources : null, loading: false, error: null, isValidating: false })
      render('/skills?tab=sources')
    }
    show([source('2026-12-29T01:00:00Z')])
    show([source('2026-12-29T01:00:00Z')])
    expect(reload).not.toHaveBeenCalled()
    show([source('2026-12-29T02:00:00Z')])
    expect(reload).toHaveBeenCalledTimes(1)
    show([])
    expect(reload).toHaveBeenCalledTimes(2)
  })
})

describe('SkillPipelinesPage while an app is already selected', () => {
  const projectPrompt = /No project selected|Pick a project first|Go to Setup|Open setup cockpit|No apps yet|Choose an app|Add your first app/

  it('catalog does not ask to pick a project or open setup while stats are still out', () => {
    state.catalog = () => ({
      data: { data: SKILLS, grouped: { audit: SKILLS }, total: 1 },
      loading: false,
      error: null,
      isValidating: false,
    })
    state.other = () => ({ data: null, loading: true, error: null, isValidating: true })
    render('/skills?tab=catalog')
    expect(host.textContent).toContain('Audit UX')
    expect(host.textContent).not.toMatch(projectPrompt)
  })

  it('sources does not ask to add the starter repo while stats are still out', () => {
    state.other = (path) =>
      path.includes('/sources')
        ? { data: [], loading: false, error: null, isValidating: false }
        : { data: null, loading: true, error: null, isValidating: true }
    render('/skills?tab=sources')
    expect(host.querySelector('input[placeholder="owner/repo"]')).not.toBeNull()
    expect(host.textContent).not.toMatch(projectPrompt)
    expect(host.textContent).not.toMatch(/No skill sources yet|kensaurus\/skills/)
  })

  it('does not show the empty runs state while a cached empty list is still refreshing', () => {
    state.other = (path) =>
      path.includes('/pipelines')
        ? { data: { data: [], total: 0 }, loading: false, error: null, isValidating: true }
        : { data: null, loading: true, error: null, isValidating: true }
    render('/skills?tab=pipelines')
    expect(host.querySelector('[data-testid="pipeline-runs-empty"]')).toBeNull()
    expect(host.textContent).not.toContain('No pipeline runs')
  })

  it('draws every run with its steps and its state, and opens on one with its answers first', () => {
    const run = { id: 'run-1', report_id: 'r1', report_title: 'Pay does nothing', root_skill_slug: 'fix-and-ship', chain_slugs: ['test-unit'], mode: 'handoff', status: 'running', context_packet: null, created_at: '2026-12-20T09:00:00Z', finished_at: null, skill_pipeline_step_runs: [{ step_index: 0, skill_slug: 'debug-error', status: 'passed' }, { step_index: 1, skill_slug: 'test-unit', status: 'running' }] }
    state.other = (path) =>
      path.includes('/pipelines')
        ? { data: { data: [run], total: 1 }, loading: false, error: null, isValidating: false }
        : { data: null, loading: false, error: null, isValidating: false }
    render('/skills?tab=pipelines')
    expect(host.textContent).toContain('1 run')
    expect(host.textContent).toContain('Waits for you')
    expect(host.querySelector('[data-testid="step-line"]')?.getAttribute('aria-label')).toBe('Fix and ship: step 2 of 2, Test unit: Waits for you')
    expect(host.textContent).not.toContain('Updated')
  })

  it('shows the empty runs state once the list has loaded empty', () => {
    state.other = (path) =>
      path.includes('/pipelines')
        ? { data: { data: [], total: 0 }, loading: false, error: null, isValidating: false }
        : { data: null, loading: false, error: null, isValidating: false }
    render('/skills?tab=pipelines')
    expect(host.querySelector('[data-testid="pipeline-runs-empty"]')).not.toBeNull()
  })
})

describe('SkillPipelinesPage bug picker (console journeys 2026-10-27)', () => {
  it('picks the bug by title, never a pasted id, and takes ?report= from a report page', () => {
    state.catalog = () => ({ data: { data: SKILLS, grouped: { audit: SKILLS }, total: 1 }, loading: false, error: null, isValidating: false })
    render('/skills?tab=catalog&skill=audit-ux&report=https://kensaur.us/mushi-mushi/admin/reports/0f7f2b1a-1111-4222-8333-444455556666')
    // The detail opens in a drawer below lg; it renders into document.body.
    expect(document.body.querySelector('[data-testid="report-picker-selected"]')?.textContent).toContain('0f7f2b1a')
    expect(document.body.textContent).not.toMatch(/Paste the report link|copy its ID from the URL/)
  })
})

// Owner 2026-12-06 (/skills?tab=sources): "Last skill run" and "Run a skill on a bug" sat above every
// tab, and the tabs were a bordered box. The running block shows on Catalog and Runs only, under
// plain underline tabs (the console's TabbedSubNav).
describe('SkillPipelinesPage tabs and running block', () => {
  it('shows what is running on Catalog and Runs, not on Sources', () => {
    render('/skills?tab=sources')
    expect(host.querySelector('[data-testid="skills-running-now"]')).toBeNull()
    act(() => root.unmount())
    root = createRoot(host)
    render('/skills?tab=catalog')
    expect(host.querySelector('[data-testid="skills-running-now"]')).not.toBeNull()
  })

  it('the tabs are underline link tabs, the open one selected, no segmented box', () => {
    render('/skills?tab=sources')
    const tabs = [...host.querySelectorAll('[role="tablist"] [role="tab"]')]
    expect(tabs.map((t) => t.textContent)).toHaveLength(3)
    expect(tabs.find((t) => t.getAttribute('aria-selected') === 'true')?.getAttribute('href')).toContain('tab=sources')
    expect(host.querySelector('[role="radiogroup"][aria-label="Skill pipelines sections"]')).toBeNull()
  })

  // Lead 2026-12-06: a ~70 px band sat between the tabs and the Sources content. In the page's stack
  // the tab bar takes no margin of its own, and nothing empty stands between it and the content.
  it('no empty band under the tabs on Sources', () => {
    render('/skills?tab=sources')
    const nav = host.querySelector('nav[aria-label="Skill pipelines sections"]')!
    expect(nav.className.split(/\s+/)).not.toContain('mb-5')
    // The tabs sit in the page's top line; what follows is the element after that line.
    const next = nav.parentElement!.nextElementSibling
    expect(next, 'something follows the tabs').not.toBeNull()
    expect((next!.textContent ?? '').trim().length, 'the element after the tabs is not an empty spacer').toBeGreaterThan(0)
  })

  it('a tab link keeps a skill only on Catalog and a run only on Runs', () => {
    const prev = new URLSearchParams('tab=catalog&skill=x&run=r&project=p')
    expect(skillsTabSearch(prev, 'sources')).toBe('tab=sources&project=p')
    expect(skillsTabSearch(prev, 'catalog')).toBe('tab=catalog&skill=x&project=p')
    expect(skillsTabSearch(prev, 'pipelines')).toBe('tab=pipelines&run=r&project=p')
  })
})
