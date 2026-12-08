/**
 * @vitest-environment jsdom
 *
 * Where the listed bugs came from is one stacked bar (owner 2026-12-08: "text wall"), people first.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BugSourceBar, bugSourceSegments } from './BugSourceBar'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('bugSourceSegments', () => {
  it('leads with people, folds backlog into checks, and adds alarms and test only when present', () => {
    expect(bugSourceSegments({ user: 6, sentry: 1, check: 30, backlog: 10 }).map((s) => [s.key, s.value])).toEqual([
      ['user', 6],
      ['sentry', 1],
      ['check', 40],
    ])
    expect(bugSourceSegments({ user: 1, alarm: 2, task: 1, test: 3 }).map((s) => s.key)).toEqual(['user', 'sentry', 'check', 'other', 'test'])
  })
})

describe('BugSourceBar', () => {
  let root: Root
  let host: HTMLDivElement
  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('draws the split with one spoken summary, and nothing before the counts load or with no bugs', () => {
    act(() => root.render(<BugSourceBar bySourceKind={{ user: 6, sentry: 1, check: 40 }} />))
    const bar = host.querySelector('[data-testid="stacked-share-bar"]')!
    expect(bar.getAttribute('aria-label')).toBe('Where the listed bugs came from: People 6, Sentry 1, Checks and backlog 40')
    act(() => root.render(<BugSourceBar bySourceKind={undefined} />))
    expect(host.querySelector('[data-testid="bug-source-bar"]')).toBeNull()
    act(() => root.render(<BugSourceBar bySourceKind={{}} />))
    expect(host.querySelector('[data-testid="bug-source-bar"]')).toBeNull()
  })
})
