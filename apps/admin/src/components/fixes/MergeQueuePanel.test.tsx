/**
 * @vitest-environment jsdom
 *
 * The "Merge when ready" panel keeps a frame while its first read runs and
 * says when nothing is queued, instead of rendering nothing and then pushing
 * the fix list down (layout shift on /fixes, measured 2026-10-24).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type * as MergeQueueLib from '../../lib/mergeQueue'
import type * as PersonProofLib from '../../lib/personProof'
import type * as QualityGateLib from '../../lib/qualityGate'

const mocks = vi.hoisted(() => ({
  resolve: null as ((value: unknown) => void) | null,
  saved: [] as unknown[],
  rolledBack: [] as string[],
  refuseRollback: false,
  rollbackArgs: [] as unknown[][],
  removed: [] as string[],
  restored: [] as unknown[],
  success: vi.fn(),
  /** Answers the server gives before it saves. */
  refusals: [] as unknown[],
}))
vi.mock('../../lib/qualityGate', async (importOriginal) => {
  const actual = await importOriginal<typeof QualityGateLib>()
  return {
    ...actual,
    rollbackRelease: async (id: string, ...rest: unknown[]) => {
      mocks.rolledBack.push(id)
      mocks.rollbackArgs.push(rest)
      if (mocks.refuseRollback) return { ok: false, error: { code: 'X', message: 'Not now.' } }
      return {
        ok: true,
        data: {
          ok: true,
          headline: 'Revert pull request opened. Merge it on GitHub to roll the release back.',
          steps: [
            { label: 'Open the revert pull request', status: 'done', detail: '#99 on mushi/revert-fedcba9.', url: 'https://github.com/acme/app/pull/99' },
            { label: 'Redeploy the version before', status: 'skipped', detail: 'No deploy workflow is set for this app.' },
          ],
          revertPrUrl: 'https://github.com/acme/app/pull/99',
          deployRunUrl: null,
        },
      }
    },
  }
})

vi.mock('../../lib/toast', () => ({ useToast: () => ({ push: vi.fn(), success: mocks.success }) }))
vi.mock('../../lib/mergeQueue', async (importOriginal) => {
  const actual = await importOriginal<typeof MergeQueueLib>()
  return {
    ...actual,
    loadMergeQueue: () => new Promise((resolve) => { mocks.resolve = resolve }),
    saveReleaseSettings: async (_projectId: string, patch: unknown) => {
      mocks.saved.push(patch)
      return mocks.refusals.shift() ?? { ok: true, data: {} }
    },
    removeFromMergeQueue: async (id: string) => {
      mocks.removed.push(id)
      return { ok: true, data: { id, state: 'removed', restoreWithinMinutes: 15 } }
    },
    restoreToMergeQueue: async (id: string, commit: string | null) => {
      mocks.restored.push([id, commit])
      return { ok: true, data: { id, state: 'queued' } }
    },
  }
})

vi.mock('../../lib/personProof', async (importOriginal) => ({
  ...(await importOriginal<typeof PersonProofLib>()),
  readPersonProofStatus: async () => ({ ok: false, error: 'not read in this test' }),
}))

// Its own reads are covered by FixQualityPanel.test.tsx (ADR 0102).
vi.mock('./QualityGateSettings', () => ({ QualityGateSettings: () => null }))

import { MergeQueuePanel } from './MergeQueuePanel'

