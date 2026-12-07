/**
 * Screenshot and replay links: signed when the report is read, for at most an
 * hour, after the route's access check, and never stored or sent out of Mushi.
 * A stored link outlives a member's access; a link in Slack, a packet or a
 * model call is a copy nobody can take back.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/storage.ts', () => ({ getStorageAdapter: async () => ({}), getStorageSettings: async () => null }))
vi.stubGlobal('Deno', { env: { get: () => undefined, toObject: () => ({}) } })
const { signStoredObject, readStoredImage, REPORT_OBJECT_LINK_MAX_SECS } = await import('../../supabase/functions/_shared/report-objects.ts')

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')
const files: Array<{ rel: string; text: string }> = []
const walk = (dir: string) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) {
      if (name !== 'node_modules') walk(p)
    } else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) {
      files.push({ rel: relative(FUNCTIONS, p).replace(/\\/g, '/'), text: readFileSync(p, 'utf8') })
    }
  }
}
walk(FUNCTIONS)
const read = (rel: string) => files.find((f) => f.rel === rel)!.text

function storage(over: { sign?: (key: string, ttl: number) => unknown; download?: () => unknown } = {}) {
  const ttls: number[] = []
  const db = {
    storage: {
      from: () => ({
        createSignedUrl: async (key: string, ttl: number) => (ttls.push(ttl), over.sign ? over.sign(key, ttl) : { data: { signedUrl: `https://x.supabase.co/storage/v1/object/sign/screenshots/${key}?token=t` }, error: null }),
        download: async () => (over.download ? over.download() : { data: new Blob([new Uint8Array([1, 2, 3])]), error: null }),
      }),
    },
  }
  return { db: db as never, ttls }
}

describe('signing on read', () => {
  it('signs for at most an hour, however long the caller asks for', async () => {
    const { db, ttls } = storage()
    expect(await signStoredObject(db, 'p', 'storage://supabase/screenshots/p/a.png')).toContain('/object/sign/')
    await signStoredObject(db, 'p', 'storage://supabase/screenshots/p/a.png', 220_752_000)
    await signStoredObject(db, 'p', 'storage://supabase/screenshots/p/a.png', 1)
    expect(ttls).toEqual([REPORT_OBJECT_LINK_MAX_SECS, 3600, 60])
  })

  it('no path, a bad path or a failed signature is null, never a guess', async () => {
    const { db } = storage({ sign: () => ({ data: null, error: { message: 'no' } }) })
    for (const p of [null, '', 'https://x/y.png', 'storage://supabase/screenshots/../a.png', 'storage://supabase/screenshots/p/a.png']) expect(await signStoredObject(db, 'p', p)).toBeNull()
  })

  it('the AI image check gets bytes, and nothing over 5 MB', async () => {
    expect(await readStoredImage(storage().db, 'p', 'storage://supabase/screenshots/p/a.png')).toMatchObject({ mediaType: 'image/png', bytes: new Uint8Array([1, 2, 3]) })
    expect(await readStoredImage(storage({ download: () => ({ data: new Blob([new Uint8Array(5_000_001)]), error: null }) }).db, 'p', 'storage://supabase/screenshots/p/a.jpg')).toBeNull()
  })
})

describe('no long or stored links', () => {
  it('nothing signs a link for years, and an upload makes no link', () => {
    for (const f of files) expect(f.text, f.rel).not.toMatch(/220_?752_?000|31_?536_?000\s*\*/)
    const upload = read('_shared/storage.ts')
    expect(upload).not.toMatch(/signed: true/)
    expect(upload).toMatch(/url: null/)
  })

  it('ingest stores the path, never a link', () => {
    expect(read('api/helpers.ts')).not.toMatch(/screenshot_url\s*:/)
  })

  it('report reads sign from the path', () => {
    expect(read('api/routes/reports.ts')).toMatch(/screenshot_url: await signStoredObject\(db, data\.project_id as string, data\.screenshot_path/)
    expect(read('api/routes/sync.ts').match(/signStoredObject\(/g)).toHaveLength(1)
  })
})

describe('nothing that leaves Mushi carries a screenshot link', () => {
  // Text that goes to Slack, Teams, Discord, GitHub, issue trackers, email, plugins, agents or a model.
  const OUTBOUND = [
    '_shared/slack.ts', '_shared/teams.ts', '_shared/discord.ts', '_shared/team-notify.ts', '_shared/github-pr.ts',
    '_shared/plugins.ts', '_shared/integrations.ts', '_shared/email.ts', '_shared/reporter-email.ts', '_shared/notifications.ts',
    '_shared/fix-packet.ts', '_shared/skill-packet.ts', '_shared/nl-query.ts', 'fast-filter/index.ts', 'classify-report/index.ts',
    'api/routes/work.ts', 'api/routes/report-agent-context.ts', 'api/routes/skills.ts',
  ]
  it.each(OUTBOUND)('%s', (rel) => {
    const text = read(rel)
    expect(text).not.toMatch(/\bscreenshot_url\b(?!` straight)/)
    expect(text).not.toMatch(/createSignedUrl|signStoredObject|\/object\/sign\//)
  })

  it('the Slack report card has no picture', () => {
    expect(read('_shared/slack.ts')).not.toMatch(/image_url: payload\.screenshot/)
  })
})

describe('deleting a report deletes its files first', () => {
  // Reports the server made a moment earlier and drops on a race or a failure. Only the SDK ingest
  // (api/helpers.ts) stores screenshots and replays, so these rows have none.
  const NO_FILES: Record<string, string> = {
    '_shared/cloudwatch-ingest.ts': 'a CloudWatch alarm report that lost a race or failed to link',
    '_shared/modernization-dispatch-db.ts': 'a modernization report whose dispatch failed',
    '_shared/sentry-ingest.ts': 'a Sentry issue report that lost the link race',
    'api/routes/ux-runs.ts': 'a UX run report that lost the link race',
    'skill-runs/index.ts': 'a skill run report taken back to be filed again',
  }
  it('every delete of report rows removes the stored files first, or is listed with a reason', () => {
    const deleting = files.filter((f) => /from\(\s*['"]reports['"]\s*\)\s*\.delete\(/.test(f.text)).map((f) => f.rel)
    const unlisted = deleting.filter((rel) => !NO_FILES[rel] && !/deleteStoredObject|deleteProjectScreenshots/.test(read(rel)))
    expect(unlisted).toEqual([])
    for (const rel of Object.keys(NO_FILES)) expect(deleting, `${rel} no longer deletes reports; drop it from the list`).toContain(rel)
  })
})
