/**
 * FILE: packages/server/src/__tests__/mcp-tasks-viewer.test.ts
 * PURPOSE: Security review r5, H2. The hosted MCP's tasks/cancel and tasks/update change rows
 *          with the service role (_shared/mcp-tasks.ts): cancel a fix job, confirm or cancel a voice
 *          session. A viewer reads tasks and changes none; a member changes them. tasks/update and
 *          tasks/cancel also need the mcp:write scope (mcp/index.ts handleTasksMethod).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { createSupabaseTaskStore } from '../../supabase/functions/_shared/mcp-tasks.ts'

const ORG = 'a0000000-0000-4000-8000-0000000000a1'
const APP = 'b0000000-0000-4000-8000-000000000001'
const OWNER = 'c0000000-0000-4000-8000-000000000001'
const VIEWER = 'c0000000-0000-4000-8000-000000000004'
const TEAM_VIEWER = 'c0000000-0000-4000-8000-000000000005'
const MEMBER = 'c0000000-0000-4000-8000-000000000006'
/** Not on the team; an ADMIN app row (migration 20261216190100: reads only). */
const GUEST_ADMIN = 'c0000000-0000-4000-8000-000000000007'
const JOB = 'd0000000-0000-4000-8000-000000000001'
const SESSION = 'e0000000-0000-4000-8000-000000000001'

function db() {
  return makeFakeDb({
    projects: [{ id: APP, owner_id: OWNER, organization_id: ORG }],
    organization_members: [
      { organization_id: ORG, user_id: OWNER, role: 'owner' },
      { organization_id: ORG, user_id: TEAM_VIEWER, role: 'viewer' },
      { organization_id: ORG, user_id: MEMBER, role: 'member' },
    ],
    project_members: [{ project_id: APP, user_id: VIEWER, role: 'viewer' }, { project_id: APP, user_id: GUEST_ADMIN, role: 'admin' }],
    fix_dispatch_jobs: [{ id: JOB, project_id: APP, report_id: null, status: 'queued', created_at: '2026-12-10T00:00:00Z' }],
    voice_intake_sessions: [{ id: SESSION, project_id: APP, report_id: null, status: 'awaiting_confirm' }],
  })
}

