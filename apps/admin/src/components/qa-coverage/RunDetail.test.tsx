/**
 * @vitest-environment jsdom
 *
 * A QA run shows only evidence that has a file behind it. An older server may still send rows with
 * no file; the console must not print their made-up path as if it were the evidence.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const data = vi.hoisted(() => ({ evidence: [] as unknown[] }))
vi.mock('../ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: () => ({ data: { evidence: data.evidence }, loading: false, error: null, reload: vi.fn(), isValidating: false, lastFetchedAt: null }),
}))
import { RunDetail } from './RunDetail'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const run = { id: 'r1', status: 'passed', provider: 'firecrawl_actions', started_at: '2026-12-07T00:00:00Z', finished_at: '2026-12-07T00:00:05Z', latency_ms: 5000, summary: 'ok', error_message: null, assertion_failures: [], provider_session_url: null }
const row = (over: Record<string, unknown>) => ({ id: 'e', kind: 'screenshot', storage_path: 'qa-evidence/s1/r1/firecrawl.png', mime: 'image/png', step_label: 'firecrawl', captured_at: '2026-12-07T00:00:00Z', signed_url: null, ...over })

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const show = (over: object = {}) => act(async () => root.render(createElement(RunDetail, { run: { ...run, ...over } as never, projectId: 'p1', storyId: 's1' })))

describe('RunDetail evidence', () => {
  it('calls a run that never started not run, and one that broke failed', async () => {
    const over = { summary: 'Not run: this app has no Firecrawl key.', error_message: 'firecrawl_key_missing' }
    await show({ ...over, status: 'skipped' })
    expect(document.body.textContent).toContain('no Firecrawl key')
    expect(document.body.textContent).not.toMatch(/Run failed|firecrawl_key_missing/)
    await show({ ...over, status: 'error' })
    expect(document.body.textContent).toContain('Run failed')
  })

  it('prints no stored path and says nothing was captured when no row has a file', async () => {
    data.evidence = [row({ id: 'a' }), row({ id: 'b', kind: 'dom', storage_path: 'qa-evidence/s1/r1/dom.md', mime: 'text/markdown' })]
    await show()
    expect(host.textContent).not.toContain('qa-evidence/')
    expect(host.textContent).not.toMatch(/Evidence \(/)
    expect(host.textContent).toContain('No evidence captured for this run.')
  })

  it('shows a screenshot that has a file, and counts only the files there are', async () => {
    data.evidence = [row({ id: 'a' }), row({ id: 'c', signed_url: 'https://files.example/a.png?token=t' }), row({ id: 'd', kind: 'console' }), row({ id: 'e', kind: 'console', signed_url: 'https://files.example/c.txt?token=t' })]
    await show()
    expect(host.querySelectorAll('img')).toHaveLength(1)
    expect(host.textContent).toContain('Other evidence (1)')
    expect(host.textContent).not.toContain('No evidence captured')
    expect(host.textContent).not.toContain('qa-evidence/')
  })
})
