/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/code-health/LargeFiles.test.tsx
 * PURPOSE: The large files as bars against the budget, longest first, each opening to how to split it; and
 *          the sentence Code size leads with.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn() }))

import type { GodFileFinding } from './codeSizes'
import { LargeFiles } from './LargeFiles'
import { codeSizeStatus, newestSizeAt, withDataAge } from '../../pages/CodeHealthPage'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const file = (id: string, severity: GodFileFinding['severity'], line: number | null, over: Partial<GodFileFinding> = {}): GodFileFinding => ({ id, rule_id: 'god-file', severity, file_path: `app/screens/${id}.tsx`, line, message: 'Too long.', suggested_fix: null, ...over })
const show = (files: GodFileFinding[], openId: string | null = null, onOpen: (id: string | null) => void = () => {}) => act(() => root.render(createElement(LargeFiles, { files, openId, onOpen })))
const names = () => [...host.querySelectorAll('li summary')].map((r) => /^(\w+)\./.exec(r.textContent!)![1])

describe('LargeFiles', () => {
  it('draws one bar per file, longest first, red past the budget and plain under it', () => {
    show([file('Settings', 'warn', 1800), file('Chat', 'error', 4000), file('Feed', 'error', 2000)])
    expect(names()).toEqual(['Chat', 'Feed', 'Settings'])
    const bars = [...host.querySelectorAll<HTMLElement>('li summary [style*="width"]')]
    expect(bars.map((b) => b.style.width)).toEqual(['100%', '50%', '45%'])
    expect(bars.map((b) => /bg-(danger|fg-muted|warn)/.exec(b.className)![1])).toEqual(['danger', 'danger', 'fg-muted'])
    // One budget line, at the same place in every row.
    expect(new Set([...host.querySelectorAll<HTMLElement>('li summary .border-dashed')].map((l) => l.style.left))).toEqual(new Set(['50%']))
    expect(host.textContent).toContain('Budget: 2,000 lines')
  })

  it('a finding without a length has no bar and says so', () => {
    show([file('Odd', 'info', null)])
    expect(host.querySelector('li summary [style*="width"]')).toBeNull()
    expect(host.querySelector('li')!.textContent).toContain('Not counted')
  })

  it('a click asks to open that file, and to close it when it is open', () => {
    const onOpen = vi.fn()
    show([file('Chat', 'error', 4000)], null, onOpen)
    act(() => host.querySelector('summary')!.click())
    expect(onOpen).toHaveBeenLastCalledWith('Chat')
    show([file('Chat', 'error', 4000)], 'Chat', onOpen)
    act(() => host.querySelector('summary')!.click())
    expect(onOpen).toHaveBeenLastCalledWith(null)
  })

  it('copies a prompt with the file, its length and how to split it', async () => {
    const writeText = vi.fn(async (_: string) => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    show([file('Chat', 'error', 4000, { suggested_fix: { hint: 'Move the composer out.' } })], 'Chat')
    await act(async () => host.querySelector<HTMLElement>('[data-testid="copy-split-prompt"]')!.click())
    vi.unstubAllGlobals()
    expect(writeText.mock.calls[0]![0]).toMatch(/^app\/screens\/Chat\.tsx has 4,000 lines; the budget is 2,000\. Move the composer out\./)
  })

  it('shows twelve files, and the rest on request', () => {
    show(Array.from({ length: 14 }, (_, i) => file(`f${i}`, 'error', 2000 + i)))
    expect(host.querySelectorAll('li')).toHaveLength(12)
    act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show all 14 files')!.click())
    expect(host.querySelectorAll('li')).toHaveLength(14)
  })

  it('says so when no file is over its budget', () => {
    show([])
    expect(host.textContent).toBe('No file is over its budget in the latest push.')
  })
})

describe('codeSizeStatus', () => {
  it('leads with files over budget and names the largest', () => {
    expect(codeSizeStatus({ error_count: 6, warn_count: 2, max_loc: 4120, latest_bundle_kb: 312.44 })).toEqual({
      tone: 'danger',
      sentence:
        '6 files are over 2,000 lines. Splitting the largest one helps most. The largest has 4,120 lines. Your latest bundle is 312.4 KB gzipped.',
    })
  })

  it('names the bundle whose chart ends on that size', () => {
    const summary = { error_count: 0, warn_count: 0, max_loc: 900, latest_bundle_kb: 331.4 }
    const point = (value: number) => ({ ts: '2026-12-25T00:00:00Z', value, dimension: null })
    expect(codeSizeStatus(summary, [{ label: 'iOS bundle', points: [point(441)] }, { label: 'Web bundle', points: [point(320), point(331.4)] }]).sentence).toContain('The web bundle is 331.4 KB gzipped.')
  })

  it('is green only when every file is under budget', () => {
    expect(codeSizeStatus({ error_count: 0, warn_count: 0, max_loc: 900, latest_bundle_kb: null }).tone).toBe('ok')
    expect(codeSizeStatus({ error_count: 0, warn_count: 1, max_loc: 1900, latest_bundle_kb: null }).tone).toBe('warn')
  })
})

describe('how old the sizes are', () => {
  const now = new Date('2026-12-24T12:00:00Z')
  const point = (ts: string) => ({ ts, value: 1, dimension: null })
  const trends = { web: [point('2026-07-16T12:00:00Z')], mobile: { ios: [point('2026-07-10T12:00:00Z')] }, godFileCounts: {}, maxFileLoc: {} }
  const fine = codeSizeStatus({ error_count: 0, warn_count: 0, max_loc: 900, latest_bundle_kb: null })

  it('takes the newest run or point, and leaves the weekly lives-with counts out', () => {
    expect(newestSizeAt({ latestRunAt: '2026-07-01T12:00:00Z', trends })).toBe('2026-07-16T12:00:00Z')
    expect(newestSizeAt({ latestRunAt: '2026-08-01T12:00:00Z', trends })).toBe('2026-08-01T12:00:00Z')
    // Older than the charts reach: the server still names the date.
    expect(newestSizeAt({ latestRunAt: null, latestSizeAt: '2026-06-01T12:00:00Z', trends: { web: [], mobile: {}, godFileCounts: {}, maxFileLoc: {} } })).toBe('2026-06-01T12:00:00Z')
    expect(newestSizeAt({ latestRunAt: null, trends: { web: [], mobile: {}, godFileCounts: {}, maxFileLoc: {}, unknownKnowns: { todo: [point('2026-12-20T12:00:00Z')] } } })).toBeNull()
  })

  it('says so when they are older than 30 days, and is not green then', () => {
    const old = withDataAge(fine, '2026-07-16T12:00:00Z', now)
    expect(old.tone).toBe('warn')
    expect(old.sentence).toBe('These sizes are from 16 Jul, more than 30 days ago. Your CI has sent nothing newer. At that time: Every file is under the 2,000-line budget.')
    expect(withDataAge({ ...fine, tone: 'danger' }, '2026-07-16T12:00:00Z', now).tone).toBe('danger')
  })

  it('leaves the sentence alone up to 30 days', () => {
    expect(withDataAge(fine, '2026-11-24T12:00:00Z', now)).toEqual(fine)
    expect(withDataAge(fine, null, now)).toEqual(fine)
  })
})
