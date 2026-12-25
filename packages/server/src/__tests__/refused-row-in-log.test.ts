/**
 * What Postgres says about a refused row or search quotes the row. The log and Sentry keep the
 * code, the table, the column and the rule, which is what an error is worked on with.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'

type Event = Record<string, any>
const sdk = vi.hoisted(() => ({ init: vi.fn(), captureException: vi.fn(), captureMessage: vi.fn() }))
vi.mock('npm:@sentry/deno@^9', () => sdk)
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))

let clean: (text: unknown) => string
let shared: typeof import('../../supabase/functions/api/shared.ts')
let beforeSend: (event: Event) => Event | null
let lines: string[]
beforeAll(async () => {
  vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'SENTRY_DSN_SERVER' ? 'https://a@o1.ingest.sentry.io/1' : undefined) } })
  clean = (await import('../../supabase/functions/_shared/clean-text.ts')).cleanText
  const sentry = await import('../../supabase/functions/_shared/sentry.ts')
  sentry.ensureSentry('api')
  beforeSend = sdk.init.mock.calls[0][0].beforeSend
  shared = await import('../../supabase/functions/api/shared.ts')
})
beforeEach(() => {
  lines = []
  sdk.captureException.mockClear()
  for (const kind of ['log', 'warn', 'error'] as const) vi.spyOn(console, kind).mockImplementation((line) => { lines.push(String(line)) })
})
afterEach(() => vi.restoreAllMocks())

describe('the texts of Postgres and PostgREST', () => {
  it.each([
    ['Failing row contains (3f0c, typed (words), someone).', 'Failing row contains (…)'],
    ['Key (project_id, email)=(3f0c, typed (words)) already exists.', 'Key (project_id, email)=(…) already exists.'],
    ['Key (project_id)=(typed) is not present in table "projects".', 'Key (project_id)=(…) is not present in table "projects".'],
    ['invalid input syntax for type uuid: "typed "words""', 'invalid input syntax for type uuid: "…"'],
    ['invalid input value for enum report_status: "typed"', 'invalid input value for enum report_status: "…"'],
    ['date/time field value out of range: "typed"', 'date/time field value out of range: "…"'],
    ['value "123456789012" is out of range for type integer', 'value "…" is out of range for type integer'],
    ['syntax error in tsquery: "typed words"', 'syntax error in tsquery: "…"'],
    ['"failed to parse logic tree ((title.ilike.%typed words%,x))" (line 1, column 9)', '"failed to parse logic tree (…)'],
    ['Key (lower(email))=(typed words) already exists.', 'Key (lower(email))=(…) already exists.'],
    ['Key (room, during)=(typed) conflicts with existing key (room, during)=(words).', 'Key (room, during)=(…) conflicts with existing key (room, during)=(…'],
    ['Token "typed" is invalid.', 'Token "…" is invalid.'],
    ['Expected ":", but found "typed".', 'Expected ":", but found "…".'],
    // Cut by the caller before it was logged.
    ['invalid input syntax for type uuid: "typed wor', 'invalid input syntax for type uuid: "…"'],
    ['Key (email)=(typed wor', 'Key (email)=(…'],
    // The stack below the message stays.
    ['Error: invalid input syntax for type uuid: "typed"\n    at read (file.ts:1:2)', 'Error: invalid input syntax for type uuid: "…"\n    at read (file.ts:1:2)'],
  ])('%s', (text, says) => {
    expect(clean(text)).toBe(says)
    expect(clean(says)).toBe(says)
  })

  it.each([
    'null value in column "title" of relation "reports" violates not-null constraint',
    'new row for relation "reports" violates check constraint "reports_status_check"',
    'duplicate key value violates unique constraint "byok_keys_label_key"',
    'insert or update on table "reports" violates foreign key constraint "reports_project_id_fkey"',
    'value too long for type character varying(5)',
    'permission denied for table organizations',
  ])('stays: %s', (text) => expect(clean(text)).toBe(text))
})

it('a detail of a shape not known here is left out, one that names a function or a count stays', async () => {
  const { dbDetail } = await import('../../supabase/functions/_shared/error-codes.ts')
  expect(dbDetail('The booking of typed words overlaps.')).toBe('(36 characters left out)')
  for (const known of [
    'Results contain 2 rows, application/vnd.pgrst.object+json requires 1 row',
    'Searched for the function public.add_note with parameter p_id, but no matches were found in the schema cache.',
    'Perhaps you meant to reference the column "reports.summary".', 'dashboard read: reports',
    'There is a column named "id" in table "r", but it cannot be referenced from this part of the query.',
    "Try changing 'users' to one of the following: 'users!owner_id', 'users!editor_id'. Find the desired relationship in the 'details' key.",
    'Array value must start with "{" or dimension information.',
  ]) expect(dbDetail(known)).toBe(known)
  expect(dbDetail('There is a column named "typed words" in table "r".')).toMatch(/characters left out/)
  expect(dbDetail(null)).toBeNull()
})

const refusedRow = {
  code: '23514', message: 'new row for relation "reports" violates check constraint "reports_status_check"',
  details: 'Failing row contains (3f0c, typed words, someone).', hint: null,
}
const answer = async (err: object, kind: 'dbError' | 'dbWriteError' | 'rpcError', path = '/v1/x') => {
  const app = new Hono()
  app.get('*', (c) => shared[kind](c as never, err as never))
  return app.request(path)
}

it.each(['dbError', 'rpcError'] as const)('%s: the event names the table, the rule and the code, not the row', async (kind) => {
  await answer(refusedRow, kind)
  const [err, ctx] = sdk.captureException.mock.calls[0] as [Error, Event]
  const event = beforeSend({ exception: { values: [{ type: err.name, value: err.message }] }, ...ctx })!
  expect(JSON.stringify([event, lines])).not.toContain('typed words')
  expect(event.exception.values[0].value).toBe(refusedRow.message)
  expect(event).toMatchObject({ tags: { db_code: '23514' }, extra: { pg_code: '23514', pg_details: 'Failing row contains (…)' } })
})

it('a refused value is a 400, and the log line does not repeat it', async () => {
  const res = await answer({ code: '22P02', message: 'invalid input value for enum report_status: "typed words"' }, 'dbWriteError')
  expect(res.status).toBe(400)
  expect(lines).toHaveLength(1)
  expect(JSON.parse(lines[0]!)).toMatchObject({ db_code: '22P02', err_message: 'invalid input value for enum report_status: "…"' })
})

it('an id in the address that is no UUID is still the caller\'s to correct', async () => {
  const wrong = { code: '22P02', message: 'invalid input syntax for type uuid: "typed words"' }
  expect((await answer(wrong, 'dbError', '/v1/reports/typed%20words')).status).toBe(400)
  expect((await answer(wrong, 'dbError', '/v1/reports')).status).toBe(500)
  expect(lines.join('\n')).not.toContain('"typed words')
})
