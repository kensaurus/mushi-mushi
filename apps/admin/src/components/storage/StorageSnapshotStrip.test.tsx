/**
 * @vitest-environment jsdom
 *
 * Round-3 sweep (2026-11-19): the built-in storage is one line, not a chip, a sentence and two empty tiles
 * saying it four ways. The numbers are on the app's row.
 */

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { StorageSnapshotStrip } from './StorageSnapshotStrip'
import type { StorageStats } from './types'

function html(stats: Partial<StorageStats>, mayConfigure = true): string {
  return renderToStaticMarkup(
    createElement(MemoryRouter, null,
      createElement(StorageSnapshotStrip, {
        stats: { projectId: 'p1', projectName: 'Shop', activeProjectConfigured: false, activeProjectObjects: 12, activeProjectLastWrite: null, ...stats } as StorageStats,
        onOpenSettings: () => {},
        onHealthCheck: () => {},
        mayConfigure,
      }),
    ),
  )
}

describe('StorageSnapshotStrip', () => {
  it('says built-in in one line, and offers a bucket only to who may set one', () => {
    expect(html({})).toContain('Shop stores screenshots in Mushi Mushi')
    expect(html({})).toContain('Use your own bucket')
    expect(html({}, false)).not.toContain('Use your own bucket')
    expect(html({})).not.toContain('Screenshots</')
  })

  it('a saved bucket nobody has checked: check it', () => {
    expect(html({ activeProjectConfigured: true, activeProjectProvider: 'r2', activeProjectHealthStatus: 'unknown' })).toContain('Check bucket')
  })
})
