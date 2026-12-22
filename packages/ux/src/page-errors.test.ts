// SPDX-License-Identifier: MIT
import { EventEmitter } from 'node:events'
import type { Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import { collectPageErrors } from './scorecard.js'

const said = (type: string, text: string) => ({ type: () => type, text: () => text })

describe('collectPageErrors', () => {
  it('counts what the page did wrong, not what the sandbox refused', () => {
    const page = new EventEmitter()
    const errors = collectPageErrors(page as unknown as Page)
    // What Chromium prints when the sandbox proxy answers 403 to a CONNECT, and when the guard aborts.
    page.emit('console', said('error', 'Failed to load resource: net::ERR_TUNNEL_CONNECTION_FAILED'))
    page.emit('console', said('error', 'Failed to load resource: net::ERR_BLOCKED_BY_CLIENT'))
    page.emit('console', said('warning', 'a warning'))
    expect(errors).toEqual([])

    page.emit('console', said('error', 'Failed to load resource: the server responded with a status of 404 (Not Found)'))
    page.emit('console', said('error', 'Failed to load resource: net::ERR_CONNECTION_REFUSED'))
    page.emit('pageerror', new Error('Hydration failed'))
    expect(errors).toHaveLength(3)
    expect(errors[2]).toBe('Hydration failed')
  })
})