function typeIn(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  window.localStorage.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function render(projectId: string | null = 'p1') {
  await act(async () => {
    root.render(createElement(MergeQueuePanel, { projectId, refreshKey: 0 }))
  })
}

async function answer(rows: unknown[], release: unknown[] = [], trains: unknown[] = []) {
  await act(async () => {
    mocks.resolve?.({ ok: true, data: { rows, trains, release } })
  })
}

const row = (over: Record<string, unknown> = {}) => ({
  id: 'q1', repo: 'o/r', pr_number: 7, state: 'queued', detail: 'Approved; waits for the next release train.', updated_at: '2026-10-24T00:00:00Z', merged_at: null, ...over,
})

describe('MergeQueuePanel', () => {
  it('offers the upkeep of the app, also when nothing is queued', async () => {
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(MergeQueuePanel, { projectId: 'p1', refreshKey: 0 })))
    })
    await act(async () => {
      mocks.resolve?.({ ok: true, data: { rows: [], upkeep: [{ projectId: 'p1', runId: 'r1', changes: 3, lines: 40, press: 'close', pullRequest: null, jobOpen: false }] } })
    })
    expect(host.querySelector('[data-testid="upkeep-along"]')?.textContent).toContain('3 upkeep changes, 40 lines')
  })

  it('keeps its frame while the first read runs', async () => {
    await render()
    const frame = host.querySelector('section[aria-label="Merge queue"]')
    expect(frame?.getAttribute('aria-busy')).toBe('true')
    // Named for what it holds; Fixes' own "Ready to merge" list sits above it.
    expect(host.textContent).toContain('Merge queue')
  })

  it('starts the frame at the size the queue had last time', async () => {
    window.localStorage.setItem('mushi:merge-queue-nonempty:p1', '1')
    await render()
    expect(host.querySelector('.h-72')).not.toBeNull()
  })

  it('says nothing is waiting instead of disappearing when the queue is empty', async () => {
    await render()
    await answer([])
    expect(host.querySelector('section[aria-label="Merge queue"]')?.getAttribute('aria-busy')).toBeNull()
    expect(host.textContent).toContain('Nothing in the merge queue.')
    expect(window.localStorage.getItem('mushi:merge-queue-nonempty:p1')).toBe('0')
  })

  it('lists queued rows in the panel, without a box that scrolls inside it', async () => {
    await render()
    await answer([row()])
    const list = host.querySelector('ul#merge-queue-rows')
    expect(list?.className).not.toContain('overflow-y-auto')
    expect(list?.textContent).toContain('o/r#7')
    expect(window.localStorage.getItem('mushi:merge-queue-nonempty:p1')).toBe('1')
  })

  it('shows the first 4 lines and opens the rest on request', async () => {
    await render()
    await answer([1, 2, 3, 4, 5, 6].map((n) => row({ id: `q${n}`, repo: `o/r${n}`, pr_number: n })))
    const lines = () => host.querySelectorAll('ul#merge-queue-rows > li').length
    expect(lines()).toBe(4)
    const more = host.querySelector('[data-testid="merge-queue-show-all"]') as HTMLButtonElement
    expect(more.textContent).toContain('Show 2 more')
    expect(more.getAttribute('aria-expanded')).toBe('false')
    await act(async () => more.click())
    expect(lines()).toBe(6)
    expect(more.textContent).toContain('Show fewer')
  })

  it('lets a long ref break and gives the reason its own line on a phone', async () => {
    await render()
    await answer([row({ repo: 'kensaurus/solo-boss-cloud-documentation', pr_number: 789 })])
    const link = host.querySelector('ul#merge-queue-rows a')!
    expect(link.className).toContain('wrap-anywhere')
    expect(link.textContent).toBe('kensaurus/solo-boss-cloud-documentation#789')
    const reason = [...host.querySelectorAll('ul#merge-queue-rows span')].find((s) => s.textContent?.includes('Approved'))!
    expect(reason.className).toContain('flex-auto')
    expect(reason.className).not.toContain('flex-1')
  })

  it('"Decide for me" is one switch, and says what it does once on (ADR 0055)', async () => {
    mocks.saved = []
    await render()
    await answer([], [{ projectId: 'p1', mode: 'train', intervalMinutes: 360, maxMembers: 15, autoDecide: false }])
    const sw = host.querySelector('button[role="switch"][aria-label="Let Mushi Mushi merge approved fixes and close held ones"]') as HTMLButtonElement
    expect(sw.getAttribute('aria-checked')).toBe('false')
    expect(host.querySelector('[data-testid="auto-decide-note"]')).toBeNull()
    // Off reads as a plain "Paused" line, not only an unticked switch (2026-12-04).
    expect(host.querySelector('[data-testid="auto-decide-paused"]')?.textContent).toContain('Paused:')
    expect(host.querySelector('[data-testid="auto-decide-paused"]')?.innerHTML).toContain('queues and closes nothing on its own')
    // Turning it on asks why first (owner 2026-12-05): nothing is saved until a reason is given.
    await act(async () => sw.click())
    expect(mocks.saved).toEqual([])
    const save = host.querySelector('[data-testid="auto-decide-why-save"]') as HTMLButtonElement
    expect(save.textContent).toBe('Turn on')
    expect(save.disabled).toBe(true)
    await act(async () => typeIn(host.querySelector('#auto-decide-why-input') as HTMLInputElement, 'owner 2026-12-05: audit done'))
    expect(save.disabled).toBe(false)
    await act(async () => save.click())
    expect(mocks.saved).toEqual([{ autoDecide: true, reason: 'owner 2026-12-05: audit done' }])
    expect(host.querySelector('[data-testid="auto-decide-note"]')?.textContent).toContain('up to 3 tries per bug')
    expect(host.querySelector('[data-testid="auto-decide-paused"]')).toBeNull()
  })

  it('pausing takes an optional reason, and the panel says who paused it, when and why', async () => {
    // The console leaves the year out only for a day in this year.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-05T09:00:00Z') })
    onTestFinished(() => { vi.useRealTimers() })
    mocks.saved = []
    await render()
    await answer([], [{ projectId: 'p1', mode: 'train', intervalMinutes: 360, maxMembers: 15, autoDecide: true, autoDecideChange: { on: true, by: 'ke***@example.com', at: '2026-12-05T01:40:00Z', reason: 'trusted reviews' } }])
    expect(host.querySelector('[data-testid="auto-decide-change"]')?.textContent).toContain('by ke***@example.com')
    expect(host.querySelector('[data-testid="auto-decide-change"]')?.textContent).toContain(': trusted reviews.')
    const sw = host.querySelector('button[role="switch"][aria-label="Let Mushi Mushi merge approved fixes and close held ones"]') as HTMLButtonElement
    await act(async () => sw.click())
    const save = host.querySelector('[data-testid="auto-decide-why-save"]') as HTMLButtonElement
    expect(save.textContent).toBe('Pause')
    expect(save.disabled).toBe(false)
    // Refused: the form stays with the reason in it, for another try.
    const why = () => host.querySelector<HTMLInputElement>('#auto-decide-why-input')
    await act(async () => typeIn(why()!, 'away this week'))
    mocks.refusals = [{ ok: false, error: { code: 'TEST', message: 'Not now.' } }]
    await act(async () => save.click())
    expect(why()?.value).toBe('away this week')
    mocks.saved = []
    await act(async () => typeIn(why()!, ''))
    await act(async () => save.click())
    expect(why()).toBeNull()
    expect(mocks.saved).toEqual([{ autoDecide: false }])

    await render()
    await answer([], [{ projectId: 'p1', mode: 'train', intervalMinutes: 360, maxMembers: 15, autoDecide: false, autoDecideChange: { on: false, by: 'ke***@example.com', at: '2026-12-05T05:43:00Z', reason: 'owner 2026-12-05: pause auto-merge during the full pipeline audit' } }])
    const by = host.querySelector('[data-testid="auto-decide-paused-by"]')!
    expect(by.textContent).toMatch(/^Paused 5 Dec \d\d:\d\d by ke\*\*\*@example\.com/)
    expect(by.textContent).toContain(': owner 2026-12-05: pause auto-merge during the full pipeline audit.')
  })

  it('"Merge without CI" is off by default and saves as one switch (ADR 0083)', async () => {
    mocks.saved = []
    await render()
    await answer([], [{ projectId: 'p1', mode: 'train', intervalMinutes: 360, maxMembers: 15, autoDecide: false }])
    const sw = host.querySelector('button[role="switch"][aria-label="Let Mushi Mushi merge a fix that no CI check tested"]') as HTMLButtonElement
    expect(sw.getAttribute('aria-checked')).toBe('false')
    await act(async () => sw.click())
    expect(mocks.saved).toEqual([{ mergeWithoutCi: true }])
  })

  // 2026-12-03: a merge review readied local worker drafts, and Decide for me merged them.
  it('"Ready worker drafts" is off by default and saves as one switch', async () => {
    mocks.saved = []
    await render()
    await answer([], [{ projectId: 'p1', mode: 'train', intervalMinutes: 360, maxMembers: 15, autoDecide: true }])
    const sw = host.querySelector('button[role="switch"][aria-label="Let Mushi Mushi mark local worker drafts ready after a merge review"]') as HTMLButtonElement
    expect(sw.getAttribute('aria-checked')).toBe('false')
    await act(async () => sw.click())
    expect(mocks.saved).toEqual([{ readyLocalDrafts: true }])
  })

  it('"Only the owner merges" is off by default and saves as one switch', async () => {
    mocks.saved = []
    await render()
    await answer([], [{ projectId: 'p1', mode: 'train', intervalMinutes: 360, maxMembers: 15, autoDecide: true }])
    const sw = host.querySelector('button[role="switch"][aria-label="Let nothing merge in this app except an owner, who is asked to verify it is them"]') as HTMLButtonElement
    expect(sw.getAttribute('aria-checked')).toBe('false')
    await act(async () => sw.click())
    expect(mocks.saved).toEqual([{ ownerMergesOnly: true }])
  })

  it('turning "Only the owner merges" off asks for the code; Cancel leaves it on', async () => {
    mocks.saved = []
    mocks.refusals = [{ ok: false, error: { code: 'PERSON_PROOF_REQUIRED', reason: 'not_fresh', message: 'Verify it is you.' } }]
    await render()
    await answer([], [{ projectId: 'p1', mode: 'train', intervalMinutes: 360, maxMembers: 15, autoDecide: true, ownerMergesOnly: true }])
    const sw = () => host.querySelector('button[role="switch"][aria-label^="Let nothing merge in this app except an owner"]') as HTMLButtonElement
    await act(async () => sw().click())
    expect(document.body.textContent).toContain('Only the owner merges: off')
    await act(async () => (document.querySelector('[data-testid="verify-its-you-cancel"]') as HTMLElement).click())
    expect(mocks.saved).toEqual([{ ownerMergesOnly: false }])
    expect(sw().getAttribute('aria-checked')).toBe('true')
    expect(sw().disabled).toBe(false)
  })

  it('shows the proof state of a row, and a held row that no CI tested says so (ADR 0083)', async () => {
    await render()
    await answer([
      row({ id: 'q1', proof: { state: 'no_test', label: 'Proof: no test added or changed' } }),
      row({
        id: 'q2',
        repo: 'o/other',
        state: 'blocked',
        detail: 'No CI check ran on this commit, so nothing tested the fix. Merge it yourself, or turn on "Merge without CI" for this app on the Fixes page.',
        proof: { state: 'not_run', label: 'Proof: not run' },
      }),
    ])
    expect(host.querySelector('[data-testid="merge-queue-row-q1-proof"]')?.textContent).toContain('Proof: no test added or changed')
    expect(host.querySelector('[data-testid="merge-queue-row-q2-why"]')?.textContent).toBe('no CI')
  })

  // Console polish 2026-11-22: the per-PR ✕ on a grouped line was ~20 px on a touch screen.
  it("gives each PR's remove button a name and a 44 px target on touch", async () => {
    await render()
    const same = { repo: 'o/r', state: 'queued', detail: 'Approved; waits for the next release train.' }
    await answer([row({ id: 'q1', pr_number: 7, ...same }), row({ id: 'q2', pr_number: 8, ...same })])
    const x7 = host.querySelector('button[aria-label="Remove #7 from the queue"]') as HTMLButtonElement
    const x8 = host.querySelector('button[aria-label="Remove #8 from the queue"]') as HTMLButtonElement
    expect(x7.textContent).toContain('✕')
    for (const b of [x7, x8]) {
      expect(b.className).toContain('pointer-coarse:min-h-11')
      expect(b.className).toContain('pointer-coarse:min-w-11')
    }
  })

  it("names a lone row's Remove button after its PR and makes it 44 px tall on touch", async () => {
    await render()
    await answer([row()])
    const remove = host.querySelector('button[aria-label="Remove #7 from the queue"]') as HTMLButtonElement
    expect(remove.textContent).toContain('Remove')
    expect(remove.className).toContain('pointer-coarse:min-h-11')
  })

  // 2026-12-04: four rows were removed from the live console with no confirm and no way back.
  it('Remove asks first, then offers an Undo that puts the PR back', async () => {
    mocks.removed.length = 0
    mocks.restored.length = 0
    mocks.success.mockReset()
    await render()
    await answer([row({ head_sha: 'abc' })])
    const remove = host.querySelector('button[aria-label="Remove #7 from the queue"]') as HTMLButtonElement
    await act(async () => remove.click())
    expect(mocks.removed).toEqual([])
    expect(document.body.textContent).toContain('Take #7 out of the queue?')
    const confirm = document.body.querySelector('button[data-primary]') as HTMLButtonElement
    expect(confirm.textContent).toContain('Remove')
    await act(async () => confirm.click())
    expect(mocks.removed).toEqual(['q1'])
    expect(document.body.textContent).not.toContain('Take #7 out of the queue?')
    expect(mocks.success).toHaveBeenCalledTimes(1)
    const [title, description, action] = mocks.success.mock.calls[0] as [string, string, { label: string; onClick: () => void }]
    expect(title).toBe('#7 taken out of the queue')
    expect(description).toContain('15 minutes')
    expect(action.label).toBe('Undo')
    await act(async () => action.onClick())
    // With the commit the page showed, so an Undo of an old page gives nothing else back.
    expect(mocks.restored).toEqual([['q1', 'abc']])
  })

  it('Cancel in the confirm keeps the PR in the queue', async () => {
    mocks.removed.length = 0
    await render()
    await answer([row()])
    await act(async () => (host.querySelector('button[aria-label="Remove #7 from the queue"]') as HTMLButtonElement).click())
    const cancel = [...document.body.querySelectorAll('button')].find((b) => b.textContent === 'Cancel') as HTMLButtonElement
    await act(async () => cancel.click())
    expect(mocks.removed).toEqual([])
    expect(document.body.textContent).not.toContain('Take #7 out of the queue?')
  })

  it('renders nothing without an active app', async () => {
    await render(null)
    expect(host.innerHTML).toBe('')
  })
})

