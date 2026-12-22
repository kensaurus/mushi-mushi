/**
 * Deleting a project deletes every file stored under it before its rows, and stops when a file
 * cannot be deleted (DPA 10.3): screenshots and replays, kept voice audio, design and QA captures,
 * app thumbnails, release kits and fine-tune exports. A fine-tune export also goes when its job ends
 * or is deleted. Driven through the real routes over an in-memory bucket store.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const ORG = '5000000a-0000-4000-8000-000000000000'
const P = '1000000a-0000-4000-8000-000000000000'
const OTHER = '1000000b-0000-4000-8000-000000000000'
const JOB = '3000000a-0000-4000-8000-000000000000'

/** bucket -> paths. A bucket that is not a key does not exist. */
let files: Map<string, Set<string>>
let refuse: (path: string) => 'error' | 'silent' | null
let onRemove: (path: string) => void
let db: FakeDb
let vendorStatus = 'succeeded'
let fileDeleteStatus = 200
/** What OpenAI answers a file delete per key ('down': unreachable); fileDeleteStatus for the rest. */
let byKey: Record<string, number | 'down'> = {}
let ourKey: string | undefined
let deleteKeys: string[] = []
let overBudget = false
let keyReadFails = false
let keySource = 'byok'

const bucket = (name: string) => ({
  async list(prefix: string, opts: { limit?: number } = {}) {
    const b = files.get(name)
    if (!b) return { data: null, error: { message: 'Bucket not found' } }
    const entries = new Map<string, { name: string; id: string | null }>()
    for (const path of [...b].sort()) {
      if (!path.startsWith(`${prefix}/`)) continue
      const [head, ...rest] = path.slice(prefix.length + 1).split('/')
      entries.set(head, { name: head, id: rest.length ? null : path })
    }
    return { data: [...entries.values()].slice(0, opts.limit ?? 100), error: null }
  },
  async remove(paths: string[]) {
    const b = files.get(name)
    if (!b) return { data: null, error: { message: 'Bucket not found' } }
    if (paths.some((p) => refuse(p) === 'error')) return { data: null, error: { message: 'storage down' } }
    const gone = paths.filter((p) => refuse(p) === null && b.delete(p))
    gone.forEach((p) => onRemove(p))
    return { data: gone.map((n) => ({ name: n })), error: null }
  },
})

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/byok.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveLlmKey: async () => {
    if (overBudget) {
      const { LlmBudgetExceededError } = await import('../../supabase/functions/_shared/llm-budget.ts')
      throw Object.assign(Object.create(LlmBudgetExceededError.prototype), { message: 'over budget' })
    }
    // As byok.ts: our key only when the app has none.
    return keySource === 'env' ? (ourKey ? { key: ourKey, source: 'env', hint: 'test' } : null) : { key: 'sk-app', source: 'byok', hint: 'test' }
  },
  resolveLlmKeys: async () => {
    if (keyReadFails) throw new Error('database down')
    return keySource === 'env' ? [] : [{ key: 'sk-app', source: 'byok', hint: 'test' }]
  },
}))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', 'admin')
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => (k === 'OPENAI_WEBHOOK_SECRET' ? 'hook' : k === 'OPENAI_API_KEY' ? ourKey : undefined) } }
  const { registerProjectsCrudRoutes } = await import('../../supabase/functions/api/routes/projects-crud.ts')
  const { registerFineTuningRoutes } = await import('../../supabase/functions/api/routes/fine-tuning.ts')
  app = new Hono()
  registerProjectsCrudRoutes(app as never)
  registerFineTuningRoutes(app as never)
}, 60_000)

const EXPORT = `fine-tune/${P}/${JOB}.jsonl`
const openai: string[] = []

