/**
 * @vitest-environment jsdom
 *
 * Agent skills opens on what is running on this app (console journeys
 * 2026-10-27): skill runs (ADR 0042) with their round and bug, pipelines
 * with their step, each drawn as marks on a line; with nothing going, the last run. The one action is
 * "Run a skill on a bug".
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SkillRun } from '../../lib/skillRuns'

const state = vi.hoisted(() => ({ runs: [] as unknown[], pipelines: [] as unknown[], skills: [] as unknown[] }))
vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: { runs: state.runs, skills: state.skills } })) }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: () => ({ data: { data: state.pipelines }, loading: false, error: null, reload: vi.fn(), isValidating: false, lastFetchedAt: null }),
}))

import { SkillsRunningNow, runningItems } from './SkillsRunningNow'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const run = (over: Partial<SkillRun>): SkillRun => ({
  id: 'r1',
  project_id: 'p1',
  skill_slug: 'audit-accessibility',
  scope: 'the booking flow',
  rounds_max: 3,
  round: 2,
  auto_merge: true,
  status: 'active',
  stop_reason: null,
  current_report_id: '11111111-2222-3333-4444-555555555555',
  report_title: null as string | null,
  history: [],
  created_at: '2026-10-26T00:00:00Z',
  updated_at: '2026-10-27T01:00:00Z',
  ...over,
})

const pipeline = (over: Record<string, unknown>) => ({
  id: 'pl1',
  report_id: '99999999-2222-3333-4444-555555555555',
  root_skill_slug: 'workflow-fix-and-ship',
  chain_slugs: ['debug-error'],
  mode: 'handoff' as const,
  status: 'running',
  created_at: '2026-10-27T00:00:00Z',
  steps: [
    { step_index: 0, status: 'passed' },
    { step_index: 1, status: 'running' },
  ],
  ...over,
})

describe('runningItems', () => {
  it("lists this app's running work, what waits for a person first, with the round or step", () => {
    const items = runningItems({ projectId: 'p1', skillRuns: [run({}), run({ id: 'other', project_id: 'p2' })], pipelines: [pipeline({})] })
    expect(items.map((i) => [i.kind, i.where])).toEqual([
      // What waits for a person stands first, although the skill run is newer.
      ['pipeline', 'Step 2 of 2, Step 2: waits for you'],
      ['skill_run', 'Round 2 of 3'],
    ])
  })

  it('names a pipeline in words and keeps the bug title', () => {
    const items = runningItems({
      projectId: 'p1',
      skillRuns: [],
      pipelines: [pipeline({ report_title: 'Saved search is empty' })],
    })
    expect(items[0]).toMatchObject({
      skill: 'Workflow fix and ship',
      slug: 'workflow-fix-and-ship',
      reportTitle: 'Saved search is empty',
    })
  })

  it('shows only the last run when nothing is running', () => {
    const items = runningItems({
      projectId: 'p1',
      skillRuns: [run({ status: 'done', stop_reason: 'Nothing left.', updated_at: '2026-10-20T00:00:00Z' })],
      pipelines: [pipeline({ status: 'completed' })],
    })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ kind: 'pipeline', state: 'over', where: 'Done, 2 steps' })
  })
})

describe('the order and the drawing of the runs', () => {
  const steps = (...st: string[]) => st.map((status, i) => ({ step_index: i, skill_slug: ['debug-error', 'test-unit', 'docs-writer'][i], status }))

  it('waiting, running, failed; a finished run only when there is nothing else', () => {
    const items = runningItems({
      projectId: 'p1', skillRuns: [],
      pipelines: [
        pipeline({ id: 'done', status: 'completed', created_at: '2026-10-27T09:00:00Z' }),
        pipeline({ id: 'failed', status: 'failed', created_at: '2026-10-27T08:00:00Z', steps: steps('passed', 'failed', 'pending') }),
        pipeline({ id: 'cloud', mode: 'cloud', created_at: '2026-10-27T07:00:00Z', steps: steps('running', 'pending', 'pending') }),
        pipeline({ id: 'editor', created_at: '2026-10-27T06:00:00Z', steps: steps('passed', 'pending', 'pending') }),
      ],
    })
    expect(items.map((i) => [i.id, i.where])).toEqual([
      ['editor', 'Step 2 of 3, Test unit: waits for you'],
      ['cloud', 'Step 1 of 3, Debug error: running'],
      ['failed', 'Step 2 of 3, Test unit: failed'],
    ])
    expect(items[0]!.steps.map((s) => s.status)).toEqual(['passed', 'waiting', 'idle'])
    expect(items[2]!.steps.map((s) => s.status)).toEqual(['passed', 'failed', 'idle'])
  })

  it('a skill run is drawn by its rounds; a round without a merge is not a tick', () => {
    const [item] = runningItems({
      projectId: 'p1', pipelines: [],
      skillRuns: [run({ round: 3, rounds_max: 4, history: [{ round: 1, reportId: 'a', outcome: 'merged' }, { round: 2, reportId: 'b', outcome: 'closed' }] })],
    })
    expect(item!.steps.map((s) => s.status)).toEqual(['passed', 'cancelled', 'running', 'idle'])
  })

  it('a stopped run draws no round as running', () => {
    const [item] = runningItems({ projectId: 'p1', pipelines: [], skillRuns: [run({ status: 'stopped', stop_reason: 'Stopped by you.', history: [{ round: 1, reportId: 'a', outcome: 'merged' }] })] })
    expect(item!.steps.map((s) => s.status)).toEqual(['passed', 'idle', 'idle'])
  })
})

describe('SkillsRunningNow', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    state.runs = []
    state.pipelines = []
    state.skills = []
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('links each run to its bug and offers one way to start more', async () => {
    state.runs = [run({})]
    state.pipelines = []
    const onRunOnBug = vi.fn()
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(SkillsRunningNow, { projectId: 'p1', onRunOnBug })))
    })
    expect(host.textContent).toContain('Running now')
    const bug = Array.from(host.querySelectorAll('a')).find((a) => a.textContent === 'Bug 11111111')!
    expect(bug.getAttribute('href')).toBe('/reports/11111111-2222-3333-4444-555555555555')
    const button = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Run a skill on a bug')!
    act(() => button.click())
    expect(onRunOnBug).toHaveBeenCalled()
  })

  it('says how many wait, run and failed, draws the steps, and cuts a long list with the way to the rest', async () => {
    state.pipelines = Array.from({ length: 8 }, (_, i) => pipeline({ id: `p${i}`, status: i === 7 ? 'failed' : 'running', mode: i === 0 ? 'handoff' : 'cloud' }))
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(SkillsRunningNow, { projectId: 'p1', onRunOnBug: () => {} })))
    })
    expect(host.textContent).toContain('1 waits for you, 6 running, 1 failed')
    expect(host.querySelectorAll('li')).toHaveLength(5)
    expect(host.querySelectorAll('li [data-testid="step-line"]')).toHaveLength(5)
    const all = Array.from(host.querySelectorAll('a')).find((a) => a.textContent === 'See all 8')!
    expect(all.getAttribute('href')).toBe('/skills?tab=pipelines')
  })

  it('the button is the filled one until something else is the first action', async () => {
    const button = () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Run a skill on a bug')!
    const show = (quiet: boolean) => act(async () => root.render(createElement(MemoryRouter, null, createElement(SkillsRunningNow, { projectId: 'p1', onRunOnBug: () => {}, quiet }))))
    await show(false)
    const filled = button().className
    await show(true)
    expect(button().className).not.toBe(filled)
  })

  it('says nothing has run yet on an app with no runs', async () => {
    state.runs = []
    state.pipelines = []
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(SkillsRunningNow, { projectId: 'p1', onRunOnBug: () => {} })))
    })
    expect(host.textContent).toContain('Nothing has run on this app yet.')
  })

  it('hides on the Pipeline Runs tab without a skill run: that tab lists the pipelines itself', async () => {
    state.runs = []
    state.pipelines = [pipeline({})]
    await act(async () => {
      root.render(
        createElement(MemoryRouter, null, createElement(SkillsRunningNow, { projectId: 'p1', onRunOnBug: () => {}, skillRunsOnly: true })),
      )
    })
    expect(host.querySelector('[data-testid="skills-running-now"]')).toBeNull()
  })

  it('still shows the skill runs on that tab when there are some', async () => {
    state.runs = [run({})]
    state.pipelines = []
    await act(async () => {
      root.render(
        createElement(MemoryRouter, null, createElement(SkillsRunningNow, { projectId: 'p1', onRunOnBug: () => {}, skillRunsOnly: true })),
      )
    })
    expect(host.textContent).toContain('Running now')
  })

  it('names the last run in words and shows the bug title, keeping the slug and short id', async () => {
    state.runs = [run({
      status: 'done',
      stop_reason: 'Finished.',
      report_title: 'Checkout button does nothing — the handler is missing',
    })]
    state.skills = [{ slug: 'audit-accessibility', label: 'Accessibility (WCAG 2.2 AA)', measure: 'axe violations', inCatalog: true }]
    state.pipelines = []
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(SkillsRunningNow, { projectId: 'p1', onRunOnBug: () => {} })))
    })
    expect(host.querySelector('[data-testid="skills-running-now"] h2')?.textContent).toBe('Last skill run')
    expect(host.textContent).toContain('Accessibility (WCAG 2.2 AA)')
    expect(host.textContent).toContain('audit-accessibility')
    expect(host.textContent).toContain('Checkout button does nothing')
    // The id is no use beside the bug's name (review 2026-12-23): it is in the hover text.
    expect(host.textContent).not.toContain('11111111')
    expect(host.querySelector('a[href^="/reports/"]')?.getAttribute('title')).toContain('11111111')
    expect(host.textContent).not.toContain('the handler is missing')
  })

  it('does not call a finished skill run the last pipeline run on the Pipeline Runs tab', async () => {
    state.runs = [run({ status: 'done', skill_slug: 'audit-ui-states', stop_reason: 'Finished.' })]
    state.pipelines = []
    await act(async () => {
      root.render(
        createElement(MemoryRouter, null, createElement(SkillsRunningNow, { projectId: 'p1', onRunOnBug: () => {}, skillRunsOnly: true })),
      )
    })
    const heading = host.querySelector('[data-testid="skills-running-now"] h2')
    expect(heading?.textContent).toBe('Last skill run')
    expect(host.textContent).toContain('Audit ui states')
    expect(host.textContent).toContain('not a pipeline run')
    expect(heading?.textContent).not.toBe('Last run')
  })
})
