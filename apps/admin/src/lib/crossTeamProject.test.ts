import { beforeEach, describe, expect, it, vi } from 'vitest'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('./supabase', () => ({ apiFetch }))

import {
  claimStaleLinkRecovery,
  findProjectTeam,
  knownProjectTeam,
  landingTeamId,
  lastTeamProject,
  listBelongsToTeam,
  pickRecoveryProject,
  rememberProjectTeams,
  rememberTeamProject,
  resolveTeamForProject,
  urlProjectNeedsTeamCheck,
} from './crossTeamProject'

const ORG_A = '11111111-1111-4111-8111-111111111111'
const ORG_B = '22222222-2222-4222-8222-222222222222'
const ORG_C = '33333333-3333-4333-8333-333333333333'
const PROJECT = '44444444-4444-4444-8444-444444444444'

const DIRECTORY = {
  teams: [
    { id: ORG_A, name: 'A', role: 'owner', isPersonal: false },
    { id: ORG_B, name: 'B', role: 'member', isPersonal: false },
    { id: ORG_C, name: 'C', role: 'member', isPersonal: false },
  ],
  projects: [{ id: PROJECT, name: 'glot.it', organizationId: ORG_C }],
}

describe('findProjectTeam', () => {
  beforeEach(() => {
    apiFetch.mockReset()
    window.localStorage.clear()
  })

  it('finds the owning team with ONE team-less directory read, whatever the team count', async () => {
    apiFetch.mockResolvedValue({ ok: true, data: DIRECTORY })
    await expect(findProjectTeam(PROJECT, ORG_A)).resolves.toEqual({ id: ORG_C, name: 'C' })
    expect(apiFetch).toHaveBeenCalledTimes(1)
    expect(apiFetch.mock.calls[0]).toEqual(['/v1/admin/workspace/projects', { scope: 'none' }])
    // The answer is remembered so the next load needs no read.
    expect(knownProjectTeam(PROJECT)).toBe(ORG_C)
  })

  it('returns null when no team owns it, or it is already the active team', async () => {
    apiFetch.mockResolvedValue({ ok: true, data: DIRECTORY })
    await expect(findProjectTeam('55555555-5555-4555-8555-555555555555', ORG_A)).resolves.toBeNull()
    await expect(findProjectTeam(PROJECT, ORG_C)).resolves.toBeNull()
  })
})

describe('resolveTeamForProject', () => {
  beforeEach(() => {
    apiFetch.mockReset()
    window.localStorage.clear()
  })

  it('switches team first, then project', async () => {
    apiFetch.mockResolvedValue({ ok: true, data: DIRECTORY })
    window.localStorage.setItem('mushi:active_org_id', ORG_A)
    const order: string[] = []
    const onOrg = () => order.push(`org:${window.localStorage.getItem('mushi:active_org_id')}`)
    const onProject = () => order.push(`project:${window.localStorage.getItem('mushi:active_org_id')}`)
    window.addEventListener('mushi:active-org-change', onOrg)
    window.addEventListener('mushi:active-project-change', onProject)
    await expect(resolveTeamForProject(PROJECT)).resolves.toBe('switched')
    window.removeEventListener('mushi:active-org-change', onOrg)
    window.removeEventListener('mushi:active-project-change', onProject)
    expect(order).toEqual([`org:${ORG_C}`, `project:${ORG_C}`])
    expect(window.localStorage.getItem('mushi:active_project_id')).toBe(PROJECT)
  })

  it('asks to retry when signed out instead of giving up', async () => {
    apiFetch.mockResolvedValue({ ok: false, error: { code: 'MISSING_AUTH', message: 'no' } })
    await expect(resolveTeamForProject(PROJECT)).resolves.toBe('retry')
  })

  // A stale bookmark or a deleted project: no team of the user has it.
  it('says a project in none of the user’s teams is unreachable, and switches nothing', async () => {
    apiFetch.mockResolvedValue({ ok: true, data: DIRECTORY })
    window.localStorage.setItem('mushi:active_org_id', ORG_A)
    await expect(resolveTeamForProject('55555555-5555-4555-8555-555555555555')).resolves.toBe('unreachable')
    expect(window.localStorage.getItem('mushi:active_org_id')).toBe(ORG_A)
    expect(window.localStorage.getItem('mushi:active_project_id')).toBeNull()
  })

  it('concludes nothing from a failed directory read (never "unreachable" on a guess)', async () => {
    apiFetch.mockResolvedValue({ ok: false, error: { code: 'INTERNAL', message: 'boom' } })
    await expect(resolveTeamForProject(PROJECT)).resolves.toBe('unknown')
  })
})

describe('pickRecoveryProject', () => {
  const list = [{ project_id: 'a' }, { project_id: 'b' }]
  it('prefers the project last used in this team when it is still listed', () => {
    expect(pickRecoveryProject(list, 'b')).toEqual({ project_id: 'b' })
  })
  it('falls back to the first project, and to null for an empty team', () => {
    expect(pickRecoveryProject(list, 'gone')).toEqual({ project_id: 'a' })
    expect(pickRecoveryProject(list, null)).toEqual({ project_id: 'a' })
    expect(pickRecoveryProject([], 'a')).toBeNull()
  })
})

describe('urlProjectNeedsTeamCheck', () => {
  beforeEach(() => window.localStorage.clear())

  it('checks unless the project is known to be in the active team', () => {
    // Fresh browser: no team yet, so the link must decide it.
    expect(urlProjectNeedsTeamCheck(PROJECT, null)).toBe(true)
    expect(urlProjectNeedsTeamCheck(PROJECT, ORG_A)).toBe(true)
    rememberProjectTeams([{ id: PROJECT, organizationId: ORG_A }])
    expect(urlProjectNeedsTeamCheck(PROJECT, ORG_A)).toBe(false)
    expect(urlProjectNeedsTeamCheck(PROJECT, ORG_B)).toBe(true)
  })
})

