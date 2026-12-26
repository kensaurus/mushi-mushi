/**
 * A delivery is matched by GitHub's number of the repository (ADR 0165): a
 * rename moves the name, a missed one heals with the next delivery, and
 * somebody else's repository under the old name never matches. What
 * move_renamed_repository does in the database is proven by
 * supabase/tests/repo_identity.test.sql.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'
import { settleRepository, type RepoDelivery } from '../../supabase/functions/webhooks-github-indexer/repo-identity.ts'
import { projectIdsForRepo } from '../../supabase/functions/webhooks-github-indexer/repo-projects.ts'

const REPO = 101
const OURS = 5
const url = (name: string) => `https://github.com/${name}`

let db: FakeDb
/** What GitHub answers for GET /repos/<name>. */
let github: Record<string, { id: number; full_name: string }>
const asked: string[] = []
const moves: Array<Record<string, unknown>> = []
const log = { info: vi.fn(), warn: vi.fn() }
const deps = {
  mintToken: async (id: number) => `token-${id}`,
  fetchImpl: (async (input: string) => {
    const name = input.replace('https://api.github.com/repos/', '')
    asked.push(name)
    return github[name] ? Response.json(github[name]) : new Response('{}', { status: 404 })
  }) as unknown as typeof fetch,
  log,
}
const row = (over: Row = {}): Row => ({ id: 'row-1', project_id: 'app-1', repo_url: url('acme/shop'), github_repo_id: null, github_app_installation_id: OURS, reconnect_needed_at: null, ...over })
const rows = () => db.tables.project_repos!
const delivery = (name: string, id: number | undefined = REPO, installation = OURS, over: Partial<RepoDelivery> = {}): RepoDelivery => ({ repository: { id, full_name: name }, installation: { id: installation }, ...over })
const renamed = (name: string, from: string, id = REPO, installation = OURS) => delivery(name, id, installation, { action: 'renamed', changes: { repository: { name: { from } } } })
const settle = (event: string, payload: RepoDelivery) => settleRepository(db as never, event, payload, deps)

function start(...repos: Row[]) {
  db = makeFakeDb({ project_repos: repos, project_settings: [], organization_integration_settings: [], projects: [] }, {
    // The lookup by name reads the tables, as before its function was there.
    rpcError: (fn) => (fn === 'repo_binding_candidates' ? { code: 'PGRST202', message: 'not found' } : null),
    rpc: (fn, args) => {
      if (fn !== 'move_renamed_repository') throw new Error(`unexpected function ${fn}`)
      moves.push(args)
      return rows()
        .filter((r) => r.github_app_installation_id === args.p_installation_id && (r.github_repo_id === args.p_github_repo_id || (r.github_repo_id == null && args.p_old && String(r.repo_url).toLowerCase() === url(String(args.p_old)).toLowerCase())))
        .filter((r) => r.repo_url !== url(String(args.p_new)))
        .map((r) => { Object.assign(r, { repo_url: url(String(args.p_new)), github_repo_id: args.p_github_repo_id }); return { moved_project_id: r.project_id, old_name: 'acme/shop' } })
    },
  })
}

beforeEach(() => { asked.length = 0; moves.length = 0; github = { 'acme/store': { id: REPO, full_name: 'acme/store' }, 'acme/shop': { id: REPO, full_name: 'acme/store' } } })

describe('the number of a repository', () => {
  it('is stored with the first delivery of the installation in the row, and asks GitHub nothing', async () => {
    start(row())
    expect(await settle('push', delivery('acme/shop'))).toEqual({ foreign: new Set(), moved: [], failed: false })
    expect(rows()[0]!.github_repo_id).toBe(REPO)
    expect(asked).toEqual([])
  })

  it('is not stored from another installation, nor for a longer name, nor over another number', async () => {
    start(row(), row({ id: 'row-2', project_id: 'app-2', repo_url: url('acme/shop-two') }), row({ id: 'row-3', project_id: 'app-3', github_repo_id: 7 }))
    await settle('push', delivery('acme/shop', REPO, 9))
    expect(rows().map((r) => r.github_repo_id)).toEqual([null, null, 7])
    await settle('push', delivery('acme/shop'))
    expect(rows().map((r) => r.github_repo_id)).toEqual([REPO, null, 7])
  })
})