beforeEach(() => {
  refuse = () => null
  onRemove = () => {}
  vendorStatus = 'succeeded'
  fileDeleteStatus = 200
  keySource = 'byok'
  byKey = {}
  ourKey = undefined
  deleteKeys = []
  overBudget = false
  keyReadFails = false
  openai.length = 0
  files = new Map([
    ['screenshots', new Set([`${P}/a.png`, `${P}/replays/a.json`, `${P}/no-report-points-here.png`, `${OTHER}/keep.png`])],
    ['voice-intake', new Set([`${P}/kept.webm`, `${OTHER}/keep.webm`])],
    ['ux-captures', new Set([`${P}/run1/home.png`, `${P}/run1/scorecard/a.png`, `${P}/baselines/home/desktop/1-ab.png`, `${OTHER}/run/keep.png`])],
    ['app-thumbnails', new Set([`${P}/home.png`, `${OTHER}/home.png`])],
    ['release-kits', new Set([`${P}/kit/shot-1.png`, `${P}/videos/app-video.mp4`])],
    ['mushi-private', new Set([EXPORT, `fine-tune/${OTHER}/keep.jsonl`])],
  ])
  db = makeFakeDb({
    projects: [{ id: P, name: 'App', slug: 'app', organization_id: ORG, owner_id: 'owner' }],
    organization_members: [{ organization_id: ORG, user_id: 'admin', role: 'admin', created_at: '2026-01-01' }],
    reports: [{ id: '2000000a-0000-4000-8000-000000000000', project_id: P, screenshot_path: `storage://supabase/screenshots/${P}/a.png`, custom_metadata: {} }],
    fine_tuning_jobs: [
      { id: JOB, project_id: P, base_model: 'openai:gpt-4o-mini', status: 'training', export_storage_path: EXPORT, metrics: { vendor: 'openai', vendor_job_id: 'ft-1', vendor_file_id: 'file-1' } },
    ],
  })
  ;(db as unknown as { storage: unknown }).storage = { from: bucket }
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    openai.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`)
    if (init?.method === 'DELETE') {
      deleteKeys.push(new Headers(init.headers).get('authorization')!.replace('Bearer ', ''))
      const answer = byKey[new Headers(init.headers).get('authorization')!.replace('Bearer ', '')] ?? fileDeleteStatus
      if (answer === 'down') throw new Error('unreachable')
      return Response.json({}, { status: answer })
    }
    return Response.json({ status: vendorStatus, fine_tuned_model: 'ft:m', deleted: true })
  })
})

const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await app.request(path, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, text: await res.text() }
}
const del = () => call('DELETE', `/v1/admin/projects/${P}`, { confirm_slug: 'app' })
const left = (id = P) => [...files].flatMap(([b, paths]) => [...paths].filter((p) => p.includes(id)).map((p) => `${b}/${p}`))
const projectThere = () => db.table('projects').some((p) => p.id === P)

describe('deleting a project', () => {
  it('deletes every file stored under it, in every bucket, and no other project’s', async () => {
    const others = left(OTHER)
    expect((await del()).status).toBe(200)
    expect(left()).toEqual([])
    expect(left(OTHER)).toEqual(others)
    expect(projectThere()).toBe(false)
  })

  it('deletes the files while the project row is still there', async () => {
    const rowThere: boolean[] = []
    onRemove = () => rowThere.push(projectThere())
    await del()
    expect(rowThere.length).toBeGreaterThanOrEqual(10)
    expect(rowThere.every(Boolean)).toBe(true)
  })

  it.each([
    ['voice-intake', `${P}/kept.webm`],
    ['ux-captures', `${P}/run1/scorecard/a.png`],
    ['mushi-private', EXPORT],
  ])('stops and keeps the project when a file in %s cannot be deleted, and a retry finishes', async (_bucket, path) => {
    for (const how of ['error', 'silent'] as const) {
      refuse = (p) => (p === path ? how : null)
      const res = await del()
      expect(res.status).toBe(503)
      expect(res.text).toContain('FILE_REMOVAL_FAILED')
      expect(projectThere()).toBe(true)
    }
    refuse = () => null
    expect((await del()).status).toBe(200)
    expect(left()).toEqual([])
  })

  it('an app on legal hold keeps its row and every file, and nothing is audited as deleted', async () => {
    db.table('project_retention_policies').push({ project_id: P, legal_hold: true })
    const before = left()
    const res = await del()
    expect(res.status).toBe(409)
    expect(res.text).toContain('LEGAL_HOLD')
    expect(left()).toEqual(before)
    expect(projectThere()).toBe(true)
    expect(openai).toEqual([])
    expect(db.table('audit_logs')).toHaveLength(0)
  })

  // MB-104: a hold that cannot be read still keeps everything, but is not called a hold.
  it('a hold that cannot be read keeps the app and its files, and says the check failed', async () => {
    Object.assign(db.options, { failRead: (t: string) => (t === 'project_retention_policies' ? 'db down' : null) })
    const before = left()
    const res = await del()
    expect(res.status).toBe(503)
    expect(res.text).toContain('LEGAL_HOLD_UNREADABLE')
    expect(res.text).not.toContain('is on legal hold')
    expect(left()).toEqual(before)
    expect(projectThere()).toBe(true)
    expect(openai).toEqual([])
    expect(db.table('audit_logs')).toHaveLength(0)
  })

  it('says why when the database refuses an app on legal hold', async () => {
    const from = db.from.bind(db)
    ;(db as unknown as { from: unknown }).from = (t: string) => {
      const q = from(t)
      if (t === 'projects') (q as unknown as { delete: unknown }).delete = () => ({ eq: async () => ({ error: { message: 'LEGAL_HOLD: app is on hold' } }) })
      return q
    }
    const res = await del()
    expect(res.status).toBe(409)
    expect(res.text).toContain('LEGAL_HOLD')
  })

  it('a bucket this server never created holds nothing to delete', async () => {
    files.delete('mushi-private')
    files.delete('release-kits')
    expect((await del()).status).toBe(200)
  })

  it('a file that arrives while the project is being deleted goes too', async () => {
    onRemove = (p) => {
      if (p.endsWith('.jsonl')) files.get('voice-intake')!.add(`${P}/late.webm`)
    }
    expect((await del()).status).toBe(200)
    expect(left()).toEqual([])
  })

  it('more than one page of files all go', async () => {
    for (let i = 0; i < 2300; i++) files.get('ux-captures')!.add(`${P}/big/${String(i).padStart(5, '0')}.png`)
    expect((await del()).status).toBe(200)
    expect(left()).toEqual([])
  })
})

describe('OpenAI’s copy of the training file, when the project is deleted', () => {
  it('is deleted after its job is cancelled, before any row goes', async () => {
    expect((await del()).status).toBe(200)
    expect(openai).toEqual(['POST /v1/fine_tuning/jobs/ft-1/cancel', 'DELETE /v1/files/file-1'])
  })

  it('that OpenAI cannot delete right now stops the project delete, and a retry finishes', async () => {
    fileDeleteStatus = 503
    const res = await del()
    expect(res.status).toBe(503)
    expect(res.text).toContain('FILE_REMOVAL_FAILED')
    expect(projectThere()).toBe(true)
    expect(left().length).toBe(11)
    fileDeleteStatus = 404
    expect((await del()).status).toBe(200)
  })

  it('behind the customer’s own refused key does not block the delete, and the answer says so', async () => {
    fileDeleteStatus = 401
    const res = await del()
    expect(res.status).toBe(200)
    expect(JSON.parse(res.text).data.training_files_left).toBe(1)
    expect(projectThere()).toBe(false)
  })

  it('behind our own refused key does block it: that copy is ours to delete', async () => {
    fileDeleteStatus = 401
    keySource = 'env'
    ourKey = 'sk-ours'
    expect((await del()).status).toBe(503)
    expect(projectThere()).toBe(true)
  })

  it.each(['env', 'byok'])('is deleted when the app is over its AI budget (%s key): a delete is not an AI call', async (source) => {
    keySource = source
    if (source === 'env') ourKey = 'sk-ours'
    overBudget = true
    const res = await del()
    expect(res.status).toBe(200)
    expect(openai).toContain('DELETE /v1/files/file-1')
    expect(JSON.parse(res.text).data.training_files_left).toBeUndefined()
  })

  it.each([404, 401, 403])('that we uploaded before the app added its key is deleted with ours (the app’s key gets %i)', async (status) => {
    ourKey = 'sk-ours'
    byKey = { 'sk-app': status, 'sk-ours': 200 }
    const res = await del()
    expect(res.status).toBe(200)
    expect(openai.filter((c) => c.startsWith('DELETE'))).toHaveLength(2)
    expect(JSON.parse(res.text).data.training_files_left).toBeUndefined()
  })

  it('is gone when both keys say 404', async () => {
    ourKey = 'sk-ours'
    byKey = { 'sk-app': 404, 'sk-ours': 404 }
    const res = await del()
    expect(res.status).toBe(200)
    expect(openai.filter((c) => c.startsWith('DELETE'))).toHaveLength(2)
    expect(JSON.parse(res.text).data.training_files_left).toBeUndefined()
  })

  it.each<number | 'down'>(['down', 500, 401])('that our key cannot check (%s) keeps the app, and a retry finishes', async (answer) => {
    ourKey = 'sk-ours'
    byKey = { 'sk-app': 404, 'sk-ours': answer }
    expect((await del()).status).toBe(503)
    expect(projectThere()).toBe(true)
    expect((db.table('fine_tuning_jobs')[0].metrics as Record<string, unknown>).vendor_file_deleted_at).toBeUndefined()
    byKey['sk-ours'] = 200
    expect((await del()).status).toBe(200)
  })

  it('whose app key cannot be read keeps the app', async () => {
    ourKey = 'sk-ours'
    keyReadFails = true
    expect((await del()).status).toBe(503)
    expect(openai).toEqual([])
    expect(projectThere()).toBe(true)
  })

  describe('with the uploader kept on the job (MB-111)', () => {
    const uploadedWith = async (owner: 'ours' | 'app', key: string) => {
      const { keyFingerprint } = await import('../../supabase/functions/_shared/fine-tune-files.ts')
      const job = db.table('fine_tuning_jobs')[0] as { metrics: Record<string, unknown> }
      job.metrics.vendor_file_key = { owner, hash: await keyFingerprint(key) }
    }
    const deletesWith = () => deleteKeys.slice()

    it('uploaded by us, then the app added a key: deleted with ours only', async () => {
      ourKey = 'sk-ours'
      await uploadedWith('ours', 'sk-ours')
      byKey = { 'sk-app': 404, 'sk-ours': 200 }
      const res = await del()
      expect(res.status).toBe(200)
      expect(deletesWith()).toEqual(['sk-ours'])
      expect(JSON.parse(res.text).data.training_files_left).toBeUndefined()
    })

    it('uploaded with the app’s key, then that key was removed: never counted as deleted, the app still goes', async () => {
      ourKey = 'sk-ours'
      keySource = 'env'
      await uploadedWith('app', 'sk-app-removed')
      byKey = { 'sk-ours': 404 }
      const res = await del()
      expect(res.status).toBe(200)
      expect(deletesWith()).toEqual([])
      expect(JSON.parse(res.text).data.training_files_left).toBe(1)
    })

    it('uploaded with a key the app has since replaced: a 404 from the new key is not counted as deleted', async () => {
      ourKey = 'sk-ours'
      await uploadedWith('app', 'sk-app-old')
      byKey = { 'sk-app': 404 }
      const res = await del()
      expect(res.status).toBe(200)
      expect(deletesWith()).toEqual(['sk-app'])
      expect(JSON.parse(res.text).data.training_files_left).toBe(1)
    })

    it('uploaded with the app’s key: its 404 means gone, and ours is never asked', async () => {
      ourKey = 'sk-ours'
      await uploadedWith('app', 'sk-app')
      byKey = { 'sk-app': 404, 'sk-ours': 200 }
      const res = await del()
      expect(res.status).toBe(200)
      expect(deletesWith()).toEqual(['sk-app'])
      expect(JSON.parse(res.text).data.training_files_left).toBeUndefined()
    })

    it('uploaded by us, and our key unreachable: retry, and the app stays', async () => {
      ourKey = 'sk-ours'
      await uploadedWith('ours', 'sk-ours')
      byKey = { 'sk-ours': 'down' }
      expect((await del()).status).toBe(503)
      expect(projectThere()).toBe(true)
    })

    it('records the uploader at submit', async () => {
      const { uploaderRecord, keyFingerprint } = await import('../../supabase/functions/_shared/fine-tune-files.ts')
      ourKey = 'sk-ours'
      expect(await uploaderRecord('sk-ours')).toEqual({ owner: 'ours', hash: await keyFingerprint('sk-ours') })
      expect(await uploaderRecord('sk-app')).toEqual({ owner: 'app', hash: await keyFingerprint('sk-app') })
      expect((await keyFingerprint('sk-app')).length).toBe(16)
      const fns = join(__dirname, '../../supabase/functions')
      expect(readFileSync(join(fns, '_shared/fine-tune-vendor.ts'), 'utf8')).toMatch(/vendor_file_key: await uploaderRecord\(apiKey\)/)
    })
  })

  it('is not asked for twice', async () => {
    const job = db.table('fine_tuning_jobs')[0] as { metrics: Record<string, unknown> }
    job.metrics.vendor_file_deleted_at = '2026-12-07T00:00:00Z'
    expect((await del()).status).toBe(200)
    expect(openai).toEqual([])
  })
})

describe('the list of project buckets', () => {
  it('covers every bucket the migrations create or the code names', async () => {
    const { PROJECT_FILE_FOLDERS } = await import('../../supabase/functions/_shared/project-files.ts')
    const dir = join(__dirname, '../../supabase/migrations')
    const created = new Set<string>()
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql'))) {
      for (const m of readFileSync(join(dir, f), 'utf8').matchAll(/^\s*insert into storage\.buckets[^;]*?(?:values|select)\s*\(?\s*'([a-z0-9-]+)'/gim)) created.add(m[1])
    }
    expect(created.size).toBeGreaterThanOrEqual(5)
    // Buckets made by hand are only named in code. qa-evidence: paths are recorded, but nothing uploads.
    const fns = join(__dirname, '../../supabase/functions')
    for (const f of readdirSync(fns, { recursive: true, encoding: 'utf8' }).filter((n) => n.endsWith('.ts') && !n.includes('node_modules'))) {
      for (const m of readFileSync(join(fns, f), 'utf8').matchAll(/\.storage\s*\.from\('([a-z0-9-]+)'\)/g)) if (m[1] !== 'qa-evidence') created.add(m[1])
    }
    expect([...created].filter((b) => !(b in PROJECT_FILE_FOLDERS))).toEqual([])
  })
})

describe('a fine-tune export file', () => {
  const job = () => db.table('fine_tuning_jobs').find((j) => j.id === JOB) as Record<string, unknown> | undefined
  const exportThere = () => files.get('mushi-private')!.has(EXPORT)
  const poll = () => call('POST', `/v1/admin/fine-tuning/${JOB}/poll`)

  it.each([['succeeded', 'trained'], ['failed', 'failed'], ['cancelled', 'failed']])('goes when the check sees the job %s', async (vendor, status) => {
    vendorStatus = vendor
    expect((await poll()).status).toBe(200)
    expect(exportThere()).toBe(false)
    expect(job()).toMatchObject({ status, export_storage_path: null })
  })

  it('stays while the job runs', async () => {
    vendorStatus = 'running'
    await poll()
    expect(exportThere()).toBe(true)
  })

  it('that cannot be deleted leaves the job open, so the next check tries again', async () => {
    refuse = () => 'error'
    expect((await poll()).status).toBe(500)
    expect(job()).toMatchObject({ status: 'training', export_storage_path: EXPORT })
    refuse = () => null
    expect((await poll()).status).toBe(200)
    expect(exportThere()).toBe(false)
    expect(job()).toMatchObject({ status: 'trained' })
  })

  it('and OpenAI’s copy go when the webhook ends the job', async () => {
    const res = await call('POST', '/v1/webhooks/fine-tuning/openai', { type: 'fine_tuning.job.succeeded', data: { id: 'ft-1', fine_tuned_model: 'ft:m' } }, { 'x-openai-signature': 'hook' })
    expect(res.status).toBe(200)
    expect(exportThere()).toBe(false)
    expect(openai).toContain('DELETE /v1/files/file-1')
    expect(job()).toMatchObject({ status: 'trained' })
  })

  it('at OpenAI is not recorded as deleted by the webhook on the app’s 404 alone', async () => {
    ourKey = 'sk-ours'
    byKey = { 'sk-app': 404, 'sk-ours': 500 }
    await call('POST', '/v1/webhooks/fine-tuning/openai', { type: 'fine_tuning.job.succeeded', data: { id: 'ft-1', fine_tuned_model: 'ft:m' } }, { 'x-openai-signature': 'hook' })
    const metrics = db.table('fine_tuning_jobs')[0].metrics as Record<string, unknown>
    expect(metrics.vendor_file_deleted_at).toBeUndefined()
    expect(metrics.vendor_file_delete_error).toBe('HTTP 500')
  })

  it('is kept while the app is on legal hold: the job still ends, and the job cannot be deleted', async () => {
    db.table('project_retention_policies').push({ project_id: P, legal_hold: true })
    expect((await poll()).status).toBe(200)
    expect(job()).toMatchObject({ status: 'trained', export_storage_path: EXPORT })
    const res = await call('DELETE', `/v1/admin/fine-tuning/${JOB}`)
    expect(res.status).toBe(409)
    expect(res.text).toContain('LEGAL_HOLD')
    expect(exportThere()).toBe(true)
    expect(job()).toBeDefined()
  })

  it('goes before its job row is deleted, and a failure keeps the row', async () => {
    refuse = () => 'error'
    expect((await call('DELETE', `/v1/admin/fine-tuning/${JOB}`)).status).toBe(503)
    expect(job()).toBeDefined()
    refuse = () => null
    expect((await call('DELETE', `/v1/admin/fine-tuning/${JOB}`)).status).toBe(200)
    expect(exportThere()).toBe(false)
    expect(job()).toBeUndefined()
  })
})
