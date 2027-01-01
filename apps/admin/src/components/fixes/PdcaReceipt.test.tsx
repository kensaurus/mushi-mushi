/**
 * FILE: apps/admin/src/components/fixes/PdcaReceipt.test.tsx
 * PURPOSE: The Do step of a fix says an agent works on it only while one does:
 *          a run that failed or was cancelled keeps its branch.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { PdcaReceipt } from './PdcaReceipt'
import type { FixAttempt } from './types'

const html = (over: Partial<FixAttempt>) => {
  const fix = { id: 'f1', report_id: 'r1', agent: 'cursor_cloud', branch: 'fix/one', pr_url: null, ...over } as FixAttempt
  return renderToStaticMarkup(<MemoryRouter><PdcaReceipt fix={fix} /></MemoryRouter>)
}

describe('the Do step of a fix with a branch and no pull request', () => {
  it('has an agent working while the run goes on', () => {
    expect(html({ status: 'running' })).toContain('Branch fix/one created — agent working')
  })

  it('says what stopped it once the run failed', () => {
    const out = html({ status: 'failed', error: 'The tests never started.' })
    expect(out).toContain('Agent did not finish — The tests never started.')
    expect(out).not.toContain('agent working')
    expect(out).not.toContain('In flight')
  })

  it('says it was cancelled', () => {
    const out = html({ status: 'cancelled', check_run_conclusion: 'success' })
    expect(out).toContain('Cancelled before a pull request opened')
    expect(out).toContain('Nothing to merge')
    expect(out).not.toContain('awaiting merge')
    expect(out).not.toContain('agent working')
    expect(out).not.toContain('In flight')
  })
})
