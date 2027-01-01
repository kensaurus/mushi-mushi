/**
 * How much of each text a report's sender gives is stored (report-limits.ts): a longer one is cut,
 * the report is still accepted, and a key or an address never loses its mark to the cut.
 */
import { describe, expect, it } from 'vitest'
import { cutText, cutTexts, REPORT_LIMITS } from '../../supabase/functions/_shared/report-limits.ts'
import { reportSubmissionSchema } from '../../supabase/functions/_shared/schemas.ts'
import { buildSentryEvidence } from '../../supabase/functions/_shared/sentry-ingest.ts'

describe('cutText', () => {
  it('leaves a text within the limit exactly as it is', () => {
    expect(cutText('at pay (src/pay.ts:12:4) bob@example.com', 100)).toBe('at pay (src/pay.ts:12:4) bob@example.com')
  })

  it('keeps the start of a longer one', () => {
    expect(cutText(`boom ${'x '.repeat(50)}`, 20)).toBe('boom x x x x x x x x')
  })

  it('never stores half an address or half a key', () => {
    const address = `${'x '.repeat(10)}bob@example.com${' y'.repeat(20)}`
    expect(cutText(address, 28)).toBe(`${'x '.repeat(10)}[REDACTE`)
    const key = `${'x '.repeat(10)}sk-ant-${'a1'.repeat(20)}${' y'.repeat(20)}`
    expect(cutText(key, 36)).not.toContain('sk-ant')
  })

  it('does not cut inside an emoji', () => {
    expect(cutText(`${'x'.repeat(9)}\u{1F600}${'x'.repeat(9)}`, 10)).toBe('x'.repeat(9))
  })
})

describe('cutTexts', () => {
  it('cuts texts anywhere in a value and keeps everything else', () => {
    const long = 'word '.repeat(10)
    expect(cutTexts({ a: long, n: 1, off: false, none: null, list: [long, { deep: long }] }, 9)).toEqual({
      a: 'word word', n: 1, off: false, none: null, list: ['word word', { deep: 'word word' }],
    })
  })

  it('leaves out what is nested deeper than any real report', () => {
    let v: unknown = 'end'
    for (let i = 0; i < 5_000; i++) v = { v }
    expect(JSON.stringify(cutTexts(v, 100))).not.toContain('end')
  })
})

describe('the report schema', () => {
  const report = {
    projectId: 'p1',
    category: 'bug',
    description: 'The save button does nothing at all.',
    environment: {
      userAgent: 'ua', platform: 'web', language: 'en', viewport: { width: 1, height: 1 }, url: 'https://app.example/', referrer: '', timestamp: 't', timezone: 'UTC',
    },
    reporterToken: 'mushi_example',
    createdAt: '2026-12-23T00:00:00.000Z',
  }

  it('accepts a long route and test id, and keeps their start', () => {
    const r = reportSubmissionSchema.safeParse({ ...report, environment: { ...report.environment, route: `/${'r'.repeat(900)}`, nearestTestid: 't'.repeat(300) } })
    expect(r.success).toBe(true)
    expect(r.data!.environment.route).toHaveLength(500)
    expect(r.data!.environment.nearestTestid).toHaveLength(120)
  })

  it('hands long texts on whole: they are cleaned before they are cut', () => {
    const long = 'x'.repeat(20_000)
    const r = reportSubmissionSchema.safeParse({
      ...report,
      consoleLogs: [{ level: 'error', message: long, timestamp: 1, stack: long }],
      networkLogs: [{ method: 'GET', url: long, status: 500, duration: 1, timestamp: 1, error: long }],
    })
    expect(r.data!.consoleLogs![0]!.message).toBe(long)
    expect(r.data!.networkLogs![0]!.error).toBe(long)
  })
})

it('no limit is below what the SDKs send', () => {
  expect(REPORT_LIMITS.message).toBeGreaterThanOrEqual(500)
  expect(REPORT_LIMITS.stack).toBeGreaterThanOrEqual(8_192)
  expect(REPORT_LIMITS.address).toBeGreaterThanOrEqual(2_048)
  // DIAGNOSTICS_MAX_CHARS in packages/core/src/diagnostics.ts.
  expect(REPORT_LIMITS.metadata).toBeGreaterThanOrEqual(16_000)
})

describe('a report from Sentry', () => {
  it('is cut the same way, and a normal one is as it was', () => {
    const frame = { function: 'pay', filename: 'src/pay.ts', lineno: 12 }
    const event = (value: string) => ({ exception: { values: [{ type: 'Error', value, stacktrace: { frames: [frame] } }] } })
    const long = buildSentryEvidence(event('word '.repeat(9_000)), null, 'word '.repeat(9_000))
    expect(long.description).toHaveLength(REPORT_LIMITS.description)
    expect(long.consoleLogs![0]!.message).toHaveLength(REPORT_LIMITS.message)
    expect(long.consoleLogs![0]!.stack).toHaveLength(REPORT_LIMITS.stack)
    expect(buildSentryEvidence(event('no total'), null, 'Error: no total').consoleLogs).toMatchObject([{ message: 'Error: no total', stack: 'Error: no total\n  at pay (src/pay.ts:12)' }])
  })

  // REGRESSION (2027-01-01): a log line sent as an error is titled "wrapped", after the function that caught it.
  it('an error Sentry names after a function keeps what it said', () => {
    const store = { exception: { values: [{ value: '[Store] Could not load the plans:\n  the server had an error' }] } }
    const { description, consoleLogs } = buildSentryEvidence(store, null, 'wrapped')
    expect(consoleLogs).toMatchObject([{ message: 'wrapped: [Store] Could not load the plans: the server had an error' }])
    expect(description).toBe('wrapped: [Store] Could not load the plans: the server had an error (captured by Sentry — no user description)')
  })
})
