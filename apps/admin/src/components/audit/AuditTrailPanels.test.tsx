/**
 * @vitest-environment jsdom
 *
 * Activity log (ADR 0090): the chain check line, the MCP caption and what a
 * member sees instead of the log.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const pageData = vi.hoisted(() => ({ byPath: new Map<string, unknown>() }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    const key = [...pageData.byPath.keys()].find((k) => path?.startsWith(k))
    return { data: key ? pageData.byPath.get(key) : null, loading: false, error: null, errorCode: null, reload: () => {} }
  },
}))

import { AUDIT_ADMIN_ONLY_MESSAGE, AuditAdminOnly, AuditIntegrityBadge, integrityLine, mcpCallsCaption } from './AuditTrailPanels'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  pageData.byPath.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('integrityLine', () => {
  it('says the log is intact since the chain started', () => {
    const line = integrityLine({ projectId: 'p', status: 'intact', since: '2026-12-02T03:00:00Z', rowsChecked: 1200, headHash: 'abcdef0123456789' })
    expect(line?.tone).toBe('ok')
    expect(line?.text).toMatch(/^Audit log intact since /)
    expect(line?.detail).toContain('1,200')
    expect(line?.detail).toContain('abcdef012345')
  })
  it('names the entry where the chain breaks', () => {
    const line = integrityLine({ projectId: 'p', status: 'broken', problemSeq: 42, problem: 'row_hash mismatch' })
    expect(line).toMatchObject({ tone: 'danger', text: 'Audit log check failed at entry 42' })
    expect(line?.detail).toContain('row_hash mismatch')
  })
  it('stays neutral before the first entry or before the server has the check', () => {
    expect(integrityLine({ projectId: 'p', status: 'empty' })?.tone).toBe('neutral')
    expect(integrityLine({ projectId: 'p', status: 'pending' })?.text).toBe('Audit log check not available yet')
    expect(integrityLine(null)).toBeNull()
  })
})

describe('mcpCallsCaption', () => {
  it('says whose calls and how long they are kept', () => {
    expect(mcpCallsCaption('project', 1, 400)).toBe('1 MCP tool call on this project. Kept 400 days.')
    expect(mcpCallsCaption('mine', 3, 90)).toBe('3 MCP tool calls made with your keys. Kept 90 days.')
  })
})

describe('AuditIntegrityBadge', () => {
  it('renders the server chain check', () => {
    pageData.byPath.set('/v1/admin/audit/integrity', { projectId: 'p', status: 'intact', since: '2026-12-02T03:00:00Z', rowsChecked: 3 })
    act(() => root.render(createElement(AuditIntegrityBadge)))
    expect(host.querySelector('[data-testid="audit-integrity"]')?.textContent).toMatch(/^Audit log intact since /)
  })
})

describe('AuditAdminOnly', () => {
  it('tells a member who can read the log and lists their own actions and MCP calls', () => {
    pageData.byPath.set('/v1/admin/audit/mcp-calls', {
      calls: [{ id: 'c1', project_id: 'p', project_name: 'Shop', tool_name: 'get_report', scope: 'mcp:read', transport: 'hosted', status: 'ok', duration_ms: 12, error_code: null, created_at: '2026-12-02T03:00:00Z' }],
      count: 1,
      retentionDays: 400,
      scope: 'mine',
    })
    pageData.byPath.set('/v1/admin/audit?', {
      logs: [
        { id: 'a1', project_name: 'Shop', action: 'api_key.created', resource_type: 'api_key', resource_id: 'k1', created_at: '2026-12-02T02:00:00Z' },
        { id: 'a2', project_name: 'Shop', action: 'fix.merge', resource_type: 'fix_attempt', resource_id: 'f1', metadata: { pr_number: 12 }, created_at: '2026-12-02T01:00:00Z' },
        { id: 'a3', project_name: 'Shop', action: 'settings.updated', resource_type: null, resource_id: null, created_at: '2026-12-02T00:00:00Z' },
        { id: 'a4', project_name: 'Shop', action: 'report.updated', resource_type: 'report', resource_id: '0dd17364-9811-40c8-b190-12ac548db78a', report_id: '0dd17364-9811-40c8-b190-12ac548db78a', report_title: 'Activity log shows codes', created_at: '2026-12-01T00:00:00Z' },
      ],
      count: 4,
      scope: 'own',
    })
    act(() => root.render(createElement(MemoryRouter, null, createElement(AuditAdminOnly))))
    expect(host.textContent).toContain(AUDIT_ADMIN_ONLY_MESSAGE)
    expect(host.textContent).toContain('made with your keys')
    expect(host.textContent).toContain('get_report')
    // Their own entries, as the server scoped them.
    const own = host.querySelector('[data-testid="audit-own-actions"]')?.textContent ?? ''
    expect(own).toContain('API key created')
    expect(own).toContain('Merged a fix')
    expect(own).toContain('Fix · PR #12')
    expect(own).toContain('Settings updated')
    // The stored codes are for the hover text, never the words a member reads.
    for (const code of ['api_key', 'fix.merge', 'fix_attempt', 'settings.updated']) expect(own).not.toContain(code)
    expect(host.textContent).toContain('4 actions you made.')
    // A row about a report opens it, as in the owner's log.
    // It is named by its title, looks like a link at rest, and has its row in the phone list too.
    for (const link of [host.querySelector('[data-testid="audit-own-actions"] a'), host.querySelector('[data-testid="audit-own-cards"] a')]) {
      expect(link?.getAttribute('href')).toBe('/reports/0dd17364-9811-40c8-b190-12ac548db78a')
      expect(link?.textContent).toBe('Report · Activity log shows codes')
      expect(link?.getAttribute('title')).toContain('0dd17364-9811-40c8-b190-12ac548db78a')
      expect(link?.classList.contains('underline')).toBe(true)
    }
    expect(host.querySelectorAll('[data-testid="audit-own-cards"] > li')).toHaveLength(4)
  })
})
