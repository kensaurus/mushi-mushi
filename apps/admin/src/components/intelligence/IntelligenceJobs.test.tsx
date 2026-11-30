/**
 * @vitest-environment jsdom
 */

/**
 * Outside review §4.11 (ADR 0075 batch 2): weekly insights led with a red raw
 * JSON error from a job six months old. The failure note now follows the
 * server's one state (topPriority 'job_failed', which a newer digest clears)
 * and says one plain sentence; the raw error sits behind "Show the error".
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LastFailureNote } from './IntelligenceJobs'
import type { IntelligenceJob } from './types'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const RAW = '{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}'
const failed: IntelligenceJob = {
  id: 'job-1',
  project_id: 'p1',
  status: 'failed',
  trigger: 'manual',
  report_id: null,
  error: RAW,
  created_at: '2026-05-19T08:31:48Z',
  started_at: '2026-05-19T08:31:48Z',
  finished_at: '2026-05-19T08:31:50Z',
}

function render(sentence: string | null) {
  act(() => root.render(createElement(MemoryRouter, null, createElement(LastFailureNote, { jobs: [failed], sentence }))))
}

describe('LastFailureNote', () => {
  it('says nothing when the server says the failure is not current (a digest landed since)', () => {
    render(null)
    expect(container.textContent).toBe('')
  })

  it('leads with the plain sentence and keeps the raw error behind a click', () => {
    render('The last weekly summary failed: the AI provider did not accept the key. Check your AI key in Settings, then try again.')
    const lead = container.querySelector('p')
    expect(lead?.textContent).toContain('did not accept the key')
    expect(lead?.textContent).not.toContain('{')
    expect(container.querySelector('details code')?.textContent).toBe(RAW)
  })
})
