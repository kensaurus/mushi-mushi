/**
 * Classifier tests for _shared/error-codes.ts. They lived beside the module as
 * a Deno test, but deno-check.yml skips _shared/*.test.ts and vitest only
 * collects src/**, so they never ran in CI.
 */
import { describe, expect, it } from 'vitest'
import {
  dbDiagnosticMessage,
  dbErrorFingerprint,
  dbFailureMessage,
  isTransientDbConnectionError,
  isTransientGatewayStatus,
  logDbFailure,
  dbReadFailure,
  isTransientDbFailure,
  retryTransientRead,
  isWorthAnotherTry,
  TWO_MORE_TRIES_MS,
  TransientDbError,
} from '../../supabase/functions/_shared/error-codes.ts'

describe('isTransientGatewayStatus (MUSHI-MUSHI-SERVER-2R)', () => {
  it('treats a failed fetch, gateway 502-504 and Cloudflare 520-527 as transient', () => {
    expect([0, 502, 503, 504, 520, 522, 525, 527].every(isTransientGatewayStatus)).toBe(true)
  })
  it('keeps a PostgREST answer, a 500 and a client error reportable', () => {
    expect([200, 201, 400, 401, 404, 409, 500, 501, 519, 528].some(isTransientGatewayStatus)).toBe(false)
    expect(isTransientGatewayStatus(null)).toBe(false)
    expect(isTransientGatewayStatus(undefined)).toBe(false)
  })
})

const assertEquals = (actual: unknown, expected: unknown) => expect(actual).toBe(expected)

