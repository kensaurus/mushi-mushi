/**
 * @vitest-environment jsdom
 *
 * The bug beside the list (ADR 0147, 0169): its head from the list's row alone, what the whole report adds,
 * its next step and who may take it, and the facts that used to be chips on every row.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch }))

import type * as PhoneModule from '../../lib/phone'
let onPhone = false
vi.mock('../../lib/phone', async (load) => ({ ...(await load<typeof PhoneModule>()), usePhone: () => onPhone }))
vi.mock('../../lib/useEntitlements', () => ({ useEntitlements: () => ({ canEditProject: true }) }))
vi.mock('../../lib/track', () => ({ trackSelf: vi.fn() }))

import { actionBudgetProblems } from '../../lib/actionBudget'
import { buildFixPrompt } from '../report-detail/fixPrompt'
import { BugPanelBody } from './BugPanel'
import type { ReportRow } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const BUG = {
  id: 'c0e99783-a48f-43bf-9fd9-84708dec1a3c',
  project_id: 'p1',
  project_name: 'yen-yen',
  title: 'Pay button dead',
  summary: 'The pay button never submits when the cart holds a gift card.',
  description: 'Checkout button does nothing',
  category: 'bug',
  severity: 'high',
  status: 'classified',
  source: 'widget',
  created_at: '2026-10-02T10:00:00Z',
  user_category: 'bug',
  confidence: 0.9,
  component: null,
} as ReportRow
const state = (over: Record<string, unknown>) => ({ state: 'diagnosed', label: 'Diagnosed', line: 'x', action: { kind: 'fix', label: 'Copy the fix prompt' }, fix_offered: true, ...over }) as ReportRow['bug_state']

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  apiFetch.mockReset()
  onPhone = false
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

type Props = Parameters<typeof BugPanelBody>[0]
async function show(bug: Partial<ReportRow> = {}, over: Partial<Props> = {}, entry = '/reports') {
  const props: Props = { bug: { ...BUG, ...bug } as ReportRow, activeProjectId: 'p1', onDismiss: vi.fn(), onDispatchFix: vi.fn(), onOpen: vi.fn(), ...over }
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: [entry] }, createElement(BugPanelBody, props))))
  return props
}
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const fixIt = () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')
const main = () => [...host.querySelectorAll('[data-button-strength="main"]')].map((b) => b.textContent)
const fact = (label: string) => [...host.querySelectorAll('dt')].find((d) => d.textContent === label)?.nextElementSibling ?? null

describe('the next step', () => {
  // The same order as on the bug's own page: the prompt leads on a wide screen, the fix on a phone (ADR 0163).
  it('is one black button, the prompt, with Fix it beside it, and reads nothing from the server', async () => {
    const props = await show()
    expect(main()).toEqual(['Copy the fix prompt'])
    expect($('bug-copy-prompt')!.className).toContain('bg-brand')
    expect(fixIt()!.textContent).toBe('Fix it')
    expect(fixIt()!.className).not.toContain('bg-brand')
    expect(actionBudgetProblems(host)).toEqual([])
    await act(async () => $('bug-dismiss')!.click())
    expect(props.onDismiss).toHaveBeenCalledWith(props.bug)
    expect(apiFetch).not.toHaveBeenCalled()
  })

  it('on a phone the fix leads and the prompt keeps its own row', async () => {
    onPhone = true
    await show()
    expect(main()).toEqual(['Fix it'])
    expect($('bug-copy-prompt')!.textContent).toBe('Copy the fix prompt')
    expect(actionBudgetProblems(host)).toEqual([])
  })

  it('the click reads the report once and copies the prompt the bug page has; what went wrong is said, nothing copied', async () => {
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    apiFetch.mockResolvedValueOnce({ ok: false, error: { message: 'The report could not be read.' } })
    await show()
    await act(async () => $('bug-copy-prompt')!.click())
    await vi.waitFor(() => expect($('bug-copy-prompt')!.textContent).toBe('Copy the fix prompt'))
    expect(writeText).not.toHaveBeenCalled()

    apiFetch.mockResolvedValue({ ok: true, data: { ...BUG, project_id: 'p1' } })
    await act(async () => $('bug-copy-prompt')!.click())
    await act(async () => vi.waitFor(() => expect($('bug-copy-prompt')!.textContent).toBe('Copied')))
    expect(apiFetch.mock.calls.map((c) => c[0])).toEqual([`/v1/admin/reports/${BUG.id}?seen=0`, `/v1/admin/reports/${BUG.id}?seen=0`])
    expect(writeText).toHaveBeenCalledWith(buildFixPrompt(BUG as never))
    vi.unstubAllGlobals()
  })

  // Review B1 (2026-11-30), ADR 0134: a guess is read before a fix is spent on it; the server decides.
  it('a report nobody sent asks to be read first unless the server offers Fix', async () => {
    await show({ source: 'sentry', confidence: 0.99 })
    expect(main()).toEqual(['Triage'])
    await show({ source: 'sentry', bug_state: state({ fix_offered: false, fix_offer_reason: 'No person reported this.', action: { kind: 'triage', label: 'Check the evidence' } }) })
    expect(main()).toEqual(['Check the evidence'])
    expect($('bug-triage')!.title).toBe('No person reported this.')
    await show({ source: 'sentry', confidence: 0.3, bug_state: state({}) })
    expect(main()).toEqual(['Copy the fix prompt'])
    expect(fixIt()).not.toBeNull()
    // The prompt is there also where no fix of ours may start.
    await show({ source: 'sentry', bug_state: state({ fix_offered: false }) })
    expect(main()).toEqual(['Copy the fix prompt'])
    expect(fixIt()).toBeNull()
    // Why there is no "Fix it" is said, once.
    await show({ source: 'sentry', bug_state: state({ fix_offered: false, fix_offer_reason: 'No person reported this.' }) })
    expect($('what-now-note')!.textContent).toBe('No person reported this.')
    await show({ source: 'sentry', bug_state: state({ line: 'No person reported this. Read it first.', fix_offered: false, fix_offer_reason: 'No person reported this.' }) })
    expect($('what-now-note')).toBeNull()
  })

  it('a fix waiting for review opens its pull request', async () => {
    await show({ status: 'fixing', bug_state: state({ state: 'ready_to_review', label: 'Ready to review', action: { kind: 'review_pr', label: 'Review PR #12', url: 'https://github.com/a/b/pull/12' } }) })
    expect(main()).toEqual(['Review PR #12'])
    expect($('bug-way-held')!.textContent).toBe('Written, waits for your review')
  })

  // A red "Triage →" on finished work read as an alarm (2026-10-04).
  // Home's "Tried one? Say if it works" opens the Live tab: the question stands on the bug it lands on.
  it('a fix nobody confirmed asks if it works, saves the answer and reads the list again', async () => {
    const onChanged = vi.fn()
    const asked = () => $('bug-panel-body')!.querySelectorAll('[data-testid="tried-it"] button').length
    await show({ status: 'fixed', bug_state: state({ state: 'merged', label: 'Merged' }) }, { onChanged })
    expect($('tried-it')!.textContent).toContain('Once the fix is live, try it in your app. Does it work now?')
    expect(asked()).toBe(2)
    // Closed, and nothing shows a shipped fix: no word of one.
    await show({ status: 'fixed', bug_state: state({ state: 'closed', label: 'Closed' }) }, { onChanged })
    expect($('tried-it')!.textContent).toBe('Does this still happen in your app? Your answer can reach the person who reported it.It works nowIt still happens')
    await show({ status: 'fixed', bug_state: state({ state: 'merged', label: 'Merged' }) }, { onChanged })
    apiFetch.mockResolvedValue({ ok: true, data: null })
    await vi.waitFor(() => expect($('tried-it-works')!.hasAttribute('disabled')).toBe(false), 3000)
    await act(async () => $('tried-it-works')!.click())
    expect(apiFetch).toHaveBeenCalledWith(`/v1/admin/reports/${BUG.id}?project_id=${BUG.project_id}`, { method: 'PATCH', body: JSON.stringify({ status: 'verified' }) })
    expect(onChanged).toHaveBeenCalledExactlyOnceWith(BUG.id)
    for (const over of [{ readOnly: true }, { fixGate: 'viewer' as const }]) {
      await show({ status: 'fixed' }, over)
      expect($('tried-it')).toBeNull()
    }
  })

  it('a closed bug has nothing left to press', async () => {
    for (const status of ['verified', 'resolved', 'dismissed']) {
      await show({ status })
      expect($('bug-actions')).toBeNull()
      expect($('bug-open-full')!.getAttribute('href')).toContain(`/reports/${BUG.id}`)
    }
  })

  it('tells a viewer who can, instead of a dead button', async () => {
    await show({}, { readOnly: true })
    expect($('bug-actions')).toBeNull()
    expect($('bug-read-only')!.textContent).toBe('Only an owner or member can start a fix or dismiss it.')
  })

  it("follows the bug's app role: a viewer gets the line, a member and an owner the button, nothing while it loads", async () => {
    await show({}, { fixGate: 'viewer' })
    expect($('bug-actions')).toBeNull()
    expect($('bug-read-only')!.textContent).toBe('Only an owner or member can start a fix or dismiss it.')
    await show({}, { fixGate: 'can' })
    expect($('bug-read-only')).toBeNull()
    expect(fixIt()).not.toBeNull()
    await show({}, { fixGate: 'loading' })
    expect($('bug-actions')).toBeNull()
    expect($('bug-read-only')).toBeNull()
  })
})

// Everything the list does not send: the story, the evidence, and whether an agent has anything to change.
describe('the whole report', () => {
  const READ = { stage1_classification: { action: 'They pressed Pay.', expected: 'The order is sent.', actual: 'Nothing happens.' }, console_logs: [{ level: 'error', message: 'x', stack: 'x\n    at pay (src/pay.ts:10:5)', timestamp: '' }] }
  const preview = (over: Record<string, unknown> | null, more: Record<string, unknown> = {}) => ({ report: over && { ...BUG, ...over }, loading: false, error: null, shot: { src: null, onError: () => {} }, ...more }) as unknown as Props['preview']
  const parts = () => [...host.querySelectorAll('[data-testid="bug-tale"] > div')].map((d) => [d.getAttribute('data-part'), d.querySelector('dd')!.textContent])

  it('tells what was tried, what should happen and what happened, from the first read', async () => {
    await show({}, { preview: preview(READ) })
    expect(parts()).toEqual([['tried', 'They pressed Pay.'], ['should', 'The order is sent.'], ['got', 'Nothing happens.']])
    await show({}, { preview: preview({ stage1_classification: { actual: 'Nothing happens.' } }) })
    expect(parts()).toEqual([['got', 'Nothing happens.']])
    // No first read (a check's finding): its own words stand there.
    await show({}, { preview: preview({ stage1_classification: null }) })
    expect($('bug-tale')).toBeNull()
    expect($('bug-story')!.textContent).toContain('gift card')
  })

  it('has no main button while it is read, so none turns into another; what does not depend on it is there at once', async () => {
    await show({ bug_state: state({}) }, { preview: preview(null, { loading: true }) })
    expect(main()).toEqual([])
    expect($('bug-reading')).not.toBeNull()
    expect($('bug-dismiss')).not.toBeNull()
    await show({ bug_state: state({ state: 'ready_to_review', action: { kind: 'review_pr', label: 'Review PR #12', url: 'https://github.com/a/b/pull/12' } }) }, { preview: preview(null, { loading: true }) })
    expect(main()).toEqual(['Review PR #12'])
  })

  it('with nothing for an agent to change, the evidence is the next step, and the line says why', async () => {
    await show({ source: 'sentry', bug_state: state({ line: 'Mushi Mushi sorted this report but has not diagnosed its cause. Copy the prompt.' }) }, { preview: preview({ source: 'sentry' }) })
    expect(main()).toEqual(['Check the evidence'])
    expect(fixIt()).toBeNull()
    expect($('what-now-line')!.textContent).toBe("Nothing here names a file to change, so a coding agent usually can't fix this one. If it is a setting or an outage, dismiss it.")
    Element.prototype.scrollIntoView = () => {}
    await act(async () => $('bug-check-evidence')!.click())
    expect(($('bug-evidence') as unknown as HTMLDetailsElement).open).toBe(true)
    // Who may not dismiss it is not told to.
    await show({ source: 'sentry', bug_state: state({}) }, { preview: preview({ source: 'sentry' }), fixGate: 'viewer' })
    expect($('what-now-line')!.textContent).toContain('Nothing here names a file')
    expect($('what-now-line')!.textContent).not.toMatch(/dismiss|close/i)
    await show({ bug_state: state({}) }, { preview: preview(READ) })
    expect(main()).toEqual(['Copy the fix prompt'])
  })

  // Review 2026-12-28: the older whole read won, so the foot still said to copy the prompt while the picture showed the fix.
  it('once a fix has started, the foot follows the row, not the report read before it', async () => {
    const before = state({ line: 'Mushi Mushi found the likely cause. Copy the fix prompt into your editor.' })
    await show({ bug_state: before }, { preview: preview({ ...READ, bug_state: before }) })
    expect(main()).toEqual(['Copy the fix prompt'])
    await show({ status: 'fixing', bug_state: state({ state: 'drafting', label: 'Drafting', line: 'A coding agent is writing a fix.', action: { kind: 'none', label: '' } }) }, { preview: preview({ ...READ, bug_state: before }) })
    expect($('what-now-line')!.textContent).toBe('A coding agent is writing a fix.')
    expect($('bug-copy-prompt')).toBeNull()
    expect(fixIt()).toBeNull()
    expect(main()).toEqual([])
  })

  it('says what is known about the cause, and that nobody has looked', async () => {
    const why = () => $('bug-why-word')!.parentElement!.textContent
    await show({}, { preview: preview(READ) })
    expect(why()).toContain('Not known yet')
    await show({}, { preview: preview({ ...READ, stage2_analysis: { rootCause: 'The cart rejects gift cards.', suggestedFix: 'Accept them.' } }) })
    expect(why()).toContain('Likely, not confirmed')
    expect(why()).toContain('The cart rejects gift cards.')
    expect($('bug-fold-fix')!.textContent).toContain('Accept them.')
    await show({}, { preview: preview({ ...READ, confidence: 0.4, stage2_analysis: { rootCause: 'Perhaps the cart.' } }) })
    expect(why()).toContain('Only a weak clue')
    await show({ source: 'library_modernizer' }, { preview: preview({ source: 'library_modernizer', stage1_classification: null }) })
    expect(why()).toContain('The check says why')
    await show({}, { preview: preview({ ...READ, processing_error: 'timeout' }) })
    expect(why()).toContain('could not finish')
  })

  it('a read that failed says so, and the bug keeps its next step', async () => {
    await show({ bug_state: state({}) }, { preview: preview(null, { error: 'Timed out.' }) })
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('The whole report could not be read. Timed out.')
    expect(main()).toEqual(['Copy the fix prompt'])
  })
})

// Every filled button is ink: the icon and the words say that this one starts the agent.
describe('one filled button, in ink', () => {
  it("Fix it only opens the checklist; the button there that starts the agent is ink, with its own icon", async () => {
    const props = await show()
    expect(fixIt()!.className).not.toContain('bg-danger')
    await act(async () => fixIt()!.click())
    expect(props.onDispatchFix).not.toHaveBeenCalled()
    const start = [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent?.includes('Start the fix'))!
    expect(start.className).toContain('bg-brand')
    expect(start.className).not.toContain('bg-danger')
    expect(start.querySelector('svg')).not.toBeNull()
    await act(async () => start.click())
    expect(props.onDispatchFix).toHaveBeenCalledWith(props.bug)
  })
})

describe('the Fix it checklist', () => {
  const queue = () => [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Cannot start a fix yet')

  it('a feature request cannot be queued', async () => {
    await show({ dispatch_block: 'The reporter filed this as a feature request.' })
    await act(async () => fixIt()!.click())
    expect(queue()?.disabled).toBe(true)
    expect(queue()?.title).toBe('The reporter filed this as a feature request.')
  })

  it('a bug in another app explains that, and does not show the pinned checklist', async () => {
    const preflight = { loading: false, ready: false, checks: [], failing: [{ key: 'github', ready: false, label: 'GitHub connected', hint: '', fixHref: '/connect' }], error: null, reload: () => {}, repoUrl: 'https://github.com/acme/pinned' }
    await show({}, { preflight: preflight as never, dispatchScopeNote: 'This bug is in yen-yen. Open it to start a fix for that app.' })
    await act(async () => fixIt()!.click())
    expect(document.body.querySelector('[data-testid="dispatch-block-reason"]')?.textContent).toContain('yen-yen')
    expect(document.body.textContent).not.toContain('GitHub connected')
  })
})

describe('the facts that were chips on the row', () => {
  it('says how it broke, how it is known, how sure, and who filed it', async () => {
    await show({ eb_primary: 'mis', experience: { source: 'stage2' }, known_by: 'inferred', evidence_level: 'suspected', source: 'code_audit' })
    expect($('bug-line-broke')!.textContent).toContain("Would show as: Numbers don't agree")
    expect(fact('Known by')!.textContent).toBe('Read in the code')
    expect($('bug-how-sure')!.textContent).toBe('Suspected, not proven yet')
    // A finding read in the code has three steps of its own.
    expect($('bug-sure-steps')!.dataset.steps).toBe('1 of 3')
    expect(fact('Filed by')!.textContent).toContain('Code audit')
  })

  // Owner's walkthrough, 2026-11-17: alarms and setup tasks read as user bugs.
  it('names the source with its own shape', async () => {
    const source = () => fact('Filed by')!.querySelector<HTMLElement>('[data-testid="report-source-tag"]')!
    await show()
    expect(source().textContent).toBe('●User report')
    await show({ source: 'cloudwatch' })
    expect(source().textContent).toBe('▲Alarm')
    await show({ metadata_source: 'admin_test_report' })
    expect(source().dataset.sourceKind).toBe('test')
  })

  it('says what the question mark after a severity means, on a tap', async () => {
    await show({ known_by: 'inferred', evidence_level: 'suspected', severity: 'high' })
    const mark = $('severity-unchecked')!
    expect(mark.tagName).toBe('BUTTON')
    await act(async () => mark.click())
    expect(document.querySelector('[role="tooltip"]')!.textContent).toContain('Not sure yet')
  })

  it('names the app only in All apps, and leaves out what it does not know', async () => {
    await show()
    expect(fact('App')).toBeNull()
    expect(fact('Known by')).toBeNull()
    expect(fact('Reached')).toBeNull()
    await show({ unique_users: 4, dedup_count: 6 }, { showApp: true })
    expect(fact('App')!.textContent).toBe('yen-yen')
    expect(fact('Reached')!.textContent).toBe('4 people, in 6 reports')
    await show({ unique_users: 0, dedup_count: 3 })
    expect(fact('Reached')).toBeNull()
    expect(fact('Reports')!.textContent).toBe('3')
  })

  // Live walk 2026-12-05: "+1 similar" opens the group in the same list, keeping the other filters.
  it('"+1 similar" opens and closes the group', async () => {
    const href = () => new URL(fact('Repeats')!.querySelector('a')!.getAttribute('href')!, 'https://x.test').searchParams
    await show({}, { group: { key: 'g-1', count: 2, apps: 1, expanded: false } }, '/reports?status=all')
    expect(fact('Repeats')!.textContent).toBe('+1 similar')
    expect([href().get('expand'), href().get('status')]).toEqual(['g-1', 'all'])
    await show({}, { group: { key: 'g-1', count: 2, apps: 1, expanded: true } }, '/reports?expand=g-1,g-2')
    // MemoryRouter keeps its first address, so the closing link is read from a fresh one below.
    expect(fact('Repeats')!.querySelector('a')!.getAttribute('aria-expanded')).toBe('true')
  })

  it('tells the story the title leaves out, once', async () => {
    await show()
    expect($('bug-story')!.textContent).toContain('gift card')
    await show({ title: null, summary: 'Pay button dead', description: 'Pay button dead' })
    expect($('bug-story')).toBeNull()
  })

  it('keeps the paragraphs of a long story apart', async () => {
    await show({ title: 'Function open to everyone', summary: null, description: 'Anyone signed in can call it.\n\nHow to fix: take the right away in a migration.' })
    expect([...$('bug-story')!.querySelectorAll('p')].map((p) => p.textContent)).toEqual(['Anyone signed in can call it.', 'How to fix: take the right away in a migration.'])
  })
})
