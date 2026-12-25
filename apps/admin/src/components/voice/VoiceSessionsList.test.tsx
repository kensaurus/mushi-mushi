/**
 * @vitest-environment jsdom
 *
 * The empty list is plain lines in its section, not a dashed box inside the
 * card (fresh-eyes 2026-11-18).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { VoiceSessionsList } from './VoiceSessionsList'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('VoiceSessionsList', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('says there are no requests yet without a box in the card', () => {
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(VoiceSessionsList, { sessions: [], onConfirm: () => {}, onCancel: () => {}, pendingId: null, intakeEnabled: false }),
        ),
      )
    })
    const empty = host.querySelector('[data-testid="voice-sessions-empty"]')!
    expect(empty.textContent).toContain('No voice requests yet.')
    // The page's "Voice intake is off" banner says it; the list does not repeat it (round-2 review).
    expect(empty.textContent).not.toContain('Turn on voice intake first.')
    expect(host.querySelector('.border-dashed')).toBeNull()
  })

  it('names a refused request by what was asked, with where it came from and why nothing happened', () => {
    const sessions = [{ id: 's1', status: 'refused', source: 'telegram', action: 'unknown', summary: null, transcript: 'Delete all the users' }]
    act(() => root.render(createElement(MemoryRouter, null, createElement(VoiceSessionsList, { sessions, onConfirm: () => {}, onCancel: () => {}, pendingId: null, intakeEnabled: true }))))
    const row = host.querySelector('[data-testid="voice-sessions"] li')!
    expect(row.querySelector('p')?.textContent).toBe('Delete all the users')
    expect(row.textContent).toContain('Telegram')
    expect(row.querySelector('svg')).not.toBeNull()
    expect(row.textContent).not.toContain('Could not tell what to do')
    expect(row.textContent).toContain('never merges, deploys, deletes')
  })

  it('says why a request was refused or failed in the words of the server', () => {
    const refused = 'Voice requests never merge, deploy or delete, and never touch production or secrets.'
    const failed = 'No speech was heard in the recording.'
    const sessions = [
      { id: 's1', status: 'refused', source: 'telegram', transcript: 'Delete all the users', reason: refused },
      { id: 's2', status: 'failed', source: 'slack', summary: null, transcript: null, action: null, reason: failed },
      { id: 's3', status: 'created', source: 'slack', transcript: 'The cart is empty', reason: null },
    ]
    act(() => root.render(createElement(MemoryRouter, null, createElement(VoiceSessionsList, { sessions, onConfirm: () => {}, onCancel: () => {}, pendingId: null, intakeEnabled: true }))))
    const rows = [...host.querySelectorAll('[data-testid="voice-sessions"] li')].map((li) => li.textContent)
    expect(rows[0]).toContain(refused)
    expect(rows[0]).not.toContain('Do that in the console')
    expect(rows[1]).toContain(failed)
    // Nothing was heard, so there are no words of theirs to name it by: a name, not a dash.
    expect(rows[1]).toContain('Voice request')
    expect(rows[2]).not.toContain('null')
  })
})