describe('a former name', () => {
  const moved = (over: Row = {}) => row({ repo_url: url('acme/store'), github_repo_id: REPO, former_names: ['acme/shop'], ...over })
  it('taken by somebody else is not ours, in any spelling', async () => {
    start(moved())
    for (const name of ['acme/shop', 'Acme/Shop']) expect((await settle('push', delivery(name, 666, 9))).foreign).toEqual(new Set(['app-1']))
  })
  it('is ours in a late delivery with our number, and for an app that also bound the new repository', async () => {
    start(moved())
    expect((await settle('push', delivery('acme/shop'))).foreign).toEqual(new Set())
    start(moved(), row({ id: 'row-2', github_repo_id: 666 }))
    expect((await settle('push', delivery('acme/shop', 666))).foreign).toEqual(new Set())
  })
})

describe('a rename', () => {
  it('told by GitHub moves every app of the installation, also before a number was stored', async () => {
    start(row(), row({ id: 'row-2', project_id: 'app-2', github_repo_id: REPO }), row({ id: 'row-3', project_id: 'app-3', github_app_installation_id: 9 }))
    expect((await settle('repository', renamed('acme/store', 'shop'))).moved).toEqual(['app-1', 'app-2'])
    expect(moves).toEqual([{ p_github_repo_id: REPO, p_installation_id: OURS, p_old: 'acme/shop', p_new: 'acme/store' }])
    expect(rows().map((r) => r.repo_url)).toEqual([url('acme/store'), url('acme/store'), url('acme/shop')])
  })

  it('the same event again changes nothing', async () => {
    start(row({ github_repo_id: REPO }))
    await settle('repository', renamed('acme/store', 'shop'))
    expect(await settle('repository', renamed('acme/store', 'shop'))).toMatchObject({ moved: [], failed: false })
    expect(moves).toHaveLength(1)
  })

  it('that was missed heals with any later delivery', async () => {
    start(row({ github_repo_id: REPO }))
    expect((await settle('workflow_job', delivery('acme/store'))).moved).toEqual(['app-1'])
    expect(rows()[0]!.repo_url).toBe(url('acme/store'))
  })

  it('a delivery from before the rename does not turn it back', async () => {
    start(row({ repo_url: url('acme/store'), github_repo_id: REPO }))
    expect(await settle('push', delivery('acme/shop'))).toMatchObject({ moved: [], failed: false })
    expect(moves).toEqual([])
    expect(rows()[0]!.repo_url).toBe(url('acme/store'))
  })

  it('takes the name GitHub gives now, not the one in the event', async () => {
    start(row({ github_repo_id: REPO }))
    github['acme/store'] = { id: REPO, full_name: 'acme/market' }
    await settle('repository', renamed('acme/store', 'shop'))
    expect(rows()[0]!.repo_url).toBe(url('acme/market'))
  })

  it.each([
    ['GitHub does not know the name', () => { github = {} }],
    ['the name leads to another repository', () => { github['acme/store'] = { id: 999, full_name: 'acme/store' } }],
  ])('%s: nothing moves, and the answer says so', async (_what, change) => {
    start(row({ github_repo_id: REPO }))
    change()
    expect(await settle('repository', renamed('acme/store', 'shop'))).toMatchObject({ moved: [], failed: true })
    expect(moves).toEqual([])
  })

  it('of an installation that is not the row\'s moves nothing', async () => {
    start(row())
    expect((await settle('repository', renamed('acme/store', 'shop', REPO, 9))).moved).toEqual([])
    expect(asked).toEqual([])
    expect(rows()[0]).toMatchObject({ repo_url: url('acme/shop'), github_repo_id: null })
  })

  it('a change of case alone is taken over', async () => {
    start(row({ github_repo_id: REPO }))
    github['Acme/Shop'] = { id: REPO, full_name: 'Acme/Shop' }
    await settle('push', delivery('Acme/Shop'))
    expect(rows()[0]!.repo_url).toBe(url('Acme/Shop'))
  })

  it('is done when the app already has the new name in another row', async () => {
    start(row({ github_repo_id: REPO }), row({ id: 'row-2', repo_url: url('acme/store'), github_repo_id: REPO }))
    expect(await settle('push', delivery('acme/store'))).toMatchObject({ moved: [], failed: false })
    expect(asked).toEqual([])
  })
})

