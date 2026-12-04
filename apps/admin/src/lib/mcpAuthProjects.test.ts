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

  // G18 (2026-12-04): narrowest first, and "All my projects" is never the
  // default. Before, several projects defaulted to an all-projects grant.
  it('offers one-project, picked and all grants, narrowest first, defaulting to one project', () => {
    const plan = mcpAuthAccessPlan(rows)
    expect(plan.modes).toEqual(['project', 'selected', 'account'])
    expect(plan.defaultMode).toBe('project')
    expect(plan.visible.map((p) => p.id)).toEqual(['a', 'b'])
    expect(plan.connectable).toEqual([{ id: 'a', name: 'Admin one' }])
  })

  // QA bug 269: a project key needs owner/admin, so only those projects are
  // offered for it — a member still gets an account key with their own role,
  // starting on "Only the projects I pick", never on all projects.
  it('a member with no admin project starts on picked projects, not all of them', () => {
    const plan = mcpAuthAccessPlan({ ok: true, data: { projects: [{ id: 'b', name: 'B', can_manage: false }] } })
    expect(plan.modes).toEqual(['selected', 'account'])
    expect(plan.defaultMode).toBe('selected')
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

describe('where the consent form starts (ADR 0097, G18)', () => {
  const plan = mcpAuthAccessPlan({
    ok: true,
    data: {
      projects: [
        { id: 'p1', name: 'A', can_manage: true },
        { id: 'p2', name: 'B', can_manage: true },
        { id: 'p3', name: 'C', can_manage: false },
      ],
    },
  })

  it('starts on one project: the app open in the console, read only', () => {
    expect(mcpAuthConsentDefaults(plan, 'p2')).toEqual({ access: 'project', projectId: 'p2', selectedIds: [], allowWrite: false })
  })

  it('never preselects the first project in the list, or all projects', () => {
    for (const current of ['p1', 'p2', 'p3', null, 'gone']) {
      const start = mcpAuthConsentDefaults(plan, current)
      expect(start.access).not.toBe('account')
      if (current !== 'p1') expect([start.projectId, ...start.selectedIds]).not.toContain('p1')
    }
  })

  it('a current app the person cannot manage starts on picked projects with only it ticked', () => {
    expect(mcpAuthConsentDefaults(plan, 'p3')).toEqual({ access: 'selected', projectId: '', selectedIds: ['p3'], allowWrite: false })
  })

  it('no current app, or one this account cannot see: nothing is picked, so Approve waits for a choice', () => {
    expect(mcpAuthConsentDefaults(plan, null)).toEqual({ access: 'project', projectId: '', selectedIds: [], allowWrite: false })
    expect(mcpAuthConsentDefaults(plan, 'gone')).toEqual({ access: 'project', projectId: '', selectedIds: [], allowWrite: false })
    expect(mcpAuthApproveBody('t', 'project', { projectId: '' })).toBeNull()
  })

  it('a member with no admin project and no current app picks nothing either', () => {
    const member = mcpAuthAccessPlan({ ok: true, data: { projects: [{ id: 'p3', name: 'C', can_manage: false }] } })
    expect(mcpAuthConsentDefaults(member, null)).toEqual({ access: 'selected', projectId: '', selectedIds: [], allowWrite: false })
  })

  it('sends allow_write as ticked, and shows read only when it is off', () => {
    expect(mcpAuthApproveBody('t', 'account', { allowWrite: false })).toEqual({ txn: 't', access: 'account', allow_write: false })
    expect(mcpAuthApproveBody('t', 'selected', { selectedIds: ['p1'], allowWrite: true })).toEqual({ txn: 't', access: 'selected', project_ids: ['p1'], allow_write: true })
    expect(mcpAuthGrantedScopes(['report:write', 'mcp:read', 'mcp:write'], 'project', false)).toEqual(['mcp:read'])
  })
})