describe('isTransientDbConnectionError', () => {

  // ── The two real production issues this classifier must catch ─────────────────
  // (MUSHI-MUSHI-SERVER-1P / -1M — see sentry.ts precedent for the pattern.)

  it('SERVER-1P: Supabase pooler reset ("delayed connect error: 111") is transient', () => {
    const err = {
      message:
        'upstream connect error or disconnect/reset before headers. retried and the ' +
        'latest reset reason: remote connection failure, transport failure reason: ' +
        'delayed connect error: 111',
      code: null,
    }
    assertEquals(isTransientDbConnectionError(err), true)
  })

  // MUSHI-MUSHI-SERVER-35 (2026-10-31): the gateway's plain-text 504 body
  // reached Sentry as ProjectAccessReadError on /onboarding/stats.
  it('SERVER-35: gateway "upstream request timeout" with no SQLSTATE is transient', () => {
    assertEquals(isTransientDbConnectionError({ message: 'upstream request timeout', code: null }), true)
    assertEquals(isTransientDbConnectionError({ message: 'upstream request timeout', code: '' }), true)
    // A coded error that happens to mention it is still a real error.
    assertEquals(isTransientDbConnectionError({ message: 'upstream request timeout', code: '42501' }), false)
  })

  it('SERVER-1M: Cloudflare 522 origin-timeout HTML page is transient', () => {
    const err = {
      message:
        '<!DOCTYPE html><title>supabase.co | 522: Connection timed out</title>' +
        '<span class="code-label">Error code 522</span>',
      code: null,
    }
    assertEquals(isTransientDbConnectionError(err), true)
  })

  // MUSHI-61dfa948: a gateway HTML page with no "522" marker was reported as
  // `Error: <!DOCTYPE html>`.
  it('an HTML gateway page or named 502/503/504/520-527 status is transient', () => {
    assertEquals(
      isTransientDbConnectionError({
        message: '<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body>cloudflare</body></html>',
        code: null,
      }),
      true,
    )
    assertEquals(
      isTransientDbConnectionError({ message: '<html><body>503 Service Unavailable</body></html>', code: '' }),
      true,
    )
    assertEquals(isTransientDbConnectionError({ message: '502 Bad Gateway', code: null }), true)
    assertEquals(isTransientDbConnectionError({ message: '503 Service Temporarily Unavailable', code: null }), true)
    assertEquals(isTransientDbConnectionError({ message: '504 Gateway Time-out', code: null }), true)
    assertEquals(isTransientDbConnectionError({ message: 'Error code 520', code: null }), true)
    assertEquals(isTransientDbConnectionError({ message: 'Error code: 521', code: null }), true)
    // Cloudflare 525/526/527 are in isTransientGatewayStatus. An empty body
    // has no HTML, so the only text is the status the caller copies in
    // (MUSHI 92fe0556: gateway 525, body empty, filed as DbError).
    assertEquals(
      isTransientDbConnectionError({
        message: 'Error code 525 from the API gateway, no response body',
        code: null,
      }),
      true,
    )
    assertEquals(isTransientDbConnectionError({ message: 'Error code 526', code: '' }), true)
    assertEquals(isTransientDbConnectionError({ message: 'Error code: 527', code: null }), true)
    assertEquals(
      isTransientDbConnectionError({ message: '520: Web server returned an unknown error', code: null }),
      true,
    )
  })

  it('a coded SQL error is reported even when its text contains an HTML page', () => {
    assertEquals(
      isTransientDbConnectionError({
        message: '<!DOCTYPE html><title>502 Bad Gateway</title>',
        code: '42703',
      }),
      false,
    )
  })

  // ── Must NOT hide real bugs: genuine coded SQLSTATE errors always report ───────

  it('real DB errors with a SQLSTATE are NOT transient (never silenced)', () => {
    assertEquals(isTransientDbConnectionError({ message: 'column x does not exist', code: '42703' }), false)
    assertEquals(isTransientDbConnectionError({ message: 'permission denied', code: '42501' }), false)
    assertEquals(isTransientDbConnectionError({ message: 'duplicate key', code: '23505' }), false)
    // PL/pgSQL RAISE EXCEPTION carries P0001 — even if its text mentions a network
    // token, the code wins and it is reported (the review's top false-negative risk).
    assertEquals(
      isTransientDbConnectionError({ message: 'RAISE: connection timed out for provider', code: 'P0001' }),
      false,
    )
    // Pool exhaustion / statement timeout are real capacity signals — keep paging.
    // A timeout whose text also contains a doctype is still a coded SQLSTATE.
    assertEquals(isTransientDbConnectionError({ message: 'too many connections', code: '53300' }), false)
    assertEquals(isTransientDbConnectionError({ message: 'canceling statement due to statement timeout', code: '57014' }), false)
    assertEquals(
      isTransientDbConnectionError({
        message: 'canceling statement due to statement timeout <!DOCTYPE html>',
        code: '57014',
      }),
      false,
    )
  })

  // ── Genuine connection-family SQLSTATEs ARE transient ─────────────────────────

  it('connection_exception SQLSTATE class 08 (and 57P03) is transient', () => {
    assertEquals(isTransientDbConnectionError({ message: 'connection failure', code: '08006' }), true)
    assertEquals(isTransientDbConnectionError({ message: 'unable to establish', code: '08001' }), true)
    assertEquals(isTransientDbConnectionError({ message: 'cannot connect now', code: '57P03' }), true)
  })

  // ── PostgREST schema-cache reload (MUSHI-MUSHI-SERVER-1M) ─────────────────────

  it('hosted gateway "Project not specified." is transient, including a bare PGRST code', () => {
    // postgrest-js keeps a non-JSON gateway body as { message } (no code).
    assertEquals(isTransientDbConnectionError({ message: 'Project not specified.' }), true)
    assertEquals(isTransientDbConnectionError({ message: 'Project not specified', code: null }), true)
    assertEquals(
      isTransientDbConnectionError({
        message: 'Bad request - please check your parameters: Project not specified.',
        code: null,
      }),
      true,
    )
    // `PGRST` is 5 letters, so it looks like a SQLSTATE. It is the PostgREST
    // prefix, not a class, and must not hide this gateway body.
    assertEquals(isTransientDbConnectionError({ message: 'Project not specified.', code: 'PGRST' }), true)
  })

  it('a real SQLSTATE or a different sentence containing those words is NOT transient', () => {
    assertEquals(isTransientDbConnectionError({ message: 'Project not specified.', code: 'P0001' }), false)
    assertEquals(isTransientDbConnectionError({ message: 'the project not specified in the payload', code: null }), false)
    assertEquals(isTransientDbConnectionError({ message: 'column missing', code: 'PGRST' }), false)
  })

  it('PGRST002 (schema cache reload) is transient, by code or by its message', () => {
    const message = 'Could not query the database for the schema cache. Retrying.'
    assertEquals(isTransientDbConnectionError({ message, code: 'PGRST002' }), true)
    assertEquals(isTransientDbConnectionError({ message: '', code: 'pgrst002' }), true)
    assertEquals(isTransientDbConnectionError({ message, code: null }), true)
  })

  it('other "schema cache" PostgREST errors are real bugs, NOT transient', () => {
    // A missing column / function is schema drift: it fails on every call.
    assertEquals(
      isTransientDbConnectionError({
        message: "Could not find the 'foo' column of 'reports' in the schema cache",
        code: 'PGRST204',
      }),
      false,
    )
    assertEquals(
      isTransientDbConnectionError({
        message: 'Could not find the function public.write_codebase_graph without parameters in the schema cache',
        code: 'PGRST202',
      }),
      false,
    )
  })

  // ── False-positive guards from code review ────────────────────────────────────

  it('a bare "522" substring in an unrelated message is NOT transient', () => {
    // e.g. a real validation/constraint error whose text happens to contain 522.
    assertEquals(isTransientDbConnectionError({ message: 'value 5220 exceeds maximum allowed', code: null }), false)
    assertEquals(isTransientDbConnectionError({ message: 'row 522 failed check constraint', code: null }), false)
    assertEquals(isTransientDbConnectionError({ message: 'value 5020 exceeds maximum allowed', code: null }), false)
    assertEquals(isTransientDbConnectionError({ message: 'error code 5200', code: null }), false)
    assertEquals(
      isTransientDbConnectionError({ message: 'expected a tag like <html> in the template', code: null }),
      false,
    )
  })

  it('generic "connection refused" (persistent misconfig) is NOT auto-silenced', () => {
    // A dead host / wrong port produces this forever — must remain visible.
    assertEquals(isTransientDbConnectionError({ message: 'connection refused', code: null }), false)
  })

  // ── Supabase API gateway "Project not specified." (MUSHI 89ac1103) ─────────
  // Plain-text 400 from the hosted gateway when the host has no project ref.
  // webhook_audit_log.project_id is nullable and is not part of the insert.

  it('Supabase gateway "Project not specified." is transient when it has no SQLSTATE', () => {
    assertEquals(isTransientDbConnectionError({ message: 'Project not specified.', code: null }), true)
    assertEquals(isTransientDbConnectionError({ message: 'Project not specified.\n' }), true)
    assertEquals(
      isTransientDbConnectionError({
        message: 'Bad request - please check your parameters: Project not specified.',
        code: '',
      }),
      true,
    )
  })

  it('a real RAISE or a longer "project" message is NOT the gateway error', () => {
    assertEquals(
      isTransientDbConnectionError({ message: 'Project not specified.', code: 'P0001' }),
      false,
    )
    assertEquals(
      isTransientDbConnectionError({ message: 'project not specified for this row', code: null }),
      false,
    )
  })

  // ── Null / shape safety ───────────────────────────────────────────────────────

  it('null / undefined / empty errors are not transient', () => {
    assertEquals(isTransientDbConnectionError(null), false)
    assertEquals(isTransientDbConnectionError(undefined), false)
    assertEquals(isTransientDbConnectionError({}), false)
    assertEquals(isTransientDbConnectionError({ message: undefined, code: undefined }), false)
    // An empty body alone is not an outage: a 500 with no body must stay reportable.
    assertEquals(isTransientDbConnectionError({ message: '', code: null }), false)
  })
})