describe('somebody else\'s repository under the old name', () => {
  const STRANGER = 666
  it('matches no app that knows its number, through no binding', async () => {
    start(row({ github_repo_id: REPO }))
    db.tables.project_settings = [{ project_id: 'app-1', github_repo_url: url('acme/shop'), codebase_repo_url: null }]
    expect(await projectIdsForRepo(db as never, 'acme/shop')).toEqual(['app-1'])
    const { foreign } = await settle('pull_request_review', delivery('acme/shop', STRANGER, 9))
    expect(foreign).toEqual(new Set(['app-1']))
    expect(await projectIdsForRepo(db as never, 'acme/shop', foreign)).toEqual([])
    expect(rows()[0]).toMatchObject({ github_repo_id: REPO, reconnect_needed_at: null })
  })

  it('also not the apps that inherit the name from their organization', async () => {
    start(row({ github_repo_id: REPO }))
    db.tables.organization_integration_settings = [{ organization_id: 'org-1', github_repo_url: url('acme/shop') }]
    db.tables.projects = [{ id: 'app-1', organization_id: 'org-1' }, { id: 'app-2', organization_id: 'org-1' }]
    expect(await projectIdsForRepo(db as never, 'acme/shop')).toEqual(['app-1', 'app-2'])
    const { foreign } = await settle('push', delivery('acme/shop', STRANGER, 9))
    expect(await projectIdsForRepo(db as never, 'acme/shop', foreign)).toEqual([])
  })

  it('still reaches the app that really bound it', async () => {
    start(row({ github_repo_id: REPO }), row({ id: 'row-2', project_id: 'app-2', github_app_installation_id: 9 }))
    const { foreign } = await settle('push', delivery('acme/shop', STRANGER, 9))
    expect(await projectIdsForRepo(db as never, 'acme/shop', foreign)).toEqual(['app-2'])
    expect(rows()[1]!.github_repo_id).toBe(STRANGER)
  })

  it('a delivery without a number matches no app that has one', async () => {
    start(row({ github_repo_id: REPO }))
    expect((await settle('push', { repository: { full_name: 'acme/shop' } })).foreign).toEqual(new Set(['app-1']))
  })
})

describe('a connection that has to be made again', () => {
  it('a move to another account is noted, and its installation is not taken over', async () => {
    start(row({ github_repo_id: REPO }))
    expect((await settle('repository', delivery('other/shop', REPO, 9, { action: 'transferred' }))).moved).toEqual([])
    expect(rows()[0]).toMatchObject({ repo_url: url('acme/shop'), github_app_installation_id: OURS, reconnect_needed_at: expect.any(String) })
    expect(asked).toEqual([])
  })

  it('deleted and made again under the same name is noted, and connected again it is cleared', async () => {
    start(row({ github_repo_id: REPO }))
    await settle('push', delivery('acme/shop', 202))
    expect(rows()[0]!.reconnect_needed_at).toEqual(expect.any(String))
    rows()[0]!.github_repo_id = 202
    await settle('push', delivery('acme/shop', 202))
    expect(rows()[0]!.reconnect_needed_at).toBeNull()
  })
})

it('bindings that cannot be read stop the delivery; columns that are not there yet do not', async () => {
  start(row({ github_repo_id: REPO }))
  db.options.failRead = (t) => (t === 'project_repos' ? 'read refused' : null)
  await expect(settle('push', delivery('acme/shop'))).rejects.toThrow('repository number lookup failed')
  db.options.failRead = (t) => (t === 'project_repos' ? { code: '42703', message: 'column does not exist' } : null)
  expect((await settle('push', delivery('acme/shop'))).foreign.size).toBe(0)
})
