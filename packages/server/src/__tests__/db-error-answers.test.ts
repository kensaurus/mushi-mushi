/**
 * What the database says belongs in our log, not in an answer: a caller reads
 * one plain sentence (dbError / dbErrorAs in api/shared.ts).
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

const API = join(__dirname, '../../supabase/functions/api')
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [join(dir, e.name)] : [],
  )

/** A database error's own text in an answer: `message: error.message`, `error: insErr.message`, `detail: …`. */
const RAW = [
  /'DB_ERROR',\s*(?:message:\s*)?(?!['"`]|SAFE_|NO_AGENT_UNREADABLE\b)\w[\w.?]*(?:\s*\?\?[^,}]*)?\s*[,})]/g,
  /c\.json\(\s*\{[^;]{0,120}?\b(?:message|error|detail):\s*(?:error|\w*Err|\w*Error|(?!body|parsed)\w+\.error)\??\.message\b/g,
  /\b(?:jsonError|jsonErr|err|bad)\(c, '[A-Z_]+', [^;\n]{0,90}?\b(?:err|e|error|\w*Err)\??\.message\b[^;\n]*, 50[0-9]\)/g,
  /\bString\(err\)[^;\n]{0,20}\} \}, 500\)/g,
]

describe('database errors in API answers', () => {
  it('no route sends the raw text of a database error', () => {
    const found = files(API).flatMap((f) => {
      const src = readFileSync(f, 'utf8')
      return RAW.flatMap((re) => [...src.matchAll(re)].map((m) => `${f.slice(API.length + 1)}:${src.slice(0, m.index).split('\n').length} ${m[0].replace(/\s+/g, ' ')}`))
    })
    expect(found).toEqual([])
  })

  it('every error answer says something: no code without a message', () => {
    const bare = files(API).flatMap((f) => {
      const src = readFileSync(f, 'utf8')
      return [...src.matchAll(/error:\s*\{(?=[^{}]*\bcode:\s*['\w])(?![^{}]*(?:\bmessage\b|\.\.\.))[^{}?]*\}/g)].map((m) => `${f.slice(API.length + 1)}:${src.slice(0, m.index).split('\n').length} ${m[0]}`)
    })
    expect(bare).toEqual([])
  })

  it('dbErrorAs answers the route\'s own code and sentence, and logs the rest', async () => {
    ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
    const { dbErrorAs } = await import('../../supabase/functions/api/shared.ts')
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const c = { get: () => undefined, req: { path: '/x', method: 'POST' }, json: (body: unknown, status: number) => ({ body, status }) }
    const res = dbErrorAs(c as never, { code: '23514', message: 'violates check constraint "x_y"' }, 'NOT_SAVED', 'It was not saved.')
    expect(res).toEqual({ status: 500, body: { ok: false, error: { code: 'NOT_SAVED', message: 'It was not saved.' } } })
    expect(String(logged.mock.calls[0]?.[0])).toContain('x_y')
    logged.mockRestore()
  })

  it('dbWriteError: a value the table refuses is a 400, anything else stays our error', async () => {
    ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
    const { dbWriteError } = await import('../../supabase/functions/api/shared.ts')
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const c = { get: () => undefined, req: { path: '/x', method: 'PUT' }, json: (body: unknown, status: number) => ({ body, status }) }
    for (const code of ['23514', '23502', '22P02', '22003', '22001']) {
      const res = dbWriteError(c as never, { code, message: 'violates check constraint "x_y"' }) as unknown as { status: number; body: { error: { code: string; message: string } } }
      expect(res.status).toBe(400)
      expect(res.body.error.code).toBe('VALIDATION_ERROR')
      expect(res.body.error.message).not.toContain('x_y')
    }
    expect(String(warned.mock.calls[0]?.[0])).toContain('x_y')
    expect(dbWriteError(c as never, { code: '42501', message: 'permission denied' }).status).toBe(500)
    warned.mockRestore()
    logged.mockRestore()
  })

  it('an id in the address that is not a UUID is a 400; one of our own and any other bad value in a read stays our error', async () => {
    ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
    const { dbError } = await import('../../supabase/functions/api/shared.ts')
    const quiet = [vi.spyOn(console, 'warn').mockImplementation(() => {}), vi.spyOn(console, 'error').mockImplementation(() => {})]
    const c = { get: () => undefined, req: { path: '/x', method: 'GET', url: 'https://h/x/a%20bc?id=q' }, json: (body: unknown, status: number) => ({ body, status }) }
    expect(dbError(c as never, { code: '22P02', message: 'invalid input syntax for type uuid: "a bc"' })).toEqual({
      status: 400,
      body: { ok: false, error: { code: 'VALIDATION_ERROR', message: 'One of the ids is not a valid UUID.' } },
    })
    for (const ours of ['', 'undefined']) {
      expect(dbError(c as never, { code: '22P02', message: `invalid input syntax for type uuid: "${ours}"` }).status).toBe(500)
    }
    expect(dbError(c as never, { code: '22P02', message: 'invalid input value for enum report_status: "x"' }).status).toBe(500)
    for (const spy of quiet) spy.mockRestore()
  })

  it.each([
    ['public.ts', 5], ['reporter-inbox.ts', 2], ['reporter-feature-board.ts', 1], ['sync.ts', 5], ['fix-dispatch.ts', 3],
  ])('%s checks the id in the path before it reads anything', (file, count) => {
    const src = readFileSync(join(API, 'routes', file), 'utf8')
    expect(src.match(/if \(!idParam\.ok\) return idParam\.error/g)?.length).toBe(count)
  })
})
