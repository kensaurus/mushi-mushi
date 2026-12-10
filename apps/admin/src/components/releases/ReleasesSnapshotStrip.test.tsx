/**
 * @vitest-environment jsdom
 */

/**
 * Releases showed "116 fixed bugs ready to ship" in a banner with its own
 * "Generate draft" button, over a status line that counted the same 116, next
 * to "+ Draft" and a "New draft" tab (2026-10-28). The status line now says
 * it, and the banner steps aside.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ReleasesSnapshotStrip, releasesFirstStep } from './ReleasesSnapshotStrip'
import { EMPTY_RELEASES_STATS, type ReleasesStats } from './ReleasesStatsTypes'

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

async function render(stats: ReleasesStats) {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(ReleasesSnapshotStrip, { stats, statsFetchedAt: null })))
  })
}

const shipped: ReleasesStats = { ...EMPTY_RELEASES_STATS, totalReleases: 3, publishedCount: 3 }

describe('ReleasesSnapshotStrip', () => {
  it('says how many fixed bugs are not in release notes yet', async () => {
    await render({ ...shipped, fixedReportsCount: 116, topPriority: 'ready_to_draft' })
    expect(container.textContent).toContain('3 releases published; some fixed bugs are not in release notes yet.')
  })

  it('keeps the plain sentence when nothing waits', async () => {
    await render({ ...shipped, topPriority: 'healthy' })
    expect(container.textContent).toContain('3 releases published.')
  })
})

describe('releasesFirstStep', () => {
  it('is the one empty state only while every number is zero', () => {
    expect(releasesFirstStep(EMPTY_RELEASES_STATS)).toBe(true)
    expect(releasesFirstStep({ ...EMPTY_RELEASES_STATS, fixedReportsCount: 2 })).toBe(false)
    expect(releasesFirstStep(shipped)).toBe(false)
  })
})

// Lead's walk 2026-12-10 (mushi-mushi): "Your app is at 0.1.787" was a bug report five days old while
// commit 13856c5 was live. What is live is the deploy timeline's (DeployTimeline); this status line is
// about release notes only and never names a version.
describe('the release-notes status line never says what version the app is at', () => {
  it('leaves a version a report carried out of its sentence', async () => {
    await render({ ...shipped, topPriority: 'healthy', appVersionSeen: { version: '0.1.787', at: '2026-12-05T00:00:00Z', seenIn: 'report' } })
    expect(container.textContent).toContain('3 releases published.')
    expect(container.textContent).not.toMatch(/Your app is at|0\.1\.787/)
  })
})
