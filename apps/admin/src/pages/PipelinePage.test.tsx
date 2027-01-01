/**
 * @vitest-environment jsdom
 *
 * /pipeline: the stages with counts, stuck counts and the oldest age; every
 * stuck group by default, one stage's groups after a click; a group opens to
 * its items with their evidence; a bulk action asks first, posts the PR ids,
 * shows each PR's result and reads again; Close needs a reason; train retry
 * shows why no train left; intake rejects read "not recorded yet"; All apps
 * drops the project id.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PipelineData } from '../lib/pipeline'
import { comprehensionProblems } from '../lib/comprehension'

const state = vi.hoisted(() => ({
  data: null as unknown,
  projectId: 'p1' as string | null,
  paths: [] as Array<{ path: string | null; scope?: string }>,
  posts: [] as Array<{ path: string; body: unknown }>,
  reloads: 0,
  loading: false,
  respond: (_path: string, _body: unknown): unknown => ({ ok: true, data: { results: [] } }),
}))

vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async (path: string, opts: { body?: string } = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null
    state.posts.push({ path, body })
    return state.respond(path, body)
  },
}))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null, opts: { scope?: string } = {}) => {
    state.paths.push({ path, scope: opts.scope })
    return {
      data: state.data,
      loading: state.loading,
      error: null,
      isValidating: false,
      reload: () => {
        state.reloads++
      },
      lastFetchedAt: null,
    }
  },
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => state.projectId }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../components/PageHeaderBar', async () => {
  const { createElement: h } = await import('react')
  return {
    PageHeaderBar: ({ title, description, children }: { title: string; description?: string; children?: unknown }) =>
      h('header', null, h('h1', null, title), h('p', null, description), children as never),
  }
})

import { PipelinePage } from './PipelinePage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const item = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  projectId: 'p1',
  reportId: `r-${id}`,
  title: `Report ${id}`,
  repo: 'kensaurus/glot.it',
  prNumber: Number(id.replace(/\D/g, '')) || 1,
  prUrl: `https://github.com/kensaurus/glot.it/pull/${id.replace(/\D/g, '') || 1}`,
  queueId: null,
  since: '2026-10-24T12:00:00Z',
  lastError: null,
  lastEventAt: null,
  lastEventLabel: null,
  failingChecks: [],
  review: null,
  queueDetail: null,
  ...over,
})

function fixture(): PipelineData {
  const stage = (id: string, label: string, groups: PipelineData['stages'][number]['groups']) => ({
    id: id as never,
    label,
    count: groups.reduce((n, g) => n + g.count, 0),
    stuck: groups.filter((g) => g.tone === 'stuck').reduce((n, g) => n + g.count, 0),
    oldestAt: groups[0]?.oldestAt ?? null,
    groups,
  })
  return {
    generatedAt: '2026-10-26T11:59:00Z',
    projects: [{ id: 'p1', name: 'glot.it', lastDeploy: null }],
    stages: [
      stage('reported', 'Reported', []),
      stage('triaged', 'Triaged', []),
      stage('pr', 'Fix PR', [
        {
          id: 'autofix_no_agent',
          stage: 'pr',
          tone: 'stuck',
          label: '1 app: auto-fix is on but has no Cursor key to start fixes; no fix started in the last 2 days',
          count: 1,
          oldestAt: '2026-10-24T01:00:00Z',
          actions: [],
          settings: { label: 'Cursor keys and spend-down', to: '/credits#cursor-fix-bugs' },
          items: [item('p1', { title: 'glot.it', reportId: null, prUrl: null, prNumber: null, lastError: 'Auto-fix is on but has no Cursor key to start fixes; no fix started in the last 2 days' })],
        },
        { id: 'draft_no_ci', stage: 'pr', tone: 'stuck', label: '1 draft: CI never ran', count: 1, oldestAt: '2026-10-25T12:00:00Z', actions: ['mark_ready', 'close'], settings: null, items: [item('f9')] },
      ]),
      stage('review', 'Reviewed', [
        {
          id: 'hold',
          stage: 'review',
          tone: 'stuck',
          label: '1 PR: the review says do not merge; you decide',
          count: 1,
          oldestAt: '2026-10-24T12:00:00Z',
          actions: ['re_review', 'close'],
          settings: null,
          items: [item('f5', { review: { verdict: 'hold', summary: 'Fixes one case of three.', findings: ['major: The Shop card is not fixed.'] } })],
        },
      ]),
      stage('ci', 'CI', [
        {
          id: 'ci_red_queued',
          stage: 'ci',
          tone: 'stuck',
          label: '2 PRs: their own CI is red, yet they wait for a release train',
          count: 2,
          oldestAt: '2026-10-23T12:00:00Z',
          actions: ['ci_repair', 'rerun_ci'],
          settings: {
            label: 'Review changes setting',
            to: '/settings?tab=byok#review-followups',
            hint: 'Cloud follow-up agents need a Cursor key on this team. Without one, your local mushi work --followups lanes take follow-ups and CI repairs.',
          },
          items: [item('f1', { failingChecks: ['Build & Test'], lastEventAt: '2026-10-26T09:00:00Z', lastEventLabel: 'CI finished: failed' }), item('f2')],
        },
      ]),
      stage('train', 'Release train', [
        { id: 'next_train', stage: 'train', tone: 'moving', label: '3 PRs: approved, waiting for the next release train', count: 3, oldestAt: '2026-10-26T06:00:00Z', actions: [], settings: null, items: [] },
      ]),
      stage('merged', 'Merged', []),
      stage('deployed', 'Deployed', []),
    ],
    dispatchers: [
      {
        projectId: 'p1',
        name: 'glot.it',
        autofixOn: true,
        opener: 'both',
        server: { agentKeys: 0, offKeys: 1, dispatches24h: 0, dispatches48h: 0, lastAt: '2026-10-24T01:00:00Z' },
        local: { runs24h: 6, running: 2, lastAt: '2026-10-26T11:00:00Z' },
        problem: 'Auto-fix is on but has no Cursor key to start fixes (1 Cursor key off or spend-down off); no fix started in the last 2 days',
      },
      {
        projectId: 'p2',
        name: 'quiet-app',
        autofixOn: false,
        opener: 'nobody',
        server: { agentKeys: 0, offKeys: 0, dispatches24h: 0, dispatches48h: 0, lastAt: null },
        local: { runs24h: 0, running: 0, lastAt: null },
        problem: null,
      },
    ],
    trains: [
      {
        repo: 'kensaurus/glot.it',
        projectId: 'p1',
        merged: 1,
        failed: 2,
        active: 0,
        topFailures: [{ check: 'Build & Test', count: 2 }],
        trains: [
          { id: 't2', state: 'failed', prNumber: 902, members: 3, attempt: 1, detail: 'CI failed: Build & Test.', createdAt: '2026-10-26T10:00:00Z' },
          { id: 't1', state: 'merged', prNumber: 901, members: 2, attempt: 1, detail: 'Merged 2 fixes.', createdAt: '2026-10-25T10:00:00Z' },
        ],
      },
    ],
    intake: null,
    ciReadable: true,
  }
}

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-26T12:00:00Z'))
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  state.data = fixture()
  state.projectId = 'p1'
  state.paths = []
  state.posts = []
  state.reloads = 0
  state.loading = false
  state.respond = () => ({ ok: true, data: { results: [] } })
  window.localStorage.clear()
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

async function render(url = '/pipeline') {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [url] }, createElement(PipelinePage)))
  })
}

const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
/** The status block's number for one label (PageStatus renders each as a dt/dd pair). */
const statusMetric = (label: string) => {
  const dt = Array.from(q('pipeline-status')?.querySelectorAll('dt') ?? []).find((d) => d.textContent?.startsWith(label))
  return dt?.parentElement?.querySelector('dd')?.textContent ?? null
}
async function click(el: Element | null) {
  if (!el) throw new Error('missing element')
  await act(async () => {
    ;(el as HTMLElement).click()
  })
}
/** Open one reason's row in What's stuck: its group sits inside it (ADR 0147: one list). */
const openReason = (id: string) => click(q(`whats-stuck-${id}`)!.querySelector('[data-testid="list-row-toggle"]'))
async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve()
  })
}