describe('MergeQueuePanel as a picture (2026-11-18)', () => {
  const stage = (id: string) => host.querySelector(`[data-testid="train-stage-${id}"]`)!

  it('draws the queue as a stage train with counts, colouring only held and merged', async () => {
    await render()
    await answer(
      [
        row({ id: 'a', state: 'queued' }),
        row({ id: 'b', state: 'queued', pr_number: 8 }),
        row({ id: 'c', state: 'resolving', pr_number: 9 }),
        row({ id: 'd', state: 'blocked', pr_number: 10, detail: 'The follow-up Cursor key cannot be used here (key_used_up).' }),
        // Merged an hour ago: "Merged today" counts merges of the last 24 h (2026-12-04).
        row({ id: 'e', state: 'merged', pr_number: 11, merged_at: new Date(Date.now() - 3600_000).toISOString() }),
      ],
      [{ projectId: 'p1', mode: 'train', intervalMinutes: 360, maxMembers: 15 }],
      [{ id: 't1', project_id: 'p1', repo: 'o/r', pr_number: 99, state: 'testing', members: [1, 2, 3], attempt: 1, detail: null, created_at: '2026-10-24T00:00:00Z', updated_at: '2026-10-24T00:00:00Z', merged_at: null }],
    )
    const train = host.querySelector('[data-testid="merge-queue-train"]')!
    expect(train.querySelector('figcaption')!.textContent).toBe('Merge queue: Queued 2, Waiting 0, Agent resolving 1, Held 1, Train running 3, Merged today 1')
    expect(stage('held').getAttribute('data-tone')).toBe('warn')
    expect(stage('held').textContent).toContain('1 key used up')
    expect(stage('queued').getAttribute('data-tone')).toBe('neutral')
    expect(stage('train').getAttribute('data-tone')).toBe('neutral')
    expect(stage('merged').getAttribute('data-tone')).toBe('ok')
    // The paragraph is now one short line.
    expect(train.textContent).toContain('one merge batch every 6 hours')
    expect(host.textContent).not.toContain('one branch, one CI run, one merge, so they ship as one release')
  })

  it('shows a held reason as a plain-word chip, never the raw code', async () => {
    await render()
    await answer([row({ id: 'd', state: 'blocked', detail: 'The follow-up Cursor key cannot be used here (key_used_up).' })])
    const chip = host.querySelector('[data-testid="merge-queue-row-d-why"]')!
    expect(chip.textContent).toBe('key used up')
    expect(chip.getAttribute('title')).toContain('(key_used_up)')
    expect(host.querySelector('[data-testid="merge-queue-row-d"]')!.textContent).not.toContain('key_used_up')
    // A held row is a failed mark: it waits on you.
    expect(host.querySelector('[data-testid="merge-queue-row-d"] [data-testid="status-pill"]')?.getAttribute('data-status')).toBe('failed')
  })

  it('a queued row has no reason chip', async () => {
    await render()
    await answer([row({ id: 'a' })])
    expect(host.querySelector('[data-testid="merge-queue-row-a-why"]')).toBeNull()
    expect(host.querySelector('[data-testid="merge-queue-row-a"] [data-testid="status-pill"]')?.getAttribute('data-status')).toBe('waiting')
  })

  // ADR 0102: a release that merged today can be rolled back from here, with a confirm and a result screen.
  it('rolls back a merged release after a confirm, and lists every step', async () => {
    mocks.rolledBack = []
    await render()
    await answer([], [{ projectId: 'p1', mode: 'train', intervalMinutes: 360, maxMembers: 15 }], [
      { id: 't1', project_id: 'p1', repo: 'acme/app', pr_number: 50, state: 'merged', members: [11, 12], attempt: 1, detail: null, created_at: '2026-12-04T00:00:00Z', updated_at: '2026-12-04T01:00:00Z', merged_at: '2026-12-04T01:00:00Z', merge_sha: 'fedcba9876543210' },
      { id: 't2', project_id: 'p1', repo: 'acme/app', pr_number: 51, state: 'testing', members: [13], attempt: 1, detail: null, created_at: '2026-12-04T02:00:00Z', updated_at: '2026-12-04T02:00:00Z', merged_at: null },
    ])
    expect(host.querySelector('[data-testid="release-t2"]')).toBeNull()
    const start = host.querySelector('[data-testid="release-t1-rollback"]') as HTMLButtonElement
    await act(async () => start.click())
    expect(host.querySelector('[data-testid="release-t1-confirm"]')?.textContent).toContain("reverts this release's 2 fixes")
    expect(mocks.rolledBack).toEqual([])
    // Why, first (kept in the audit log); the merge commit the person saw goes with it.
    const go = host.querySelector('[data-testid="release-t1-rollback-go"]') as HTMLButtonElement
    expect(go.disabled).toBe(true)
    const reason = host.querySelector('[data-testid="release-t1-reason"]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(reason, 'Checkout broke after it')
      reason.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => go.click())
    expect(mocks.rolledBack).toEqual(['t1'])
    expect(mocks.rollbackArgs).toEqual([['Checkout broke after it', 'fedcba9876543210']])
    const result = host.querySelector('[data-testid="release-t1-result"]')!
    expect(result.querySelector('[data-testid="release-t1-result-headline"]')!.textContent).toContain('Revert pull request opened')
    expect([...result.querySelectorAll('[data-testid="release-t1-result-step"]')].map((li) => li.getAttribute('data-status'))).toEqual(['done', 'skipped'])
    // Done once: the button does not offer a second rollback.
    expect(host.querySelector('[data-testid="release-t1-rollback"]')).toBeNull()
  })

  it('a refused rollback keeps the typed reason for the next try (2027-01-02)', async () => {
    mocks.refuseRollback = true
    await render()
    await answer([], [{ projectId: 'p1', mode: 'train', intervalMinutes: 360, maxMembers: 15 }], [
      { id: 't1', project_id: 'p1', repo: 'acme/app', pr_number: 50, state: 'merged', members: [11], attempt: 1, detail: null, created_at: '2026-12-04T00:00:00Z', updated_at: '2026-12-04T01:00:00Z', merged_at: '2026-12-04T01:00:00Z', merge_sha: 'fedcba9876543210' },
    ])
    const press = (id: string) => act(async () => (host.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement).click())
    const reason = () => host.querySelector('[data-testid="release-t1-reason"]') as HTMLInputElement
    await press('release-t1-rollback')
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(reason(), 'Checkout broke after it')
      reason().dispatchEvent(new Event('input', { bubbles: true }))
    })
    await press('release-t1-rollback-go')
    mocks.refuseRollback = false
    expect(host.querySelector('[data-testid="release-t1-result-headline"]')!.textContent).toContain('Not now.')
    await press('release-t1-rollback')
    expect(reason().value).toBe('Checkout broke after it')
  })
})