describe('dbDiagnosticMessage', () => {
  it('keeps a gateway title and drops the HTML body', () => {
    const message =
      '<!DOCTYPE html><html><head><title>supabase.co | 502: Bad gateway</title></head>' +
      '<body><script>secret()</script></body></html>'
    expect(dbDiagnosticMessage(message)).toBe('[upstream gateway error] supabase.co | 502: Bad gateway')
    expect(dbDiagnosticMessage(message)).not.toContain('<')
    expect(dbDiagnosticMessage('502 Bad Gateway')).toBe('[upstream gateway error] 502 Bad Gateway')
    expect(dbDiagnosticMessage('column missing')).toBe('column missing')
  })
})

describe('dbFailureMessage / dbErrorFingerprint', () => {
  it('keeps a real message, and falls through empty message to details then code', () => {
    expect(dbFailureMessage({ message: 'canceling statement due to statement timeout', code: '57014' })).toBe(
      'canceling statement due to statement timeout',
    )
    const waits = 'Process 1 waits for ShareLock on transaction 2; blocked by process 3.'
    expect(dbFailureMessage({ message: '  ', code: '40P01', details: waits })).toBe(waits)
    // A detail of a shape not known may quote the row: the code says more than its length.
    expect(dbFailureMessage({ message: '', code: 'P0001', details: 'typed words' })).toBe('Unknown DB error (P0001)')
    expect(dbFailureMessage({ message: '', code: 'XX000' })).toBe('Unknown DB error (XX000)')
    expect(dbFailureMessage(null)).toBe('Unknown DB error (unknown)')
  })

  it('never puts a gateway HTML page in the exception text', () => {
    expect(
      dbFailureMessage({ message: '<!DOCTYPE html><title>502 Bad Gateway</title><script>x()</script>', code: '42703' }),
    ).toBe('[upstream gateway error] 502 Bad Gateway')
    expect(dbFailureMessage({ message: '', code: '57014', details: '<html><body>oops</body></html>' })).not.toContain('<')
  })

  it('folds uuids and long numeric ids into the fingerprint', () => {
    const path = '/v1/admin/projects/1000000a-0000-4000-8000-000000000000/reports/42'
    expect(dbErrorFingerprint('57014', path)).toEqual(['db-error', '57014', '/v1/admin/projects/:id/reports/:n'])
    expect(dbErrorFingerprint('  ', '/v1/admin/reports')).toEqual(['db-error', 'unknown', '/v1/admin/reports'])
    expect(dbErrorFingerprint(null, '')).toEqual(['db-error', 'unknown', 'unknown'])
  })
})