describe('listBelongsToTeam', () => {
  beforeEach(() => window.localStorage.clear())

  it('rejects a list holding a project known to belong to another team', () => {
    rememberProjectTeams([{ id: PROJECT, organizationId: ORG_A }])
    expect(listBelongsToTeam([PROJECT], ORG_B)).toBe(false)
    expect(listBelongsToTeam([PROJECT], ORG_A)).toBe(true)
  })

  it('treats unknown projects and no team as current', () => {
    expect(listBelongsToTeam([PROJECT], ORG_B)).toBe(true)
    rememberProjectTeams([{ id: PROJECT, organizationId: ORG_A }])
    expect(listBelongsToTeam([PROJECT], null)).toBe(true)
  })
})

describe('team project memory', () => {
  beforeEach(() => window.localStorage.clear())

  it('remembers the last project per team', () => {
    expect(lastTeamProject(ORG_A)).toBeNull()
    rememberTeamProject(ORG_A, PROJECT)
    expect(lastTeamProject(ORG_A)).toBe(PROJECT)
    expect(lastTeamProject(ORG_B)).toBeNull()
  })

  it('survives a corrupt stored value', () => {
    window.localStorage.setItem('mushi:last_project_by_org', '{not json')
    expect(lastTeamProject(ORG_A)).toBeNull()
    rememberTeamProject(ORG_A, PROJECT)
    expect(lastTeamProject(ORG_A)).toBe(PROJECT)
  })
})

describe('claimStaleLinkRecovery', () => {
  it('lets only the first of the two header switchers recover a stale link', () => {
    const id = '66666666-6666-4666-8666-666666666666'
    expect(claimStaleLinkRecovery(id)).toBe(true)
    expect(claimStaleLinkRecovery(id)).toBe(false)
  })
})

/**
 * Console audit 2026-11-11, finding 4 (reproduced on the owner's console):
 * in "All apps", switch to an empty team, create its first project, delete it,
 * then pick another team. The switch reverted and links bounced to /onboarding
 * because the browser had filed the other team's apps under the empty team.
 */
describe('a wrong project→team memory heals from the server', () => {
  const PERSONAL = ORG_A
  const KENJI = ORG_B
  const KENJI_APP = '66666666-6666-4666-8666-666666666666'
  const DELETED = '77777777-7777-4777-8777-777777777777'

  beforeEach(() => {
    apiFetch.mockReset()
    window.localStorage.clear()
  })

  it('a weaker source never overwrites what the browser already knows', () => {
    rememberProjectTeams([{ id: KENJI_APP, organizationId: KENJI }])
    // The old tagging: a list stamped with the ACTIVE team (the empty one).
    rememberProjectTeams([{ id: KENJI_APP, organizationId: PERSONAL }], { onlyUnknown: true })
    expect(knownProjectTeam(KENJI_APP)).toBe(KENJI)
  })

  it('the directory read overwrites a poisoned entry and forgets deleted projects, so the switch sticks', async () => {
    // The state the owner's browser was left in.
    rememberProjectTeams([
      { id: KENJI_APP, organizationId: PERSONAL },
      { id: DELETED, organizationId: PERSONAL },
    ])
    expect(listBelongsToTeam([KENJI_APP], KENJI)).toBe(false)
    expect(urlProjectNeedsTeamCheck(KENJI_APP, KENJI)).toBe(true)

    apiFetch.mockResolvedValue({
      ok: true,
      data: {
        teams: [
          { id: PERSONAL, name: 'Personal workspace', role: 'owner', isPersonal: true },
          { id: KENJI, name: 'kenji', role: 'owner', isPersonal: false },
        ],
        projects: [{ id: KENJI_APP, name: 'glot.it', organizationId: KENJI }],
      },
    })
    // Picking kenji with its app in the URL: the server says the app is kenji's.
    await expect(resolveTeamForProject(KENJI_APP)).resolves.toBe('switched')
    expect(knownProjectTeam(KENJI_APP)).toBe(KENJI)
    expect(knownProjectTeam(DELETED)).toBeNull()
    expect(listBelongsToTeam([KENJI_APP], KENJI)).toBe(true)
    expect(urlProjectNeedsTeamCheck(KENJI_APP, KENJI)).toBe(false)
  })
})

// Review r5: the viewer account of a signed-in Screens check has an empty Personal team and one
// app shared from another team. A fresh browser opens on that team, not on the empty one.
describe('landingTeamId', () => {
  const personal = { id: ORG_A, role: 'owner' }
  const guest = { id: ORG_C, role: 'guest' }
  const shared = [{ organizationId: ORG_C }]

  it('opens on the guest team when none of the user\'s own teams has an app', () => {
    expect(landingTeamId([personal, guest], shared)).toBe(ORG_C)
  })

  it('keeps the first team when one of the user\'s own teams has an app', () => {
    const member = { id: ORG_B, role: 'member' }
    expect(landingTeamId([personal, member, guest], [...shared, { organizationId: ORG_B }])).toBe(ORG_A)
    expect(landingTeamId([personal, guest], [...shared, { organizationId: ORG_A }])).toBe(ORG_A)
  })

  it('keeps the first team with no guest team, an unread directory or no team at all', () => {
    expect(landingTeamId([personal], [])).toBe(ORG_A)
    expect(landingTeamId([personal, guest], null)).toBe(ORG_A)
    expect(landingTeamId([], shared)).toBeNull()
  })
})
