/**
 * @vitest-environment jsdom
 *
 * Audit log status: one sentence on the last 24 hours and three numbers that
 * open the filtered log. The "Actor mix 18/0/0" ratio is gone.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AuditSnapshotStrip, auditSentence } from './AuditSnapshotStrip'
import { EMPTY_AUDIT_STATS, type AuditStats } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const stats = (over: Partial<AuditStats>): AuditStats => ({ ...EMPTY_AUDIT_STATS, auditLogEntitlement: true, ...over })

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

describe('auditSentence', () => {
  it('names the latest change instead of repeating the numbers', () => {
    const s = auditSentence(stats({ events24h: 18, humanCount24h: 18, totalEvents: 65, latestAction: 'settings.updated', latestActorEmail: 'kenji@example.com' }))
    expect(s).toBe('Latest: Settings updated by kenji@example.com.')
    expect(s).not.toMatch(/18/)
    expect(auditSentence(stats({ events24h: 3, failCount24h: 1, totalEvents: 3 }))).toBe('Failed actions in the last 24 hours need a look.')
  })
  it('covers a quiet day and an empty log', () => {
    expect(auditSentence(stats({ totalEvents: 4 }))).toBe('No changes in the last 24 hours.')
    expect(auditSentence(stats({ totalEvents: 4, latestAction: 'api_key.created' }))).toBe(
      'No changes in the last 24 hours. Latest: API key created by Mushi Mushi.',
    )
    // The table's actor label wins, so the sentence and the row name the same person (2026-11-19).
    expect(auditSentence(stats({ totalEvents: 4, latestAction: 'api_key.created' }), 'Test')).toBe(
      'No changes in the last 24 hours. Latest: API key created by Test.',
    )
    expect(auditSentence(stats({}))).toMatch(/^Nothing recorded yet/)
  })
  it('never says a plan stops the log: every plan keeps it (ADR 0090)', () => {
    const s = auditSentence(stats({ auditLogEntitlement: false, planDisplayName: 'Hobby', totalEvents: 4 }))
    expect(s).not.toMatch(/plan|aren't being recorded/)
    expect(s).toBe('No changes in the last 24 hours.')
  })
})

describe('AuditSnapshotStrip', () => {
  it('shows two linked 24h numbers; the all-time total lives on the Log tab only', () => {
    act(() => {
      root.render(
        createElement(MemoryRouter, null, createElement(AuditSnapshotStrip, { stats: stats({ events24h: 18, humanCount24h: 18, totalEvents: 65, failCount24h: 2 }), statsFetchedAt: null })),
      )
    })
    const labels = Array.from(host.querySelectorAll('dt')).map((d) => d.textContent)
    expect(labels).toEqual(['Changes, last 24 hours', 'Failures, last 24 hours'])
    expect(host.textContent).not.toContain('18/0/0')
    expect(host.textContent).not.toContain('65')
    expect(host.querySelectorAll('dt + dd a')).toHaveLength(2)
    // 2026-12-25: who made them is one bar under the number, and each part opens its own list.
    expect(host.querySelectorAll('[data-segment]')).toHaveLength(1)
    expect([...host.querySelectorAll('li a')].map((a) => a.textContent)).toEqual(['by people', 'by agents', 'by jobs and webhooks'])
  })
})