describe('hosted MCP tasks: a viewer reads, never cancels or confirms', () => {
  for (const [who, user] of [['a viewer of the app', VIEWER], ['a team viewer', TEAM_VIEWER], ['a guest with an admin app row', GUEST_ADMIN]] as const) {
    it(`${who}: reads the job and the session, cancels and confirms nothing`, async () => {
      const d = db()
      const store = createSupabaseTaskStore({ db: d as never, ownerUserId: user })
      expect((await store.getJob(JOB))?.id).toBe(JOB)
      expect((await store.getVoiceSession(SESSION))?.id).toBe(SESSION)
      expect(await store.cancelJob(JOB, 'x')).toBeNull()
      expect(await store.transitionVoiceSession(SESSION, 'confirmed', user)).toBe(false)
      expect(await store.transitionVoiceSession(SESSION, 'cancelled', user)).toBe(false)
      expect(d.table('fix_dispatch_jobs')[0]).toMatchObject({ status: 'queued' })
      expect(d.table('voice_intake_sessions')[0]).toMatchObject({ status: 'awaiting_confirm' })
    })
  }

  it('a team member cancels the job and confirms the session', async () => {
    const d = db()
    const store = createSupabaseTaskStore({ db: d as never, ownerUserId: MEMBER })
    expect((await store.cancelJob(JOB, 'stop'))?.status).toBe('cancelled')
    expect(await store.transitionVoiceSession(SESSION, 'confirmed', MEMBER)).toBe(true)
  })

  // Round 4, C1: a ?project= pin narrows the reach and never grants (console JWT or account key).
  for (const [who, user] of [['a viewer of the app', VIEWER], ['a team viewer', TEAM_VIEWER], ['a guest with an admin app row', GUEST_ADMIN]] as const) {
    it(`${who}, pinned to the app (?project=), still cancels and confirms nothing`, async () => {
      const d = db()
      const store = createSupabaseTaskStore({ db: d as never, ownerUserId: user, projectIdHint: APP })
      expect((await store.getJob(JOB))?.id).toBe(JOB)
      expect(await store.cancelJob(JOB, 'x')).toBeNull()
      expect(await store.transitionVoiceSession(SESSION, 'cancelled', user)).toBe(false)
      expect(d.table('fix_dispatch_jobs')[0]).toMatchObject({ status: 'queued' })
      expect(d.table('voice_intake_sessions')[0]).toMatchObject({ status: 'awaiting_confirm' })
    })
  }

  it('a key bound to the app acts as its owner, as before; pinned elsewhere it reaches nothing', async () => {
    const d = db()
    const bound = createSupabaseTaskStore({ db: d as never, ownerUserId: VIEWER, boundProjectId: APP })
    expect((await bound.cancelJob(JOB, 'stop'))?.status).toBe('cancelled')
    const other = createSupabaseTaskStore({ db: db() as never, ownerUserId: MEMBER, projectIdHint: 'b0000000-0000-4000-8000-0000000000ff' })
    expect(await other.getJob(JOB)).toBeNull()
  })

  it('a pinned team member cancels', async () => {
    const store = createSupabaseTaskStore({ db: db() as never, ownerUserId: MEMBER, projectIdHint: APP })
    expect((await store.cancelJob(JOB, 'stop'))?.status).toBe('cancelled')
  })

  it('only a key bound to one project skips the role check (mcp/index.ts taskStoreFor)', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/mcp/index.ts'), 'utf8')
    expect(src).toContain('const bound = ctx.apiKeyId && ctx.projectIdHint && !ctx.pinnedProjectId ? ctx.projectIdHint : undefined')
  })

  it('an account key limited to some apps moves and reads only what belongs to those', async () => {
    const elsewhere = db()
    const outside = createSupabaseTaskStore({ db: elsewhere as never, ownerUserId: OWNER, onlyProjectIds: ['b0000000-0000-4000-8000-0000000000ff'] })
    expect(await outside.getJob(JOB)).toBeNull()
    expect(await outside.getVoiceSession(SESSION)).toBeNull()
    expect(await outside.cancelJob(JOB, 'x')).toBeNull()
    expect(await outside.transitionVoiceSession(SESSION, 'cancelled', OWNER)).toBe(false)
    expect(elsewhere.table('fix_dispatch_jobs')[0]).toMatchObject({ status: 'queued' })
    expect(elsewhere.table('voice_intake_sessions')[0]).toMatchObject({ status: 'awaiting_confirm' })
    const inside = createSupabaseTaskStore({ db: db() as never, ownerUserId: OWNER, onlyProjectIds: [APP] })
    expect((await inside.cancelJob(JOB, 'stop'))?.status).toBe('cancelled')
  })

  it('the hosted handler passes the key\'s own limit on', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/mcp/index.ts'), 'utf8')
    expect(src).toContain('onlyProjectIds: ctx.onlyProjectIds')
    expect(src).toContain('onlyProjectIds: row.allowed_project_ids ?? undefined')
  })

  it('a stranger cannot move a session by its id alone', async () => {
    const d = db()
    const store = createSupabaseTaskStore({ db: d as never, ownerUserId: 'c0000000-0000-4000-8000-0000000000ff' })
    expect(await store.transitionVoiceSession(SESSION, 'cancelled', 'x')).toBe(false)
    expect(d.table('voice_intake_sessions')[0]).toMatchObject({ status: 'awaiting_confirm' })
  })

  it('tasks/update and tasks/cancel need mcp:write in the hosted handler', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/mcp/index.ts'), 'utf8')
    const start = src.indexOf('async function handleTasksMethod')
    const body = src.slice(start, start + 1600)
    expect(body).toContain("if (method !== 'tasks/get' && !isToolGrantedToScope('mcp:write', effectiveScope(ctx)))")
  })
})
