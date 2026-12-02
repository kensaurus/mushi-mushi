import { describe, expect, it } from 'vitest'
import { mcpAuthAccessPlan, mcpAuthApproveBody, mcpAuthConsentDefaults, mcpAuthGrantedScopes, mcpAuthHandledMessage } from './mcpAuthProjects'

describe('mcpAuthAccessPlan (ADR 0026)', () => {
  const rows = {
    ok: true,
    data: {
      projects: [
        { id: 'a', name: 'Admin one', can_manage: true, organization_role: 'admin' },
        { id: 'b', name: 'Member one', can_manage: false, organization_role: 'member' },
      ],
    },
  }

  it('offers all, selected and one-project grants, defaulting to all projects when there are several', () => {
    const plan = mcpAuthAccessPlan(rows)
    expect(plan.modes).toEqual(['account', 'selected', 'project'])
    expect(plan.defaultMode).toBe('account')
    expect(plan.visible.map((p) => p.id)).toEqual(['a', 'b'])
    expect(plan.connectable).toEqual([{ id: 'a', name: 'Admin one' }])
  })

  // QA bug 269: a project key needs owner/admin, so only those projects are
  // offered for it — a member still gets account access with their own role.
  it('a member with no admin project can still grant account access with their own role', () => {
    const plan = mcpAuthAccessPlan({ ok: true, data: { projects: [{ id: 'b', name: 'B', can_manage: false }] } })
    expect(plan.modes).toEqual(['account', 'selected'])
    expect(plan.defaultMode).toBe('account')
  })

  it('one manageable project defaults to the narrow one-project grant', () => {
    expect(mcpAuthAccessPlan({ ok: true, data: { projects: [{ id: 'a', name: 'A', can_manage: true }] } }).defaultMode).toBe('project')
  })

  it('no projects or a failed load offers nothing', () => {
    expect(mcpAuthAccessPlan(null)).toMatchObject({ modes: [], defaultMode: null })
    expect(mcpAuthAccessPlan({ ok: true, data: { projects: [] } })).toMatchObject({ modes: [], defaultMode: null })
  })
})

describe('mcpAuthApproveBody', () => {
  it('builds the body the server expects for each access, or null while incomplete', () => {
    expect(mcpAuthApproveBody('t', 'account', {})).toEqual({ txn: 't', access: 'account' })
    expect(mcpAuthApproveBody('t', 'selected', { selectedIds: ['a', 'b', 'a'] })).toEqual({ txn: 't', access: 'selected', project_ids: ['a', 'b'] })
    expect(mcpAuthApproveBody('t', 'selected', { selectedIds: [] })).toBeNull()
    expect(mcpAuthApproveBody('t', 'project', { projectId: 'a' })).toEqual({ txn: 't', access: 'project', project_id: 'a' })
    expect(mcpAuthApproveBody('t', 'project', {})).toBeNull()
  })
})

describe('mcpAuthGrantedScopes', () => {
  it('an account grant drops report:write; a project grant keeps what was asked', () => {
    expect(mcpAuthGrantedScopes(['report:write', 'mcp:read', 'mcp:write'], 'account')).toEqual(['mcp:read', 'mcp:write'])
    expect(mcpAuthGrantedScopes(['report:write', 'mcp:read', 'mcp:write'], 'project')).toEqual(['report:write', 'mcp:read', 'mcp:write'])
  })
})

describe('mcpAuthHandledMessage', () => {
  it('an approval the client never collected says why and what to do (not a bare "already handled")', () => {
    const out = mcpAuthHandledMessage('approved', false)
    expect(out.kind).toBe('error')
    expect(out.message).toMatch(/has not picked it up/)
    expect(out.message).toMatch(/localhost/)
    expect(out.message).toMatch(/paste the redirect URL/)
  })

  it('a collected approval is complete, and expiry and denial keep their own wording', () => {
    expect(mcpAuthHandledMessage('approved', true)).toMatchObject({ kind: 'complete' })
    expect(mcpAuthHandledMessage('expired', undefined).message).toMatch(/expired/)
    expect(mcpAuthHandledMessage('denied', undefined).message).toMatch(/denied/)
  })
})

describe('read-only sign-ins (ADR 0097)', () => {
  const plan = mcpAuthAccessPlan({
    ok: true,
    data: { projects: [{ id: 'p1', name: 'A', can_manage: true }, { id: 'p2', name: 'B', can_manage: true }] },
  })

  it('a ?features=chat sign-in starts on one project with write off, even when the client asked for write', () => {
    expect(mcpAuthConsentDefaults({ write_requested: true, read_only_url: true }, plan)).toEqual({ access: 'selected', selectedIds: ['p1'], allowWrite: false })
  })

  it('a client that asked for read only also starts on one project', () => {
    expect(mcpAuthConsentDefaults({ write_requested: false, read_only_url: false }, plan)).toEqual({ access: 'selected', selectedIds: ['p1'], allowWrite: false })
  })

  it('an editor sign-in that asked for write keeps the old defaults', () => {
    expect(mcpAuthConsentDefaults({ write_requested: true, read_only_url: false }, plan)).toEqual({ access: 'account', selectedIds: [], allowWrite: true })
    // An older server says neither: nothing changes.
    expect(mcpAuthConsentDefaults({}, plan)).toEqual({ access: 'account', selectedIds: [], allowWrite: true })
  })

  it('sends allow_write only when the page offers the choice, and shows read only when it is off', () => {
    expect(mcpAuthApproveBody('t', 'account', { allowWrite: false })).toEqual({ txn: 't', access: 'account', allow_write: false })
    expect(mcpAuthApproveBody('t', 'selected', { selectedIds: ['p1'], allowWrite: true })).toEqual({ txn: 't', access: 'selected', project_ids: ['p1'], allow_write: true })
    expect(mcpAuthGrantedScopes(['report:write', 'mcp:read', 'mcp:write'], 'project', false)).toEqual(['mcp:read'])
  })
})
