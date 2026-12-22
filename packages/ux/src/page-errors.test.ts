// SPDX-License-Identifier: MIT
import { EventEmitter } from 'node:events'
import type { Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import { collectPageErrors, errorTexts } from './scorecard.js'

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

describe('errorTexts', () => {
  it('keeps each different error once, without the query string a token hides in', () => {
    expect(
      errorTexts([
        "WebSocket connection to 'wss://live.example.com/socket?token=abc123' failed",
        "WebSocket connection to 'wss://live.example.com/socket?token=def456' failed",
        'GET https://api.example.com/me#access_token=zzz 401',
        '  ',
        'x'.repeat(400),
      ]),
    ).toEqual(["WebSocket connection to 'wss://live.example.com/socket' failed", 'GET https://api.example.com/me 401', 'x'.repeat(200)])
    expect(errorTexts(Array.from({ length: 50 }, (_, i) => `error ${i}`))).toHaveLength(20)
  })
})
