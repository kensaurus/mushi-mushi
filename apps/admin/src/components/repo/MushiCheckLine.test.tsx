/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/repo/MushiCheckLine.test.tsx
 * PURPOSE: "Mushi check" on a pull request row (ADR 0116): one word per state
 *          (OK, Needs you, Not checked, Running: the console's status words) and why; a PR open
 *          before the check was on gets "Check this pull request now"; an
 *          override needs a reason and says so when the server refuses; Merge
 *          stays off for a held commit in block mode only, and never for an
 *          overridden or older commit.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/useEntitlements', () => ({ useEntitlements: () => ({ projectRole: 'owner', canEditProject: true, loading: false, error: null }) }))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch, apiFetchMutate: vi.fn() }))

import { MushiCheckLine } from './MushiCheckLine'
import { countMergeable, openPrMergeBlocker } from './OpenPullRequests'
import { mushiCheckBlocker, mushiCheckState, type MushiCheckView } from '../../lib/mushiCheck'

const P = '1000000f-0000-4000-8000-000000000000'
const view = (o: Partial<MushiCheckView> = {}): MushiCheckView => ({
  id: 'c1',
  headSha: 'a'.repeat(40),
  stale: false,
  status: 'done',
  outcome: 'hold',
  reasons: ['"Remove selected" acts on a selection that starts ticked (remove). Start it empty: a person ticks what to destroy. (src/D.tsx:2)'],
  checks: [{ id: 'destructive', status: 'fail', label: 'Destructive actions: 1 problem', detail: 'x', hits: [{ rule: 'destructive-preselected', file: 'src/D.tsx', line: 2, message: 'starts ticked' }] }],
  postError: null,
  override: null,
  checkedAt: '2026-12-05T08:00:00Z',
  ...o,
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  mocks.apiFetch.mockReset()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render(check: MushiCheckView | undefined, mode: 'off' | 'warn' | 'block' | null = 'block') {
  const onChanged = vi.fn()
  act(() => root.render(createElement(MushiCheckLine, { projectId: P, repo: 'kensaurus/mushi-mushi', number: 1390, check, mode, onChanged })))
  return { onChanged }
}
const RENAMED = 'Renamed link on /guide, same address: "New year" is now "Year-end money".'
describe('a renamed link', () => {
  const screens = { id: 'screens' as const, status: 'pass' as const, label: 'Screens: 1 page, none worse', detail: `No page got worse. ${RENAMED}`, evidence: { renamed: RENAMED } }
  it('is named on an OK row, and nothing is said when no link was renamed', () => {
    render(view({ outcome: 'pass', reasons: [], checks: [screens] }))
    expect(host.textContent).toContain('Mushi check: OK')
    expect(host.querySelector('[data-testid="mushi-check-renamed"]')!.textContent).toBe(RENAMED)
    render(view({ outcome: 'pass', reasons: [], checks: [{ ...screens, evidence: {} }] }))
    expect(host.querySelector('[data-testid="mushi-check-renamed"]')).toBeNull()
  })
  it('is left out for an older commit', () => {
    render(view({ stale: true, outcome: 'pass', reasons: [], checks: [screens] }))
    expect(host.querySelector('[data-testid="mushi-check-renamed"]')).toBeNull()
  })
})
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
// Check again and Override sit behind "⋯" (owner, 2026-12-15: one primary action per row).
const more = async () => {
  const m = host.querySelector('[data-testid="mushi-check-more"]') as HTMLButtonElement | null
  if (m) await act(async () => m.click())
}
async function type(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('mushiCheckState', () => {
  it('says one word per state, and why', () => {
    expect(mushiCheckState(view({ outcome: 'pass', reasons: [] }))).toMatchObject({ word: 'OK', tone: 'ok' })
    expect(mushiCheckState(view())).toMatchObject({ word: 'Needs you', tone: 'danger' })
    expect(mushiCheckState(view()).line.startsWith('Held: ')).toBe(true)
    // Red only where it blocks: report-only mode is amber.
    expect(mushiCheckState(view(), 'warn')).toMatchObject({ word: 'Needs you', tone: 'warn' })
    expect(mushiCheckState(view({ outcome: 'not_checked', reasons: ['No worker of this app took the screen capture within 3 hours.'] }))).toEqual({ word: 'Not checked', tone: 'warn', line: 'No worker of this app took the screen capture within 3 hours.' })
    expect(mushiCheckState(view({ status: 'waiting', checks: [{ id: 'screens', status: 'not_checked', label: 'Screens: being captured', detail: 'A worker of this app is capturing.' }] }))).toEqual({ word: 'Running', tone: 'info', line: 'A worker of this app is capturing.' })
    expect(mushiCheckState(view({ override: { reason: 'copy only', at: 'x' } }))).toMatchObject({ word: 'OK', line: 'Let through: copy only' })
    expect(mushiCheckState(view({ stale: true }))).toMatchObject({ word: 'Not checked' })
  })
})

describe('the Merge button', () => {
  const pr = (mushiCheck?: MushiCheckView) => ({ draft: false, checks: { required: [], items: [], passing: true, pending: 0, failing: 0 }, mushiCheck })
  it('stays off for a held or unchecked commit in block mode only', () => {
    expect(openPrMergeBlocker(pr(view()) as never, 'block')).toBe('Mushi check holds this commit: fix it, or an owner overrides it with a reason.')
    expect(openPrMergeBlocker(pr(view({ outcome: 'not_checked' })) as never, 'block')).toContain('could not check this commit')
    expect(openPrMergeBlocker(pr(view()) as never, 'warn')).toBeNull()
    expect(openPrMergeBlocker(pr(view({ override: { reason: 'r', at: 'x' } })) as never, 'block')).toBeNull()
    // A check of an older commit says nothing about the new one: GitHub's own required check decides.
    expect(mushiCheckBlocker(view({ stale: true }), 'block')).toBeNull()
    expect(mushiCheckBlocker(view({ outcome: 'pass' }), 'block')).toBeNull()
  })

  it('a side-by-side look that timed out is neutral: Not checked, no merge stop (ADR 0122)', () => {
    const timedOut = { id: 'screens' as const, status: 'not_checked' as const, advisory: true, label: 'Screens not compared (timed out)', detail: 'Screens not compared (timed out): …' }
    const v = view({ outcome: 'not_checked', reasons: [timedOut.detail], checks: [timedOut] })
    expect(mushiCheckBlocker(v, 'block')).toBeNull()
    expect(mushiCheckState(v, 'block')).toMatchObject({ word: 'Not checked', tone: 'neutral', line: timedOut.detail })
    // With any other gap beside it, the commit still waits for a person.
    const other = { id: 'design_rules' as const, status: 'not_checked' as const, label: 'Design rules: not all read', detail: 'x' }
    expect(mushiCheckBlocker(view({ outcome: 'not_checked', checks: [timedOut, other] }), 'block')).toContain('could not check this commit')
  })

  // 9cc0544c1 (ADR 0116): a rule still being measured fails as a Note. Never a
  // hold, never red, never "Needs you"; the check is not a plain green OK either.
  it('a Note never holds: OK in neutral with the count, no merge stop, even if the server said hold', () => {
    const note = { id: 'design_rules' as const, status: 'fail' as const, advisory: true, label: 'Design rules: 1 problem', detail: 'x Advisory: shown and counted, never a hold.', hits: [{ rule: 'hex', file: 'src/A.tsx', line: 3, message: 'raw colour' }] }
    const pass = view({ outcome: 'pass', reasons: [note.detail], checks: [note] })
    expect(mushiCheckState(pass, 'block')).toEqual({ word: 'OK', tone: 'neutral', line: '1 note, never a hold: Design rules: 1 problem.' })
    expect(mushiCheckBlocker(pass, 'block')).toBeNull()
    // An older or mixed server that still sends hold for Notes only: the console does not hold.
    const heldOnNotes = view({ outcome: 'hold', reasons: [note.detail], checks: [note, { ...note, id: 'ci_config' as const, label: 'CI config: pinned action bumps' }] })
    expect(mushiCheckState(heldOnNotes, 'block')).toMatchObject({ word: 'OK', tone: 'neutral' })
    expect(mushiCheckState(heldOnNotes, 'block').line.startsWith('2 notes, never a hold')).toBe(true)
    expect(mushiCheckBlocker(heldOnNotes, 'block')).toBeNull()
    // A real fail beside a Note still holds.
    const mixed = view({ checks: [note, ...view().checks] })
    expect(mushiCheckState(mixed, 'block')).toMatchObject({ word: 'Needs you', tone: 'danger' })
    expect(mushiCheckBlocker(mixed, 'block')).toContain('holds this commit')
  })

  it('a held commit is not counted ready to merge in block mode, and is in report-only mode', () => {
    const prs = [pr(view()), pr(view({ outcome: 'pass' })), pr(undefined)] as never
    expect(countMergeable(prs, 'block')).toBe(2)
    expect(countMergeable(prs, 'warn')).toBe(3)
  })
})

describe('MushiCheckLine', () => {
  it('shows nothing when the app has the check off and the PR was never checked', () => {
    render(undefined, 'off')
    expect(host.textContent).toBe('')
  })

  it('offers "Check this pull request now" for a PR open before the check was on', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: { check: view({ outcome: 'pass' }) } })
    const { onChanged } = render(undefined, 'block')
    expect(host.textContent).toContain('Mushi check: Not checked')
    await act(async () => button('Check this pull request now')!.click())
    expect(mocks.apiFetch).toHaveBeenCalledWith(`/v1/admin/projects/${P}/pr-checks/run`, { method: 'POST', body: JSON.stringify({ repo: 'kensaurus/mushi-mushi', number: 1390 }) })
    expect(onChanged).toHaveBeenCalled()
  })

  it('a hold shows the reason once, the problems by file and line, and is the target of GitHub\'s Details link', async () => {
    render(view())
    expect(host.querySelector('#mushi-check-c1')).not.toBeNull()
    // One short reason on the row; the whole sentence is its tooltip.
    expect(host.querySelector('[data-testid="mushi-check-line"]')!.getAttribute('title')).toContain('starts ticked')
    await act(async () => button('1 problem')!.click())
    expect(host.querySelector('[data-testid="mushi-check-hits"]')!.textContent).toContain('src/D.tsx:2')
  })

  it('an override needs a reason, sends it, and says why when the server refuses', async () => {
    mocks.apiFetch.mockResolvedValueOnce({ ok: false, error: { code: 'FORBIDDEN', message: 'Only an owner or admin can override Mushi check.' } })
    render(view())
    await more()
    await act(async () => button('Override…')!.click())
    const save = button('Let this commit through')!
    expect(save.disabled).toBe(true)
    await type(host.querySelector('[data-testid="mushi-check-override-form"] input') as HTMLInputElement, 'I looked at the screens myself')
    expect(button('Let this commit through')!.disabled).toBe(false)
    await act(async () => button('Let this commit through')!.click())
    expect(mocks.apiFetch).toHaveBeenCalledWith('/v1/admin/pr-checks/c1/override', { method: 'POST', body: JSON.stringify({ reason: 'I looked at the screens myself' }) })
    expect(host.querySelector('[data-testid="mushi-check-error"]')!.textContent).toBe('Only an owner or admin can override Mushi check.')
  })

  it("lists a Note's findings apart, under Note, with no override", async () => {
    const note = { id: 'destructive' as const, status: 'fail' as const, advisory: true, label: 'Destructive actions: 1 problem', detail: 'x', hits: [{ rule: 'destructive-preselected', file: 'src/N.tsx', line: 9, message: 'starts ticked' }] }
    render(view({ outcome: 'pass', reasons: [], checks: [note] }))
    expect(host.textContent).toContain('Mushi check: OK')
    expect(button('Override…')).toBeUndefined()
    await act(async () => button('1 note')!.click())
    const notes = host.querySelector('[data-testid="mushi-check-notes"]')!
    expect(notes.textContent).toContain('Note')
    expect(notes.textContent).toContain('src/N.tsx:9')
    expect(host.querySelector('[data-testid="mushi-check-hits"]')).toBeNull()
  })

  it('names the file alone when the hit has no line, never "file:0"', async () => {
    const note = { id: 'destructive' as const, status: 'fail' as const, advisory: true, label: 'Destructive actions: 1 problem', detail: 'x', hits: [{ rule: 'destructive-preselected', file: 'src/N.tsx', line: 0, message: 'starts ticked' }] }
    render(view({ outcome: 'pass', reasons: [], checks: [note] }))
    await act(async () => button('1 note')!.click())
    expect([...host.querySelectorAll('[data-testid="mushi-check-notes"] code')].map((c) => c.textContent)).toEqual(['src/N.tsx'])
  })

  it('says when GitHub does not show the check, and has no override on a pass', () => {
    render(view({ outcome: 'pass', reasons: [], checks: [], postError: 'The Mushi GitHub App needs "Checks: Read and write".' }))
    // A pass GitHub never saw is not an OK.
    expect(host.textContent).toContain('Mushi check: Not checked')
    expect(host.querySelector('[data-testid="mushi-check-line"]')!.getAttribute('title')).toContain("Not checked on GitHub: the app can't post checks yet.")
    expect(host.querySelector('[data-testid="mushi-check-post-error"]')!.textContent).toContain('Accept the new permission on GitHub so Mushi Mushi can post checks')
    expect(button('Override…')).toBeUndefined()
  })

  it('Check again on an older commit checks the pull request as it is now, not the old commit', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: { check: view({ outcome: 'pass' }) } })
    render(view({ stale: true }))
    await more()
    await act(async () => button('Check again')!.click())
    expect(mocks.apiFetch).toHaveBeenCalledWith(`/v1/admin/projects/${P}/pr-checks/run`, { method: 'POST', body: JSON.stringify({ repo: 'kensaurus/mushi-mushi', number: 1390 }) })
    mocks.apiFetch.mockClear()
    render(view())
    await more()
    await act(async () => button('Check again')!.click())
    expect(mocks.apiFetch).toHaveBeenCalledWith('/v1/admin/pr-checks/c1/recheck', { method: 'POST' })
  })
})
