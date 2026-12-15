/**
 * Home, Connections and the header read Cursor keys through one scoped lookup.
 * The same active, exhausted and out-of-scope rows decide all three.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { buildConnections } from '../../supabase/functions/_shared/connections-health.ts'
import { cursorKeyAppsFor, readFixerOnRequest } from '../../supabase/functions/_shared/fix-availability.ts'

const APP = 'aaaaaaaa-0000-4000-8000-000000000000'
const OTHER = 'bbbbbbbb-0000-4000-8000-000000000000'
const ORG = 'cccccccc-0000-4000-8000-000000000000'
const OWNER = 'dddddddd-0000-4000-8000-000000000000'
const STRANGER = 'eeeeeeee-0000-4000-8000-000000000000'
const NOW = new Date('2026-12-15T16:00:00Z')
const LATER = '2026-12-15T18:00:00Z'

const headerSrc = readFileSync(resolve(__dirname, '../../../../apps/admin/src/components/connections/ConnectionsView.tsx'), 'utf8')
/** The same sentence ConnectionsView.attentionLine shows on Connections and on Home. */
function attention(n: number): string | null {
  return n <= 0 ? null : `${n} app${n === 1 ? ' needs' : 's need'} attention`
}

function world(keys: Array<Record<string, unknown>>, opts: { failKeys?: boolean; agent?: string } = {}) {
  const db = makeFakeDb({
    projects: [{ id: APP, organization_id: ORG, owner_id: OWNER }],
    project_settings: [{ project_id: APP, autofix_enabled: true, autofix_agent: opts.agent ?? 'cursor_cloud', github_repo_url: 'https://github.com/acme/app' }],
    project_repos: [{ project_id: APP, repo_url: 'https://github.com/acme/app' }],
    byok_keys: keys,
  }, {
    failRead: (table) => (opts.failKeys && table === 'byok_keys' ? { code: 'XX000', message: 'keys down' } : null),
  })
  return db
}

async function view(db: ReturnType<typeof makeFakeDb>) {
  const app = { id: APP, organization_id: ORG, owner_id: OWNER, autofix_agent: 'cursor_cloud' as const }
  const [home, cursor] = await Promise.all([
    readFixerOnRequest(db as never, APP),
    cursorKeyAppsFor(db as never, [app], NOW.getTime()),
  ])
  const connections = buildConnections({
    now: NOW,
    projects: [{ id: APP, name: 'Alpha', canManage: true }],
    settings: [{ project_id: APP, autofix_enabled: true, autofix_agent: 'cursor_cloud' }],
    repos: [{ project_id: APP, repo_url: 'https://github.com/acme/app', is_primary: true, github_app_installation_id: 1 }],
    health: [{ project_id: APP, kind: 'github', last_status: 'ok', last_at: '2026-12-15T15:00:00Z', ok_count: 1, total_count: 1 }],
    workersOnline: new Set(),
    cursorKeyApps: cursor.served,
    cursorKeysUnknown: cursor.unknown,
    screensKeys: [],
    screensPrs: new Set(),
    lastCaptures: new Map(),
  })
  return { home, cursor, connections, header: attention(connections.needsAttention) }
}

describe('Home, Connections and the header share the Cursor key lookup', () => {
  it('the header sentence is the one Connections and Home show', () => {
    expect(headerSrc).toContain("${d.needsAttention} app${d.needsAttention === 1 ? ' needs' : 's need'} attention")
    expect(attention(0)).toBeNull()
    expect(attention(1)).toBe('1 app needs attention')
  })

  it('an active key for the app, its team or its owner serves it; an exhausted key and an out-of-scope key do not', async () => {
    const active = await view(world([{ project_id: APP, organization_id: null, owner_user_id: null, status: 'active', provider_slug: 'cursor', exhausted_until: null }]))
    expect(active.home).toBe(true)
    expect(active.connections.apps[0]!.fixAgent.state).toBe('ok')
    expect(active.connections.apps[0]!.github.state).toBe('ok')
    expect(active.header).toBeNull()

    const team = await view(world([{ project_id: null, organization_id: ORG, owner_user_id: null, status: 'active', provider_slug: 'cursor', exhausted_until: null }]))
    expect(team.home).toBe(true)
    expect(team.header).toBeNull()

    const owner = await view(world([{ project_id: null, organization_id: null, owner_user_id: OWNER, status: 'active', provider_slug: 'cursor', exhausted_until: null }]))
    expect(owner.home).toBe(true)
    expect(owner.connections.needsAttention).toBe(0)

    const exhausted = await view(world([{ project_id: APP, organization_id: null, owner_user_id: null, status: 'active', provider_slug: 'cursor', exhausted_until: LATER }]))
    expect(exhausted.home).toBe(false)
    expect(exhausted.connections.apps[0]!.fixAgent.state).toBe('problem')
    expect(exhausted.header).toBe('1 app needs attention')

    const elsewhere = await view(world([{ project_id: OTHER, organization_id: null, owner_user_id: STRANGER, status: 'active', provider_slug: 'cursor', exhausted_until: null }]))
    expect(elsewhere.home).toBe(false)
    expect(elsewhere.cursor.served.has(APP)).toBe(false)
    expect(elsewhere.connections.apps[0]!.fixAgent.state).toBe('problem')
    expect(elsewhere.header).toBe('1 app needs attention')
  })

  it('a failed key read keeps GitHub and says Cursor could not be checked, and a non-Cursor app is not looked up', async () => {
    const failed = await view(world(
      [{ project_id: APP, organization_id: null, owner_user_id: null, status: 'active', provider_slug: 'cursor', exhausted_until: null }],
      { failKeys: true },
    ))
    expect(failed.home).toBeUndefined()
    expect(failed.cursor.unknown).toBe(true)
    expect(failed.connections.apps[0]!.fixAgent).toMatchObject({ state: 'unknown', reason: 'Cursor availability could not be checked.' })
    expect(failed.connections.apps[0]!.github.state).toBe('ok')
    expect(failed.header).toBeNull()

    const db = world([], { failKeys: true, agent: 'claude_code' })
    const skipped = await cursorKeyAppsFor(db as never, [{ id: APP, organization_id: ORG, owner_id: OWNER, autofix_agent: 'claude_code' }], NOW.getTime())
    expect(skipped).toEqual({ served: new Set(), unknown: false })
    const none = await cursorKeyAppsFor(db as never, [], NOW.getTime())
    expect(none).toEqual({ served: new Set(), unknown: false })
  })
})