describe('logDbFailure', () => {
  const spyLogger = () => {
    const calls: Array<{ level: 'warn' | 'error'; msg: string; meta?: Record<string, unknown> }> = []
    return {
      calls,
      warn: (msg: string, meta?: Record<string, unknown>) => calls.push({ level: 'warn', msg, meta }),
      error: (msg: string, meta?: Record<string, unknown>) => calls.push({ level: 'error', msg, meta }),
    }
  }

  it('a pooler outage is a warn (no Sentry event) and reports transient', () => {
    const logger = spyLogger()
    const err = { message: 'upstream connect error ... delayed connect error: 111', code: null }
    expect(logDbFailure(logger, 'failed to load jobs', err, { err: err.message })).toBe(true)
    expect(logger.calls).toEqual([
      { level: 'warn', msg: 'failed to load jobs', meta: { err: err.message, db_code: null, transient: true } },
    ])
  })

  it('PGRST002 is classified from the code, not just the text', () => {
    const logger = spyLogger()
    expect(logDbFailure(logger, 'Failed to fetch qa_stories', { message: 'x', code: 'PGRST002' })).toBe(true)
    expect(logger.calls[0].level).toBe('warn')
  })

  it('a gateway "Project not specified." is a warn, not a Sentry error', () => {
    const logger = spyLogger()
    const err = { message: 'Project not specified.', code: null as string | null }
    expect(logDbFailure(logger, 'audit insert failed', err, { scope: 'webhook-middleware', err: err.message })).toBe(true)
    expect(logger.calls[0].level).toBe('warn')
    expect(logger.calls[0].meta).toMatchObject({ transient: true, scope: 'webhook-middleware' })
  })

  it('a real error, a statement timeout, or a missing error object stays an error', () => {
    const logger = spyLogger()
    expect(logDbFailure(logger, 'a', { message: 'column x does not exist', code: '42703' }, { k: 1 })).toBe(false)
    expect(logDbFailure(logger, 'b', { message: 'canceling statement due to statement timeout', code: '57014' })).toBe(false)
    expect(logDbFailure(logger, 'c', null)).toBe(false)
    expect(logger.calls.map((c) => c.level)).toEqual(['error', 'error', 'error'])
    expect(logger.calls[0].meta).toEqual({ k: 1 })
  })
})

