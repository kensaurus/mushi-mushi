/**
 * Bug guards on the Fixes page and the report page (ADR 0129): the "X of Y" line, lax and
 * removed guards, the policy that needs a reason, and the report line's "Feature removed".
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { guardLine, guardsHeadline, type GuardRow, type GuardsResponse } from '../../lib/bugGuards'

const pageData = vi.hoisted(() => ({ value: null as unknown, reload: vi.fn() }))
const mutate = vi.hoisted(() => vi.fn())
vi.mock('../../lib/usePageData', () => ({ usePageData: () => ({ data: pageData.value, reload: pageData.reload, loading: false, error: null }) }))
vi.mock('../../lib/supabase', () => ({ apiFetchMutate: mutate, apiFetch: vi.fn() }))

import { BugGuardsTile } from './BugGuardsTile'
import { BugGuardLine } from '../report-detail/BugGuardLine'

const P = '3000000c-0000-4000-8000-000000000000'
const row = (over: Partial<GuardRow> = {}): GuardRow => ({
  id: 'g1', reportId: 'r1', reportTitle: 'Draft lost when the sheet closes', repo: 'acme/web', testPath: 'src/draft.test.ts',
  state: 'active', reasonChecked: true, source: 'ci_verify', proofHeadSha: 'bbbbbbb2c', retiredReason: null, retiredAt: null, laxAt: null, createdAt: '2026-12-01T00:00:00Z', ...over,
})
const summary = (over: Partial<GuardsResponse> = {}): GuardsResponse => ({
  projectId: P,
  coverage: { shipped: 5, guarded: 3, byAssertion: 2, exitCodeOnly: 1, unguarded: 2, lax: 1, retired: 1 },
  lax: [row({ id: 'g2', state: 'lax_suspect' })],
  removed: [row({ id: 'g3', state: 'retired', retiredReason: 'Feature removed: old checkout' })],
  days: 90,
  policy: 'warn',
  ...over,
})

beforeEach(() => {
  mutate.mockReset()
  pageData.reload.mockReset()
})

describe('words', () => {
  it('headline and report line', () => {
    expect(guardsHeadline(summary().coverage, 90)).toBe('3 of 5 fixed bugs in 90 days are guarded by a test.')
    expect(guardsHeadline({ ...summary().coverage, shipped: 0, guarded: 0 }, 90)).toContain('No fix shipped')
    expect(guardLine(row())).toBe('Guarded by src/draft.test.ts, proven by an assertion on bbbbbbb.')
    expect(guardLine(row({ state: 'lax_suspect', reasonChecked: false }))).toContain('looks too lax')
    expect(guardLine(row({ state: 'retired', retiredReason: 'gone' }))).toBe('Was guarded by src/draft.test.ts. Removed: gone.')
  })
})

describe('BugGuardsTile', () => {
  it('shows X of Y, the breakdown, lax and removed guards', () => {
    pageData.value = summary()
    render(<BugGuardsTile projectId={P} />)
    expect(screen.getByText('3 of 5 fixed bugs in 90 days are guarded by a test.')).toBeTruthy()
    expect(screen.getByText(/2 proven by an assertion · 1 by exit code only · 2 with no test/)).toBeTruthy()
    expect(screen.getByText(/1 guard looks too lax/)).toBeTruthy()
    expect(screen.getByText(/Feature removed: old checkout/)).toBeTruthy()
  })

  it('a policy change needs a reason before Save is offered', async () => {
    pageData.value = summary()
    mutate.mockResolvedValue({ ok: true, data: {} })
    render(<BugGuardsTile projectId={P} />)
    fireEvent.change(screen.getByLabelText('A fix without a guard'), { target: { value: 'require' } })
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Why you change it'), { target: { value: 'every fix needs a test' } })
    fireEvent.click(save)
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1))
    expect(mutate.mock.calls[0]![0]).toBe(`/v1/admin/projects/${P}/guards/policy`)
    expect(JSON.parse(String(mutate.mock.calls[0]![1].body))).toEqual({ policy: 'require', reason: 'every fix needs a test' })
  })

  it('renders nothing without data', () => {
    pageData.value = null
    const { container } = render(<BugGuardsTile projectId={P} />)
    expect(container.textContent).toBe('')
  })
})

describe('BugGuardLine', () => {
  it('"Feature removed" asks what was removed, then retires with featureRemoved', async () => {
    pageData.value = { guards: [row()] }
    mutate.mockResolvedValue({ ok: true, data: {} })
    render(<BugGuardLine projectId={P} reportId="r1" />)
    expect(screen.getByText('Guarded by src/draft.test.ts, proven by an assertion on bbbbbbb.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Feature removed' }))
    fireEvent.change(screen.getByLabelText('What was removed'), { target: { value: 'the old sheet' } })
    fireEvent.click(screen.getByRole('button', { name: 'Remove the guard' }))
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1))
    expect(mutate.mock.calls[0]![0]).toBe(`/v1/admin/projects/${P}/guards/g1/retire`)
    expect(JSON.parse(String(mutate.mock.calls[0]![1].body))).toEqual({ reason: 'the old sheet', featureRemoved: true })
  })

  it('shows nothing for a report with no guard', () => {
    pageData.value = { guards: [] }
    const { container } = render(<BugGuardLine projectId={P} reportId="r1" />)
    expect(container.textContent).toBe('')
  })
})
