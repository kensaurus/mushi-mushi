/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/FixGitGraph.test.tsx
 * PURPOSE: Report ea4e16cd: the CLA check read "CI skipped" in the timeline
 *          while the graph node's accessible name said "status: fail". The
 *          node's name and the visible row both name the check's conclusion.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FixGitGraph, type FixTimelineEvent } from './FixGitGraph'

const CLA_SKIPPED: FixTimelineEvent = {
  kind: 'ci_resolved',
  at: '2026-10-02T01:56:24Z',
  label: 'CI skipped',
  detail: 'CLA',
  status: 'ok',
}

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function render(events: FixTimelineEvent[]) {
  act(() => root.render(createElement(FixGitGraph, { events, branchName: 'mushi/fix' })))
}

describe('FixGitGraph accessible names', () => {
  it('names a skipped check as skipped on the node and in the row', () => {
    render([CLA_SKIPPED])
    const node = container.querySelector('svg [role="button"]')!
    const name = node.getAttribute('aria-label') ?? ''
    expect(name).toContain('CI skipped')
    expect(name).toContain('CLA')
    expect(name).not.toMatch(/fail|status: ok/)
    const row = container.querySelector('li[title]')!
    expect(row.textContent).toContain('CI skipped')
    expect(row.getAttribute('title')).toBe(name)
  })

  it('still states the status of non-CI events', () => {
    render([{ kind: 'dispatched', at: '2026-10-02T01:40:00Z', label: 'Fix started', status: 'pending' }])
    expect(container.querySelector('svg [role="button"]')?.getAttribute('aria-label')).toContain('status: pending')
  })
})