// Sentry 7821462678 / 7821508537 (2026-10-31 04:11 UTC): merge-queue and
// sentry-seer-poll sent a whole Cloudflare 521 page to Sentry.
describe('dbReadFailure / isTransientDbFailure / retryTransientRead', () => {
  const CF_521 =
    '<!DOCTYPE html>\n<head><title>supabase.co | 521: Web server is down</title></head>' +
    `<body>${'z'.repeat(4000)}</body>`

  it('a gateway page becomes a TransientDbError titled by the page', () => {
    const err = dbReadFailure('merge-queue read failed', { message: CF_521 })
    expect(err).toBeInstanceOf(TransientDbError)
    expect(err.message).toBe('merge-queue read failed: [upstream gateway error] supabase.co | 521: Web server is down')
    expect(isTransientDbFailure(err)).toBe(true)
  })

  it('a pooler reset and the "Project not specified." body are transient too', () => {
    expect(isTransientDbFailure(dbReadFailure('x', { message: 'upstream connect error or disconnect/reset before headers' }))).toBe(true)
    expect(isTransientDbFailure(dbReadFailure('x', { message: 'Project not specified.' }))).toBe(true)
  })

  it('a statement timeout stays a plain Error: it is a slow query, not an outage', () => {
    const err = dbReadFailure('merge-queue read failed', {
      message: 'canceling statement due to statement timeout',
      code: '57014',
    })
    expect(err).not.toBeInstanceOf(TransientDbError)
    expect(isTransientDbFailure(err)).toBe(false)
    expect(err.message).toBe('merge-queue read failed: canceling statement due to statement timeout')
  })

  it('a coded error never becomes transient because its text quotes HTML', () => {
    const err = dbReadFailure('x', { message: CF_521, code: '42703' })
    expect(isTransientDbFailure(err)).toBe(false)
    expect(err.message).not.toContain('<!DOCTYPE')
  })

  it('matches a ProjectAccessReadError only when it is flagged transient', () => {
    const flagged = Object.assign(new Error('project access read failed'), { name: 'ProjectAccessReadError', transient: true })
    const real = Object.assign(new Error('project access read failed'), { name: 'ProjectAccessReadError', transient: false })
    expect(isTransientDbFailure(flagged)).toBe(true)
    expect(isTransientDbFailure(real)).toBe(false)
    expect(isTransientDbFailure(Object.assign(new Error(CF_521), { transient: true }))).toBe(false)
  })

  it('retries a read once after a gateway page, and returns the second answer', async () => {
    let calls = 0
    const out = await retryTransientRead(async () => {
      calls++
      return calls === 1 ? { data: null, error: { message: CF_521 } } : { data: [1], error: null }
    }, 0)
    expect(calls).toBe(2)
    expect(out).toEqual({ data: [1], error: null })
  })

  it('does not retry a success or a real error, and stops after one retry', async () => {
    let calls = 0
    await retryTransientRead(async () => { calls++; return { data: [], error: null } }, 0)
    expect(calls).toBe(1)
    calls = 0
    const coded = await retryTransientRead(async () => { calls++; return { data: null, error: { message: 'boom', code: '57014' } } }, 0)
    expect(calls).toBe(1)
    expect(coded.error?.code).toBe('57014')
    calls = 0
    const down = await retryTransientRead(async () => { calls++; return { data: null, error: { message: CF_521 } } }, 0)
    expect(calls).toBe(2)
    expect(down.error?.message).toBe(CF_521)
  })

  it('tries once more for each wait given, under 5 s together, and not after a success', async () => {
    expect(TWO_MORE_TRIES_MS.reduce((a, b) => a + b, 0)).toBeLessThan(5_000)
    let calls = 0
    const down = async () => { calls++; return { data: null, error: { message: CF_521 } } }
    await retryTransientRead(down, [0, 0])
    expect(calls).toBe(3)
    calls = 0
    await retryTransientRead(async () => (calls === 1 ? { data: [++calls], error: null } : down()), [0, 0])
    expect(calls).toBe(2)
  })

  it.each([522, 523, 502, 503])('an answer %i without a text is an outage too, and its error names the status', async (status) => {
    let calls = 0
    const out = await retryTransientRead(async () => { calls++; return { data: null, error: { message: '' }, status } }, 0)
    expect(calls).toBe(2)
    expect(out.error?.message).toBe(`Error code ${status} from the API gateway, no response body`)
    expect(isTransientDbFailure(dbReadFailure('x', out.error!))).toBe(true)
  })

  it('a dropped connection is worth another try; a coded error and an empty 500 are not', () => {
    expect(isWorthAnotherTry({ message: 'TypeError: error sending request for url (https://db.test/): connection error: connection reset', code: '' })).toBe(true)
    expect(isWorthAnotherTry({ message: 'connection refused', code: 'P0001' })).toBe(false)
    expect(isWorthAnotherTry({ message: '' })).toBe(false)
    expect(isWorthAnotherTry(null)).toBe(false)
  })
})