describe('PipelinePage', () => {
  it('reads this app and shows each stage with its count, stuck count and oldest age', async () => {
    await render()
    expect(state.paths[0]).toEqual({ path: '/v1/admin/pipeline?projectId=p1', scope: 'project' })
    expect(q('pipeline-stage-ci-count')!.textContent).toBe('2')
    expect(q('pipeline-stage-ci-stuck')!.textContent).toContain('2 stuck')
    expect(q('pipeline-stage-ci')!.textContent).toContain('oldest 3 days')
    // The line goes from the first stage to the last, empty ones too (ADR 0163).
    expect(q('pipeline-funnel')!.querySelectorAll('li').length).toBe(8)
    expect(q('pipeline-stage-train-stuck')).toBeNull()
    expect(q('pipeline-stage-train')!.textContent).not.toContain('flowing')
  })

  it('lists every stuck group by default, once, biggest first, and one stage after a click', async () => {
    await render()
    const ids = Array.from(document.querySelectorAll('[data-testid="whats-stuck-list"] [data-list-row]')).map((e) => e.getAttribute('data-testid'))
    expect(ids).toEqual(['whats-stuck-ci_red_queued', 'whats-stuck-autofix_no_agent', 'whats-stuck-draft_no_ci', 'whats-stuck-hold'])
    // One list: no second copy of the groups further down (ADR 0147).
    expect(q('pipeline-groups')).toBeNull()
    expect(q('pipeline-group-next_train')).toBeNull()
    await click(q('pipeline-stage-train'))
    // What the stage means, over its groups.
    expect(q('pipeline-stage-plain')!.textContent).toBe('Approved; merging with other fixes.')
    expect(q('pipeline-groups')!.contains(q('pipeline-group-next_train'))).toBe(true)
    expect(q('pipeline-group-ci_red_queued')).toBeNull()
  })

  it('opens a group to its items with the evidence and links the blocking setting', async () => {
    await render()
    await openReason('ci_red_queued')
    expect(q('pipeline-group-ci_red_queued-settings')!.getAttribute('href')).toBe('/settings?tab=byok#review-followups')
    expect(q('pipeline-group-ci_red_queued-settings-hint')!.textContent).toContain('local mushi work --followups lanes take follow-ups and CI repairs')
    const f1 = q('pipeline-item-f1')!
    expect(f1.textContent).toContain('Report f1')
    expect(f1.textContent).toContain('Build & Test')
    expect(f1.querySelector('a[href="https://github.com/kensaurus/glot.it/pull/1"]')).not.toBeNull()
    expect(q('pipeline-item-f1-last-event')!.textContent).toBe('· last: CI finished: failed (3 hours ago)')
    await openReason('hold')
    expect(q('pipeline-item-f5')!.textContent).toContain('AI review: hold')
    expect(q('pipeline-item-f5')!.textContent).toContain('The Shop card is not fixed.')
  })

  it('a bulk action asks first, posts every PR, shows each result and reads again', async () => {
    state.respond = (path) =>
      path === '/v1/admin/pipeline/actions'
        ? {
            ok: true,
            data: {
              results: [
                { id: 'f1', ok: true, message: 'Queued for the local mushi work lanes (glot.it): mushi work --followups takes it on its next run. Review changes are off for this team.' },
                { id: 'f2', ok: false, message: 'Not queued. Review changes are turned off for this organization.' },
              ],
            },
          }
        : { ok: true }
    await render()
    // The group to start with runs from Start here: one button for it on the page.
    await click(q('pipeline-top-action'))
    expect(state.posts).toEqual([])
    expect(document.body.textContent).toContain('otherwise your own computer')
    const confirm = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Send to CI repair' && b.hasAttribute('data-primary'))!
    await click(confirm)
    await flush()
    expect(state.posts).toEqual([{ path: '/v1/admin/pipeline/actions', body: { action: 'ci_repair', fixIds: ['f1', 'f2'] } }])
    expect(state.reloads).toBe(1)
    await openReason('ci_red_queued')
    expect(q('pipeline-item-f1-result')!.textContent).toBe('Queued for the local mushi work lanes (glot.it): mushi work --followups takes it on its next run. Review changes are off for this team.')
    expect(q('pipeline-item-f2-result')!.textContent).toContain('turned off')
  })

  it('Close needs a reason before it can run, and sends it', async () => {
    // R4-2: a close records who decided, so "Verify it's you" opens first (it reads the person's authenticator apps).
    state.respond = (path) => path === '/v1/admin/me/person-proof'
      ? { ok: true, data: { factors: [], hasFactor: false, canProve: false, pending: [], windowSeconds: 120, alertsSent: 0, passkeys: false, agent: false } }
      : { ok: true, data: { results: [{ id: 'f9', ok: true, message: 'Closed; the reason is a note on the report.' }] } }
    await render()
    // Close is never the one-click default: it sits in the group's More menu (2026-11-18).
    await openReason('draft_no_ci')
    await click(q('pipeline-group-draft_no_ci-more-actions'))
    await click(q('pipeline-group-draft_no_ci-close'))
    const confirm = () => Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Close PR' && b.hasAttribute('data-primary'))!
    expect(confirm().disabled).toBe(true)
    const box = q('pipeline-action-reason') as HTMLTextAreaElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(box, 'Fixed by hand in #44')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(confirm().disabled).toBe(false)
    await click(confirm())
    await flush()
    // Behaviour change (R4-2): nothing is sent until the person verifies or chooses to save it unverified.
    expect(state.posts.filter((p) => p.path === '/v1/admin/pipeline/actions')).toEqual([])
    expect(q('verify-its-you')).not.toBeNull()
    await click(q('verify-its-you-skip')!)
    await flush()
    expect(state.posts.filter((p) => p.path === '/v1/admin/pipeline/actions')).toEqual([{ path: '/v1/admin/pipeline/actions', body: { action: 'close', fixIds: ['f9'], reason: 'Fixed by hand in #44' } }])
  })

  it('a refused close keeps the dialog and the typed reason', async () => {
    state.respond = (path) => path === '/v1/admin/me/person-proof'
      ? { ok: true, data: { factors: [], hasFactor: false, canProve: false, pending: [], windowSeconds: 120, alertsSent: 0, passkeys: false, agent: false } }
      : { ok: false, error: { message: 'GitHub did not answer.' } }
    await render()
    await openReason('draft_no_ci')
    await click(q('pipeline-group-draft_no_ci-more-actions'))
    await click(q('pipeline-group-draft_no_ci-close'))
    await act(async () => {
      const box = q('pipeline-action-reason') as HTMLTextAreaElement
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'Fixed by hand in #44')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Close PR' && b.hasAttribute('data-primary'))!)
    await flush()
    await click(q('verify-its-you-skip')!)
    await flush()
    expect(state.posts.filter((p) => p.path === '/v1/admin/pipeline/actions')).toHaveLength(1)
    expect((q('pipeline-action-reason') as HTMLTextAreaElement).value).toBe('Fixed by hand in #44')
  })

  it('re-review goes to the existing review route, one PR at a time', async () => {
    state.respond = () => ({ ok: true, data: {} })
    await render()
    await click(q('pipeline-group-hold-re_review'))
    const confirm = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Re-run review' && b.hasAttribute('data-primary'))!
    await click(confirm)
    await flush()
    expect(state.posts.map((p) => p.path)).toEqual(['/v1/admin/fixes/f5/review'])
  })

  it('shows the train strip, the checks that fail it most, and why no train left on retry', async () => {
    state.respond = () => ({ ok: true, data: { results: [{ id: 'kensaurus/glot.it', ok: false, message: 'No train left: the next one may leave at 16:00 UTC (one train every 360 min).' }] } })
    await render()
    const row = q('pipeline-train-kensaurus/glot.it')!
    expect(row.textContent).toContain('1 merged')
    expect(row.textContent).toContain('2 failed')
    expect(row.textContent).toContain('Build & Test ×2')
    const squares = row.querySelectorAll('[role="group"] button[aria-pressed]')
    expect(squares).toHaveLength(2)
    // Each train is a status mark, shape plus colour (2026-11-18).
    expect([...squares].every((s) => s.querySelector('[data-testid="status-mark"]'))).toBe(true)
    expect(row.querySelector('[data-testid="status-pill"][data-status="failed"]')?.textContent).toBe('Build & Test ×2')
    await click(squares[1])
    expect(q('pipeline-train-detail')!.textContent).toContain('CI failed: Build & Test.')
    await click(q('pipeline-train-kensaurus/glot.it-retry'))
    const confirm = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Run now')!
    await click(confirm)
    await flush()
    expect(state.posts[0]).toEqual({ path: '/v1/admin/pipeline/actions', body: { action: 'train_retry', projectId: 'p1' } })
    expect(q('pipeline-train-kensaurus/glot.it-result')!.textContent).toContain('next one may leave at 16:00 UTC')
  })

  it('shows who opens fixes per app, red where auto-fix is on but nothing can dispatch', async () => {
    await render()
    // Each stage says what it means, and the pace line says how fast fixes land (2026-11-16).
    expect(q('pipeline-stage-ci')!.getAttribute('title')).toBe('Your tests run on the fix')
    // The pace is a row of labelled figures, not a paragraph (2026-11-18).
    expect(q('pipeline-pace')!.textContent).toMatch(/^Pace/)
    expect(q('pipeline-pace-merged')!.textContent).toBe('Merged, 7 days 0')
    expect(q('pipeline-pace-started')!.textContent).toBe('Fixes started, 24 hours 6 (all by your own worker)')
    const glot = q('pipeline-opener-p1')!
    expect(glot.textContent).toContain('Server + local')
    expect(glot.textContent).toContain('On · 0 agent keys (1 off) · 0 in 24 hours · last 2 days ago')
    expect(glot.textContent).toContain('6 in 24 hours · 2 running · last 1 hour ago')
    expect(q('pipeline-opener-p1-problem')!.querySelector('a')!.getAttribute('href')).toBe('/credits#cursor-fix-bugs')
    expect(q('pipeline-opener-p2')!.textContent).toContain('Nobody')
    expect(q('pipeline-opener-p2-problem')).toBeNull()
    // No step here: the row's button goes to the setting.
    expect(q('whats-stuck-autofix_no_agent-action')!.getAttribute('href')).toBe('/credits#cursor-fix-bugs')
  })

  it('shows rejected reports per app with reasons, and 0 since counting began for the rest', async () => {
    ;(state.data as PipelineData).projects.push({ id: 'p2', name: 'quiet-app', lastDeploy: null })
    ;(state.data as PipelineData).intake = {
      since: '2026-10-24',
      apps: [
        { projectId: 'p1', rejected: 4, byReason: [{ reason: 'fingerprintHash:invalid_string', count: 4 }], sdkPackages: ['@mushi-mushi/react-native'], lastAt: '2026-10-26T07:00:00Z' },
        { projectId: 'p2', rejected: 0, byReason: [], sdkPackages: [], lastAt: null },
      ],
    }
    await render()
    expect(q('pipeline-intake-not-recorded')).toBeNull()
    expect(q('pipeline-intake-p1-rejected')!.textContent).toBe('4 refused (fingerprintHash:invalid_string ×4; sent by @mushi-mushi/react-native) ·')
    expect(q('pipeline-intake-p2-rejected')!.textContent).toMatch(/^0 refused since 24 Oct ·$/)
  })

  it('says intake rejects are not recorded yet when nothing was ever counted, never 0', async () => {
    await render()
    expect(q('pipeline-intake-not-recorded')!.textContent).toBe('not recorded yet')
    expect(q('pipeline-intake-p1-rejected')).toBeNull()
    expect(q('pipeline-intake')!.textContent).toContain('no deploy recorded in 14 days')
  })

  it('the Workers tab reads the local workers instead of the pipeline', async () => {
    await render('/pipeline?tab=workers')
    const paths = state.paths.map((p) => p.path)
    expect(paths).toContain('/v1/admin/work/lanes?projectId=p1')
    expect(paths).not.toContain('/v1/admin/pipeline?projectId=p1')
    expect(q('pipeline-stage-ci')).toBeNull()
  })

  it('a stuck local worker is loud above the tabs, with the way to the Workers tab (ADR 0048 amendment 2026-10-28)', async () => {
    const flag = (id: string, severity: 'danger' | 'warn', title: string) => ({ id, kind: id.split(':')[0], severity, hostId: 'h1', hostname: 'alienware', laneId: null, laneName: null, projectId: 'p1', title, cause: '', sinceSec: 60, actions: [] })
    ;(state.data as PipelineData & { flags?: unknown[] }).flags = [
      flag('run_stuck:c1', 'danger', 'glot: a run has held an agent space for 4 h'),
      flag('run_stuck:c2', 'danger', 'yen-yen: a run has held an agent space for 5 hours 36 min'),
      flag('lanes_waiting:h1', 'danger', '6 lanes on alienware have waited 3 h for an agent space'),
      flag('account_check:h1', 'warn', 'The Cursor account check timed out on alienware'),
    ]
    await render()
    const strip = q('worker-flags-strip')!
    expect(strip.textContent).toContain('glot: a run has held an agent space for 4 h.')
    // Failures in the red banner; a warning is an amber line under it, never inside (round-3 review, 2026-11-19).
    // The label counts all four, as the tab does.
    expect(document.body.textContent).toContain('Workers on your computer: 4 problems')
    expect(strip.textContent).not.toContain('The Cursor account check timed out on alienware')
    expect(q('worker-flags-strip-warn')!.textContent).toContain('The Cursor account check timed out on alienware.')
    expect(q('worker-flags-strip-open')!.getAttribute('href')).toBe('/pipeline?tab=workers')
    expect(document.body.textContent).toContain('Workers (4 problems)')
  })

  it('shows registered local worker lanes per app, linked to the Workers tab', async () => {
    ;(state.data as PipelineData).dispatchers![0]!.local = { runs24h: 6, running: 2, lastAt: '2026-10-26T11:00:00Z', lanes: 2, lanesActive: 1, models: ['grok-4.7-xhigh-fast'] }
    await render()
    const link = q('pipeline-opener-p1-lanes')!
    expect(link.textContent).toBe('2 lanes (1 taking reports) · grok-4.7-xhigh-fast')
    expect(link.getAttribute('href')).toBe('/pipeline?tab=workers')
  })

  it('Requeue on a local worker group asks first and posts the run ids as claimIds', async () => {
    const data = state.data as PipelineData
    data.stages[2]!.groups = [
      {
        id: 'local_infra',
        stage: 'pr',
        tone: 'stuck',
        label: "1 report: a local worker's machine stopped the run again (not the code); requeue to try once more",
        count: 1,
        oldestAt: '2026-10-26T10:00:00Z',
        actions: ['requeue'],
        settings: { label: 'Local workers', to: '/pipeline?tab=workers' },
        items: [item('c7', { reportId: 'r7', prUrl: null, prNumber: null, repo: null, lastError: 'permission denied' })],
      },
    ]
    data.stages[2]!.count = 1
    data.stages[2]!.stuck = 1
    state.respond = () => ({ ok: true, data: { results: [{ id: 'c7', ok: true, message: 'Back at the front of its lane; the worker takes it next.' }] } })
    await render()
    await click(q('pipeline-group-local_infra-requeue'))
    const confirm = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Requeue' && b.hasAttribute('data-primary'))!
    await click(confirm)
    await flush()
    expect(state.posts.find((p) => p.path === '/v1/admin/pipeline/actions')).toEqual({ path: '/v1/admin/pipeline/actions', body: { action: 'requeue', claimIds: ['c7'] } })
  })

  it('All apps reads every app without a project id', async () => {
    await render('/pipeline?apps=all')
    expect(state.paths[0]).toEqual({ path: '/v1/admin/pipeline', scope: 'enumeration' })
  })

  it('with no apps says nothing is tracked yet and leads with adding one, never "moving" (review r4)', async () => {
    // Screens 2026-12-10: an empty workspace read "Nothing is stuck. Every fix is moving." three ways.
    state.projectId = null
    const empty = fixture()
    state.data = { ...empty, projects: [], stages: empty.stages.map((s) => ({ ...s, count: 0, stuck: 0, oldestAt: null, groups: [] })) }
    await render('/pipeline?apps=all')
    expect(host.textContent).toContain('No apps yet')
    expect(host.textContent).toContain('Add your first app to track its fixes from report to deploy.')
    expect(host.textContent).not.toMatch(/moving|Nothing is stuck|Nothing already open/)
    expect(q('pipeline-status')).toBeNull()
    expect(q('pipeline-none-stuck')).toBeNull()
    expect(q('no-app-add')?.getAttribute('href')).toBe('/onboarding')
  })

  describe('only actions that can succeed (report 69fcafcb)', () => {
    const NO_ACTIONS_WRITE = 'The GitHub token cannot re-run workflows: give it Actions: Read and write (fine-grained token) or the workflow scope, in the GitHub connection.'
    const ROUNDS_USED = 'Review changes are off for this team, and the local mushi work lanes cannot take it: Both follow-up rounds were used on this pull request; a person decides what happens next.'

    function withBlocked() {
      const ci = (state.data as PipelineData).stages.find((s) => s.id === 'ci')!.groups[0]
      ci.items = [
        item('f1', { blocked: { rerun_ci: NO_ACTIONS_WRITE, ci_repair: ROUNDS_USED } }),
        item('f2', { blocked: { rerun_ci: NO_ACTIONS_WRITE } }),
      ]
    }

    it('disables an action every item would be refused, with the reason and the setting that fixes it', async () => {
      withBlocked()
      await render()
      await openReason('ci_red_queued')
      await click(q('pipeline-group-ci_red_queued-more-actions'))
      const bulkRerun = q('pipeline-group-ci_red_queued-rerun_ci') as HTMLButtonElement
      expect(bulkRerun.disabled).toBe(true)
      expect(bulkRerun.title).toBe(NO_ACTIONS_WRITE)
      // f1 can take neither: its primary shows disabled, and the menu keeps the other with its reason.
      expect((q('pipeline-item-f1-ci_repair') as HTMLButtonElement).disabled).toBe(true)
      await click(q('pipeline-item-f1-more-actions'))
      expect((q('pipeline-item-f1-rerun_ci') as HTMLButtonElement).disabled).toBe(true)
      const why = q('pipeline-item-f1-blocked')!
      expect(why.textContent).toContain('Re-run CI is off: The GitHub token cannot re-run workflows')
      expect(why.querySelector('a[href="/integrations/config#platform-card-github"]')).not.toBeNull()
      expect(why.textContent).toContain('Send to CI repair is off: Review changes are off')
    })

    it('a bulk action runs only on the items that can take it, and says how many', async () => {
      withBlocked()
      await render()
      const bulkRepair = q('pipeline-top-action') as HTMLButtonElement
      expect(bulkRepair.disabled).toBe(false)
      expect(bulkRepair.textContent).toBe('Send to CI repair')
      expect(bulkRepair.title).toContain('1 of 2 can take it')
      await click(bulkRepair)
      const confirm = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Send to CI repair' && b.hasAttribute('data-primary'))!
      await click(confirm)
      await flush()
      expect(state.posts).toEqual([{ path: '/v1/admin/pipeline/actions', body: { action: 'ci_repair', fixIds: ['f2'] } }])
    })
  })

  it('the agent-failed group offers "Not a code bug", which closes the report with a reason', async () => {
    const pr = (state.data as PipelineData).stages.find((s) => s.id === 'pr')!
    pr.groups.push({
      id: 'agent_failed_person',
      stage: 'pr',
      tone: 'stuck',
      label: '1 report: the agent says a person must do it, no PR opened',
      count: 1,
      oldestAt: '2026-10-25T00:00:00Z',
      actions: ['dismiss'],
      settings: null,
      items: [item('f7', { prUrl: null, prNumber: null, repo: null, blocked: {} })],
    })
    state.respond = () => ({ ok: true, data: {} })
    await render()
    await openReason('agent_failed_person')
    await click(q('pipeline-group-agent_failed_person-dismiss'))
    expect(document.body.textContent).toContain('Why close it?')
    const confirm = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Not a code bug' && b.hasAttribute('data-primary'))!
    await click(confirm)
    await flush()
    // One report: a person's one-at-a-time dismiss (`via`, Progress's three dismissed figures).
    expect(state.posts[0]).toEqual({ path: '/v1/admin/reports/r-f7', body: { status: 'dismissed', via: 'person', closed_reason: 'wont_fix' } })
  })

  it('Start here never lands on a group with no action, even a bigger one: refused reports link to SDK health (lead, 2026-12-10)', async () => {
    // The lead's walk: "The server refused 4 reports" (no action) took Start here over 2 red-CI PRs.
    const data = state.data as PipelineData
    const reported = data.stages.find((x) => x.id === 'reported')!
    reported.groups = [...reported.groups, { id: 'intake_rejected', stage: 'reported', tone: 'stuck', label: 'The server refused 4 reports in 7 days', count: 4, oldestAt: null, actions: [], settings: null, items: [] }]
    await render()
    // Start here is the red CI group, and runs its action.
    expect(q('pipeline-status')!.textContent).toContain('Start here: 2 PRs: their own CI is red')
    expect(q('pipeline-top-action')!.textContent).toBe('Send to CI repair (2)')
    // The refused reports still show, with where they are fixed, and never Start here.
    const intake = q('whats-stuck-intake_rejected')!
    expect(intake.textContent).not.toMatch(/^Start here/)
    expect(q('whats-stuck-intake_rejected-action')!.getAttribute('href')).toBe('/connect#connect-sdk-health')
    expect(q('whats-stuck-intake_rejected-action')!.textContent).toContain('Check SDK health')
  })

  it('the status line names the biggest stuck group and runs its first action that can succeed', async () => {
    await render()
    expect(q('pipeline-status')!.textContent).toContain('Start here: 2 PRs: their own CI is red')
    // The count is the "Need you" number, not restated in the sentence (round-2 review, 2026-11-18).
    expect(statusMetric('Stuck')).toBe('5')
    // "Waiting for a fix" is the Triaged stage's own count and "Merged, 7 days" the pace row's: never repeated here.
    expect(q('pipeline-status')!.textContent).not.toContain('Waiting for a fix')
    expect(q('pipeline-status')!.textContent).not.toContain('Merged, 7 days')
    const top = q('pipeline-top-action')!
    expect(top.textContent).toBe('Send to CI repair (2)')
    await click(top)
    expect(document.body.textContent).toContain('otherwise your own computer')
  })

  it('counts the backlog stuck over 3 days as needing you, as Home does: never "Nothing needs you now" beside it', async () => {
    // Round-2 review 2026-11-18 (390, This app): "Nothing needs you now", Need you 0, while the page
    // listed "2 reports: triaged over 3 days ago, no fix started" and Home's Needs you listed it too.
    const data = state.data as PipelineData
    for (const st of data.stages) {
      st.groups = []
      st.count = 0
      st.stuck = 0
    }
    const triaged = data.stages.find((x) => x.id === 'triaged')!
    triaged.groups = [{ id: 'no_fix_old', stage: 'triaged', tone: 'stuck', label: '2 reports: triaged over 3 days ago, no fix started', count: 2, oldestAt: '2026-10-20T00:00:00Z', actions: [], settings: null, items: [], ages: [0, 2, 0, 0] }]
    triaged.count = 4
    triaged.stuck = 2
    await render()
    const status = q('pipeline-status')!
    expect(status.textContent).not.toContain('Nothing needs you')
    expect(status.textContent).not.toContain('Nothing is stuck')
    // This group offers no action (no items, no actions): it never takes Start here, and the status
    // line says plainly that nothing here has a step (lead, on the owner's delegation, 2026-12-10).
    // The group's name is still not said in the status line (live walk 2026-12-05).
    expect(status.textContent).toContain("Stuck for 1 reason, and none has a step to take here. Each row under What's stuck says where it is fixed.")
    expect(status.textContent).not.toContain('triaged over 3 days ago')
    expect(q('whats-stuck-no_fix_old')!.textContent).not.toMatch(/^Start here/)
    expect(q('whats-stuck-lead')).toBeNull()
    expect(statusMetric('Stuck')).toBe('2')
    // A backlog is a warning, not a failure: amber, never red.
    expect(status.getAttribute('data-tone')).toBe('warn')
    expect(status.querySelector('svg[data-tone="danger"], .text-danger')).toBeNull()
    // One stuck group: its row has the count and oldest age, so no age bar says
    // "2" again, and the heading does not count it a third time (round-3 review, 2026-11-19).
    expect(q('pipeline-age-bar')).toBeNull()
    expect(document.body.textContent).not.toContain('Stuck: 2')
    expect(q('whats-stuck')?.textContent ?? document.getElementById('whats-stuck')!.textContent).toContain("What's stuck")
  })

  it('a long group pages with "Show more" instead of a scroll box inside the page', async () => {
    const ci = (state.data as PipelineData).stages.find((s) => s.id === 'ci')!.groups[0]
    ci.items = Array.from({ length: 25 }, (_, i) => item(`f${i + 1}`))
    ci.count = 25
    await render()
    await openReason('ci_red_queued')
    expect(document.querySelectorAll('[data-testid^="pipeline-item-"][data-testid$="-blocked"], li[data-testid^="pipeline-item-"]').length).toBe(20)
    await click(q('pipeline-group-ci_red_queued-more'))
    expect(document.querySelectorAll('li[data-testid^="pipeline-item-"]').length).toBe(25)
  })
})

describe('PipelinePage reads (comprehension guard, 2026-12-05)', () => {
  it('says each sentence once and shows no raw ids on the default page', async () => {
    await render()
    expect(comprehensionProblems(host)).toEqual([])
  })
})

describe('PipelinePage signals (2026-11-18)', () => {
  it('colours only the jam: the bottleneck red, the backlog and moving stages neutral, the stuck count always in text', async () => {
    await render()
    // An empty stage is a small ring with its name: no "0" (round-2 review, 2026-11-18) and nothing to press.
    const none = [...document.querySelectorAll('[data-testid^="pipeline-stage-"][data-testid$="-empty"]')]
    expect(none.map((e) => e.textContent)).toEqual(['Reportedempty', 'Triagedempty', 'Mergedempty', 'Deployedempty'])
    expect(none.every((e) => e.tagName === 'DIV')).toBe(true)
    const tone = (id: string) => q(`pipeline-stage-${id}`)!.closest('li')!.getAttribute('data-tone')
    expect(tone('pr')).toBe('danger')
    // pr 2, ci 2, review 1: one jam, the earlier of the two (ADR 0163). The line is broken after it only.
    expect(tone('ci')).toBe('neutral')
    expect([...document.querySelectorAll('[data-joint="broken"]')].map((j) => j.closest('li')!.getAttribute('data-tone'))).toEqual(['danger'])
    expect(tone('review')).toBe('neutral')
    expect(tone('train')).toBe('neutral')
    expect(q('pipeline-stage-merged')).toBeNull()
    expect(q('pipeline-stage-pr')!.querySelector('svg[data-tone="danger"]')).not.toBeNull()
    expect(q('pipeline-stage-review-stuck')!.textContent).toBe('1 stuck')
  })

  it('with nothing stuck: one sentence, no colour, no button and no empty list', async () => {
    const data = state.data as PipelineData
    for (const st of data.stages) {
      st.groups = st.groups.filter((g) => g.tone !== 'stuck' && g.id !== 'expired')
      st.stuck = 0
    }
    await render()
    const status = q('pipeline-status')!
    expect(q('page-status-sentence')?.textContent ?? status.textContent).toBe('Nothing is stuck.')
    expect(status.getAttribute('data-tone')).toBe('neutral')
    expect(status.querySelector('button, a')).toBeNull()
    expect(document.getElementById('whats-stuck')).toBeNull()
    expect(q('pipeline-funnel')!.querySelector('[data-tone="danger"], [data-joint="broken"]')).toBeNull()
  })

  it('never colours the triaged backlog, even when it is the biggest stuck stage', async () => {
    const data = state.data as PipelineData
    const triaged = data.stages.find((s) => s.id === 'triaged')!
    triaged.groups = [{ id: 'no_fix_old', stage: 'triaged', tone: 'stuck', label: '900 reports: triaged over 3 days ago, no fix started', count: 900, oldestAt: '2026-09-01T00:00:00Z', actions: [], settings: null, items: [], ages: [0, 300, 400, 200] }]
    triaged.count = 900
    triaged.stuck = 900
    await render()
    expect(q('pipeline-stage-triaged')!.closest('li')!.getAttribute('data-tone')).toBe('neutral')
    // The lead is the stage's whole stuck count (r8 #4: the boxes add up to "Stuck"); the backlog is its named part, uncoloured.
    expect(q('pipeline-stage-triaged-stuck')!.textContent).toBe('900 stuck · all waiting over 3 days for a fix')
    expect(q('pipeline-stage-triaged-stuck')!.querySelector('.font-bold')!.className).toContain('text-fg-secondary')
    // It needs you, as Home counts it: one "Need you" age row adding up to the status number,
    // never a second row with an impossible "0–3 days" bucket (round-2 review, 2026-11-18).
    expect(q('pipeline-age-need-you')!.querySelector('[role="img"]')!.getAttribute('aria-label')).toContain('Stuck, 905 by')
    expect(q('pipeline-age-waiting')).toBeNull()
    expect(statusMetric('Stuck')).toBe('905')
    // The failed PRs still lead the sentence; the backlog never takes the red bottleneck.
    expect(q('pipeline-status')!.textContent).toContain('Start here: 2 PRs: their own CI is red')
  })

  it('shows how long stuck work has waited, adding up to "Need you", from the server buckets when present', async () => {
    await render()
    expect(statusMetric('Stuck')).toBe('5')
    expect(q('pipeline-age-need-you')!.querySelector('[role="img"]')!.getAttribute('aria-label')).toContain('Stuck, 5 by')
    expect(q('pipeline-age-need-you')!.querySelector('[role="img"]')!.getAttribute('aria-label')).toBe('Stuck, 5 by time in stage: 0–3 days 5, 3–7 days 0, 7–30 days 0, 30+ days 0')
    expect(q('pipeline-age-waiting')).toBeNull()

    act(() => root.unmount())
    root = createRoot(host)
    const ci = (state.data as PipelineData).stages.find((s) => s.id === 'ci')!.groups[0]
    ci.ages = [0, 0, 1, 1]
    await render()
    expect(q('pipeline-age-need-you')!.querySelector('[role="img"]')!.getAttribute('aria-label')).toBe('Stuck, 5 by time in stage: 0–3 days 3, 3–7 days 0, 7–30 days 1, 30+ days 1')
  })

  it('counts intake rejections beside the age bar, so it still adds up to "Need you"', async () => {
    const data = state.data as PipelineData
    const reported = data.stages.find((s) => s.id === 'reported')!
    reported.groups = [
      { id: 'intake_rejected', stage: 'reported', tone: 'stuck', label: '37 reports: rejected at intake (400) in 7 days', count: 37, oldestAt: null, actions: [], settings: null, items: [item('intake:p1', { reportId: null, prUrl: null, prNumber: null, since: '2026-10-26T07:00:00Z' })] },
    ]
    reported.count = 37
    reported.stuck = 37
    await render()
    expect(statusMetric('Stuck')).toBe('42')
    expect(q('pipeline-age-need-you')!.querySelector('[role="img"]')!.getAttribute('aria-label')).toContain('Stuck, 42 by')
    expect(q('pipeline-age-need-you-unaged')!.textContent).toContain('37')
    expect(q('pipeline-age-need-you')!.querySelector('[role="img"]')!.getAttribute('aria-label')).toContain('0–3 days 5')
  })

  it('a cut backlog from a server without ages fills the bar from the listed oldest and counts the rest as newer, not "no time in a stage"', async () => {
    const data = state.data as PipelineData
    const triaged = data.stages.find((s) => s.id === 'triaged')!
    const listed = Array.from({ length: 100 }, (_, i) => item(`t${i}`, { prUrl: null, prNumber: null, since: '2026-09-01T00:00:00Z' }))
    triaged.groups = [{ id: 'no_fix_old', stage: 'triaged', tone: 'stuck', label: '765 reports: triaged over 3 days ago, no fix started', count: 765, oldestAt: '2026-09-01T00:00:00Z', actions: [], settings: null, items: listed }]
    triaged.count = 765
    triaged.stuck = 765
    await render()
    // The backlog joins the one "Need you" row (5 failed PRs + 765 waiting).
    expect(q('pipeline-age-need-you')!.querySelector('[role="img"]')!.getAttribute('aria-label')).toContain('Stuck, 770 by')
    expect(q('pipeline-age-need-you-unlisted')!.textContent).toContain('665')
    expect(q('pipeline-age-need-you-unaged')).toBeNull()
    expect(q('pipeline-age-need-you')!.querySelector('[role="img"]')!.getAttribute('aria-label')).toContain('30+ days 100')
    // The listed 100 fill 100 / (5 + 765) of the bar; the newer rest is empty track, not painted 30+ days.
    const old = q('pipeline-age-need-you')!.querySelector('[data-bucket="3"]') as HTMLElement
    expect(parseFloat(old.style.width)).toBeCloseTo((100 / 770) * 100, 1)
  })

  it('reads a reason code in a held PR as a plain-word chip', async () => {
    const ci = (state.data as PipelineData).stages.find((s) => s.id === 'ci')!.groups[0]
    ci.items = [item('f1', { queueDetail: 'Merge conflict. The follow-up Cursor key cannot be used here (key_used_up).' }), item('f2')]
    await render()
    await openReason('ci_red_queued')
    expect(q('pipeline-item-f1-why')!.textContent).toBe('key used up')
    expect(q('pipeline-item-f1')!.textContent).not.toContain('key_used_up')
    expect(q('pipeline-item-f2-why')).toBeNull()
  })

  it('gives each stuck group one primary button and puts the rest in More', async () => {
    await render()
    expect(q('pipeline-top-action')!.textContent).toBe('Send to CI repair (2)')
    expect(q('whats-stuck-ci_red_queued-hero')).not.toBeNull()
    expect(q('pipeline-group-ci_red_queued-rerun_ci')).toBeNull()
    // Its button is on the row, before anything is opened.
    expect(q('whats-stuck-draft_no_ci')!.contains(q('pipeline-group-draft_no_ci-mark_ready'))).toBe(true)
    for (const id of ['ci_red_queued', 'draft_no_ci', 'hold', 'autofix_no_agent']) await openReason(id)
    // Open, the main button is not drawn a second time.
    expect(document.querySelectorAll('[data-testid="pipeline-group-draft_no_ci-mark_ready"]')).toHaveLength(1)
    expect(q('pipeline-group-ci_red_queued-ci_repair')).toBeNull()
    expect(q('pipeline-group-draft_no_ci-close')).toBeNull()
    const more = q('pipeline-group-ci_red_queued-more-actions')!
    expect(more.getAttribute('aria-expanded')).toBe('false')
    await click(more)
    expect(more.getAttribute('aria-expanded')).toBe('true')
    expect(q('pipeline-group-ci_red_queued-rerun_ci')!.getAttribute('role')).toBe('menuitem')
    // Escape closes it.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(q('pipeline-group-ci_red_queued-rerun_ci')).toBeNull()
    // A group with a single action has no More menu.
    expect(q('pipeline-group-hold-more-actions')).not.toBeNull()
    expect(q('pipeline-group-autofix_no_agent-more-actions')).toBeNull()
  })

  it('says "just now" under a minute, and the minutes after', async () => {
    ;(state.data as PipelineData).generatedAt = '2026-10-26T11:59:40Z'
    await render()
    expect(q('pipeline-updated')!.textContent).toBe('Updated just now')
    act(() => root.unmount())
    root = createRoot(host)
    ;(state.data as PipelineData).generatedAt = '2026-10-26T11:55:00Z'
    await render()
    expect(q('pipeline-updated')!.textContent).toBe('Updated 5 min ago')
  })

  it('a train repo with 0 merged takes the idle mark, never the green check', async () => {
    ;(state.data as PipelineData).trains[0]!.merged = 0
    await render()
    const merged = q('pipeline-train-kensaurus/glot.it-merged')!
    expect(merged.textContent).toBe('0 merged')
    expect(merged.querySelector('[data-testid="status-mark"]')!.getAttribute('data-status')).toBe('idle')
    expect(merged.className).not.toContain('text-ok-foreground')
  })

  it('folds the quiet apps into one line and keeps the ones with something to say', async () => {
    const d = state.data as PipelineData
    d.projects.push({ id: 'p2', name: 'quiet-a', lastDeploy: null }, { id: 'p3', name: 'quiet-b', lastDeploy: { at: '2026-10-26T09:00:00Z', ok: true, version: 'abc' } } as never)
    d.intake = {
      since: '2026-10-24',
      apps: [{ projectId: 'p1', rejected: 2, byReason: [{ reason: 'x:invalid', count: 2 }], sdkPackages: [], lastAt: '2026-10-26T07:00:00Z' }],
    }
    await render()
    const fold = q('pipeline-intake-quiet')!
    expect(fold.tagName).toBe('DETAILS')
    expect(fold.querySelector('summary')!.textContent).toContain('2 apps: 0 refused since 24 Oct')
    expect(fold.querySelector('summary')!.textContent).toContain('1 with a deploy seen')
    expect(fold.contains(q('pipeline-intake-p2'))).toBe(true)
    expect(fold.contains(q('pipeline-intake-p3'))).toBe(true)
    expect(fold.contains(q('pipeline-intake-p1'))).toBe(false)
    expect(q('pipeline-intake-p1-rejected')!.textContent).toContain('2 refused')
  })
})

describe('PipelinePage round-3 review (2026-11-19)', () => {
  it('says who opens fixes once: the "Apps no one fixes" tile links to the card; the pace row drops it', async () => {
    const d = state.data as PipelineData
    const triaged = d.stages.find((s) => s.id === 'triaged')!
    triaged.groups = [{ id: 'no_fix_old', stage: 'triaged', tone: 'stuck', label: '3 reports: triaged over 3 days ago, no fix started', count: 3, oldestAt: '2026-10-20T00:00:00Z', actions: [], settings: null, items: [], ages: [0, 3, 0, 0] }]
    triaged.count = 3
    triaged.stuck = 3
    await render()
    expect(statusMetric('Apps no one fixes, 24 hours')).toBe('1')
    expect(q('pipeline-status')!.querySelector('a[href$="#pipeline-openers"]')).not.toBeNull()
    expect(q('pipeline-pace-quiet')).toBeNull()
    expect(q('pipeline-openers')!.querySelector('summary')!.textContent).not.toContain(' · none')
    // r8 #5: the unit (apps) and the window (24 h) are in the line, never bare "server 0 · local 0".
    expect(q('pipeline-openers')!.querySelector('summary')!.textContent).toContain('Apps that opened a fix, last 24 hours: server ')
  })

  it('says which bugs the agent gave back when nothing is stuck, and its button lists them', async () => {
    const data = state.data as PipelineData
    for (const st of data.stages) st.groups = []
    const pr = data.stages.find((s) => s.id === 'pr')!
    pr.groups = [{ id: 'agent_failed_person', stage: 'pr', tone: 'failed', label: '2 reports: the agent says a person must do it, no PR opened', count: 2, oldestAt: '2026-10-25T00:00:00Z', actions: ['dismiss'], settings: null, items: [item('f7', { prUrl: null, prNumber: null, repo: null, blocked: {} })] }]
    await render()
    expect(q('pipeline-status')!.textContent).toContain(`The agent gave 2 bugs back for you to decide, under ${pr.label}.`)
    expect(q('pipeline-groups')).toBeNull()
    await click(q('pipeline-top-handed'))
    expect(q('pipeline-group-agent_failed_person')).not.toBeNull()
  })

  it('says a safety stop is why nothing opens fixes, and leads to its Reset', async () => {
    const d = state.data as PipelineData
    for (const s of d.stages) Object.assign(s, { groups: [], count: 0, stuck: 0 })
    const triaged = d.stages.find((s) => s.id === 'triaged')!
    Object.assign(triaged, { count: 3, groups: [{ id: 'no_fix', stage: 'triaged', tone: 'moving', label: '3 reports: triaged, waiting for a fix', count: 3, oldestAt: '2026-10-26T00:00:00Z', actions: [], settings: null, items: [], ages: [3, 0, 0, 0] }] })
    const stop = { id: 's1', scope: 'project', cause: 'failure_streak', message: '', tripped_at: '2026-10-25T00:00:00Z', reset_at: null, reset_reason: null }
    Object.assign(d, { stops: [stop] })
    await render()
    expect(document.body.textContent).toContain('Automatic fixes are paused by a safety stop, and nothing opened a fix in the last day.')
    expect(q('pipeline-top-paused')!.textContent).toContain('See why and reset')
    expect(q('pipeline-top-workers')).toBeNull()
  })

  it('does not claim a stop that leaves other workers running stops every fix', async () => {
    const d = state.data as PipelineData
    const stop = { id: 's1', scope: 'cloud', cause: 'failure_streak', message: '', tripped_at: '2026-10-25T00:00:00Z', reset_at: null, reset_reason: null }
    Object.assign(d, { stops: [stop, { ...stop, id: 's2', scope: 'project', reset_at: '2026-10-26T00:00:00Z' }] })
    await render()
    expect(document.body.textContent).not.toContain('paused by a safety stop, and nothing opened')
  })

  it('on This app, the Workers tab count reads the same app-scoped response as the tab body', async () => {
    await render()
    expect(state.paths.map((p) => p.path)).toContain('/v1/admin/work/lanes?projectId=p1')
    expect(state.paths.map((p) => p.path)).not.toContain('/v1/admin/work/lanes')
  })

  it('folds release trains that are all green into one line', async () => {
    const d = state.data as PipelineData
    const green = (repo: string, merged: number) => ({ repo, projectId: 'p1', merged, failed: 0, active: 0, topFailures: [], trains: [{ id: `${repo}-t`, state: 'merged', prNumber: 1, members: 1, attempt: 1, detail: null, createdAt: '2026-10-25T10:00:00Z' }] })
    d.trains.push(green('kensaurus/yen-yen', 3), green('kensaurus/mushi-mushi', 2))
    await render()
    const fold = q('pipeline-trains-green')!
    expect(fold.querySelector('summary')!.textContent).toContain('2 repos green')
    expect(fold.querySelector('summary')!.textContent).toContain('yen-yen 3 · mushi-mushi 2')
    // The failing repo keeps its own row, outside the fold.
    expect(fold.contains(q('pipeline-train-kensaurus/glot.it'))).toBe(false)
  })
})

describe('PipelinePage console polish (2026-11-22)', () => {
  it('draws the stages and the group list as a skeleton while the first read is in flight', async () => {
    state.data = null
    state.loading = true
    await render()
    const sk = q('pipeline-skeleton')!
    expect(sk.getAttribute('aria-busy')).toBe('true')
    for (const name of ['Reported', 'Diagnosed', 'Fix being written', 'In review', 'Tests', 'Waiting to merge', 'Merged', 'Deployed']) expect(sk.textContent).toContain(name)
    expect(sk.textContent).toContain('Reading the pipeline…')
  })

  it('the Start here button runs the whole section its group shares, and the section drops its own button', async () => {
    const ci = (state.data as PipelineData).stages.find((s) => s.id === 'ci')!
    ci.groups.push({
      id: 'ci_red',
      stage: 'ci',
      tone: 'stuck',
      label: '1 PR: its own CI is red',
      count: 1,
      oldestAt: '2026-10-24T12:00:00Z',
      actions: ['ci_repair', 'rerun_ci'],
      settings: null,
      items: [item('f3')],
    })
    await render()
    expect(q('pipeline-top-action')!.textContent).toBe('Send to CI repair (3)')
    // The line says the button covers another group, so its count and the button's add up (2026-12-04).
    expect(q('pipeline-top-scope')!.textContent).toBe(' Send to CI repair covers 1 more group with it (3 in all).')
    expect(q('pipeline-action-section-ci_repair-run')).toBeNull()
    for (const id of ['ci_red_queued', 'ci_red']) {
      expect(q(`whats-stuck-${id}-hero`)!.textContent).toBe('↑ Runs with Start here')
      await openReason(id)
    }
    expect(q('pipeline-action-section-ci_repair-run')).toBeNull()
    expect(document.body.textContent?.match(/Send to CI repair \(\d+\)/g)).toEqual(['Send to CI repair (3)'])
    await click(q('pipeline-top-action'))
    const confirm = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Send to CI repair' && b.hasAttribute('data-primary'))!
    await click(confirm)
    await flush()
    expect(state.posts[0]).toEqual({ path: '/v1/admin/pipeline/actions', body: { action: 'ci_repair', fixIds: ['f1', 'f2', 'f3'] } })
  })

  it('one fix that clears several reasons Start here does not run keeps its one button, inside their rows', async () => {
    const review = (state.data as PipelineData).stages.find((s) => s.id === 'review')!
    review.groups.push({ id: 'never_reviewed', stage: 'review', tone: 'stuck', label: '1 PR: never reviewed', count: 1, oldestAt: '2026-10-24T12:00:00Z', actions: ['re_review', 'close'], settings: null, items: [item('f6')] })
    await render()
    expect(q('pipeline-action-section-re_review-run')).toBeNull()
    await openReason('hold')
    expect(q('pipeline-action-section-re_review')!.textContent).toBe('The same fix clears 2 reasons.Re-run review for all (2)')
    state.respond = () => ({ ok: true, data: {} })
    await click(q('pipeline-action-section-re_review-run'))
    const confirm = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Re-run review' && b.hasAttribute('data-primary'))!
    await click(confirm)
    await flush()
    expect(state.posts.map((p) => p.path)).toEqual(['/v1/admin/fixes/f5/review', '/v1/admin/fixes/f6/review'])
  })

  it('a link to one reason (?group=) opens its row, with its items', async () => {
    await render('/pipeline?group=hold')
    expect(q('whats-stuck-hold')!.getAttribute('data-open')).toBe('true')
    expect(q('whats-stuck-hold')!.contains(q('pipeline-item-f5'))).toBe(true)
    expect(q('whats-stuck-draft_no_ci')!.getAttribute('data-open')).toBe('false')
  })

  it('never offers a closing action as the Start here button: an agent-failed group points to why instead', async () => {
    const pr = (state.data as PipelineData).stages.find((s) => s.id === 'pr')!
    pr.groups.push({
      id: 'agent_failed',
      stage: 'pr',
      tone: 'stuck',
      label: '34 reports: the agent failed, no PR opened',
      count: 34,
      oldestAt: '2026-10-20T00:00:00Z',
      actions: ['dismiss'],
      settings: null,
      items: [item('f7', { prUrl: null, prNumber: null, repo: null })],
    })
    await render()
    expect(q('pipeline-status')!.textContent).toContain("Stuck for 5 reasons, under What's stuck.")
    // What's stuck marks where to start, and its one solid button is never a closing action.
    expect(q('whats-stuck-agent_failed')!.textContent).toMatch(/^Start here/)
    const solid = [...document.querySelectorAll('[data-testid^="whats-stuck-"][data-testid$="-action"]')].filter((b) => b.getAttribute('data-button-strength') === 'main')
    expect(solid.length).toBeLessThanOrEqual(1)
    for (const b of solid) expect(b.textContent).not.toMatch(/Not a code bug|It is fixed|Close/)
    expect(q('pipeline-top-action')).toBeNull()
    expect(q('pipeline-top-why')).not.toBeNull()
  })
})
