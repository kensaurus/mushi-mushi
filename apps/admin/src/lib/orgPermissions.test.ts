/**
 * FILE: apps/admin/src/lib/orgPermissions.test.ts
 * PURPOSE: Unit tests for org permission helpers.
 */

import { describe, expect, it } from 'vitest'
import {
  canCreateProject,
  canManageOrg,
  isReadOnlyRole,
  mayManageActiveOrg,
  resolveActiveOrgRole,
  offerProjectCreate,
  viewerRoleHint,
} from './orgPermissions'

describe('orgPermissions', () => {
  it('owner/admin can manage org and projects', () => {
    expect(canManageOrg('owner')).toBe(true)
    expect(canManageOrg('admin')).toBe(true)
    expect(canCreateProject('admin')).toBe(true)
  })

  it('member/viewer cannot manage org resources', () => {
    expect(canManageOrg('member')).toBe(false)
    expect(canManageOrg('viewer')).toBe(false)
    expect(canCreateProject('viewer')).toBe(false)
  })

  it('viewerRoleHint explains restrictions', () => {
    expect(viewerRoleHint('viewer')).toContain('viewer')
    expect(viewerRoleHint('owner')).toBeNull()
  })
})

describe('resolveActiveOrgRole', () => {
  const orgs = [
    { id: 'a', role: 'owner' },
    { id: 'b', role: 'viewer' },
  ]
  it('returns the active team role', () => {
    expect(resolveActiveOrgRole(orgs, 'b')).toBe('viewer')
  })
  it('falls back to the only team when none is picked', () => {
    expect(resolveActiveOrgRole([{ id: 'x', role: 'member' }], null)).toBe('member')
  })
  it('is unknown while loading or ambiguous', () => {
    expect(resolveActiveOrgRole(undefined, 'a')).toBeNull()
    expect(resolveActiveOrgRole(orgs, null)).toBeNull()
  })
  it('only a known member/viewer role blocks management', () => {
    expect(mayManageActiveOrg(null)).toBe(true)
    expect(mayManageActiveOrg('admin')).toBe(true)
    expect(mayManageActiveOrg('member')).toBe(false)
  })
})

describe('offerProjectCreate (header project switcher, QA #71)', () => {
  it('hides "New project" from members and viewers, who get a 403', () => {
    expect(offerProjectCreate('member')).toBe(false)
    expect(offerProjectCreate('viewer')).toBe(false)
  })

  it('offers it to owners and admins, and while the role is still loading', () => {
    expect(offerProjectCreate('owner')).toBe(true)
    expect(offerProjectCreate('admin')).toBe(true)
    expect(offerProjectCreate(null)).toBe(true)
  })
})

// Review r5: a guest team (an app shared from a team the user is not on) is read only, like a viewer.
describe('guest teams', () => {
  it('a guest manages nothing, creates nothing and reads as read only', () => {
    expect(canManageOrg('guest')).toBe(false)
    expect(canCreateProject('guest')).toBe(false)
    expect(offerProjectCreate('guest')).toBe(false)
    expect(mayManageActiveOrg('guest')).toBe(false)
    expect(isReadOnlyRole('guest')).toBe(true)
    expect(isReadOnlyRole('viewer')).toBe(true)
    expect(isReadOnlyRole('member')).toBe(false)
    expect(isReadOnlyRole(null)).toBe(false)
    expect(viewerRoleHint('guest')).toContain('guest')
  })
})
