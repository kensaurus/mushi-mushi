import { describe, expect, it } from 'vitest'
import { SCOPE_PRESETS, canChangeProject, canDeleteProject, canManageProject, installGuideOpenByDefault, isScopePresetId, projectKeyCounts, scopeBadgeTone, trendLabel, type Project } from './project-models'

describe('round 2 (2026-11-18) list-tab helpers', () => {
  it('labels the 7-day trend with its unit and sign', () => {
    expect(trendLabel({ direction: 'up', delta: 2 })).toBe('+2 reports, 7d')
    expect(trendLabel({ direction: 'down', delta: -3 })).toBe('−3 reports, 7d')
    expect(trendLabel({ direction: 'up', delta: 1 })).toBe('+1 report, 7d')
  })

  it('collapses the install guide only for an app whose SDK is up to date', () => {
    expect(installGuideOpenByDefault({ sdk_status: 'up-to-date' })).toBe(false)
    expect(installGuideOpenByDefault({ sdk_status: 'outdated' })).toBe(false)
    expect(installGuideOpenByDefault({ sdk_status: 'unknown' })).toBe(true)
    expect(installGuideOpenByDefault({})).toBe(true)
  })
})

const base = { organization_id: 'org1', organization_role: null } as unknown as Project

// QA bugs 128, 129: organization_role is null for project-only members and
// legacy owners, and the old rule read null as "owner".
describe('project capability helpers', () => {
  it('follow the server-computed capabilities', () => {
    expect(canDeleteProject({ ...base, can_delete: false })).toBe(false)
    expect(canManageProject({ ...base, can_manage: false })).toBe(false)
    expect(canDeleteProject({ ...base, can_delete: true })).toBe(true)
    expect(canManageProject({ ...base, can_manage: true })).toBe(true)
  })

  it('without server fields, a null org role no longer counts as owner', () => {
    expect(canDeleteProject(base)).toBe(false)
    expect(canManageProject(base)).toBe(false)
    expect(canDeleteProject({ ...base, organization_role: 'admin' } as Project)).toBe(true)
  })
})

// A viewer was offered "Send test report" and "Create Upgrade PR", which the server refuses (2026-12-24).
describe('canChangeProject', () => {
  const may = (organization_role: string | null, can_manage?: boolean) => canChangeProject({ organization_role, can_manage } as Project)
  it('is false for a viewer and a guest, true for members and while the role is unknown', () => {
    expect([may('owner', true), may('member', false), may(null), may(null, true)]).toEqual([true, true, true, true])
    expect([may('viewer', false), may('guest', false), may(null, false)]).toEqual([false, false, false])
  })
})

// QA bug 135: the readout showed workspace-wide key totals beside one project's prefixes.
describe('projectKeyCounts', () => {
  it('counts only this project’s active keys and the active ones never used', () => {
    expect(
      projectKeyCounts([
        { is_active: true, last_seen_at: '2026-10-01' },
        { is_active: true, last_seen_at: null },
        { is_active: false, last_seen_at: null },
      ]),
    ).toEqual({ active: 2, neverSeen: 1 })
  })
})

describe('runner health key template', () => {
  it('mints a runner:write key with the same chip tone as a voice key', () => {
    const runner = SCOPE_PRESETS.find((p) => p.id === 'runner')!
    expect(runner).toMatchObject({ label: 'Runner health', scopes: ['runner:write'] })
    expect(runner.hint).toMatch(/can only report runner health/)
    expect(isScopePresetId('runner')).toBe(true)
    expect(scopeBadgeTone('runner:write')).toBe(scopeBadgeTone('voice:write'))
  })
})

describe('ops events key template', () => {
  it('mints an ops:write key, shown with the narrow-key chip tone', () => {
    const ops = SCOPE_PRESETS.find((p) => p.id === 'ops')!
    expect(ops).toMatchObject({ label: 'Ops events', scopes: ['ops:write'] })
    expect(isScopePresetId('ops')).toBe(true)
    expect(scopeBadgeTone('ops:write')).toBe(scopeBadgeTone('runner:write'))
    expect(scopeBadgeTone('videos:write')).toBe(scopeBadgeTone('runner:write'))
  })
})

describe('merge and fix request scopes (ADR 0088)', () => {
  it('shows fixes:merge and fixes:dispatch with the narrow-key tone, apart from mcp:write', () => {
    expect(scopeBadgeTone('fixes:merge')).toBe(scopeBadgeTone('runner:write'))
    expect(scopeBadgeTone('fixes:dispatch')).toBe(scopeBadgeTone('runner:write'))
    expect(scopeBadgeTone('fixes:merge')).not.toBe(scopeBadgeTone('mcp:write'))
  })

  it('a new read + write key carries neither: the hint says how to turn them on', () => {
    const write = SCOPE_PRESETS.find((p) => p.id === 'mcp-write')!
    expect(write.scopes).toEqual(['mcp:write'])
    expect(write.hint).toContain('Can ask to merge')
    expect(write.hint).toContain('a person approves each one')
  })
})
