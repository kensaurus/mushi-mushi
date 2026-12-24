/**
 * An AI answer that does not fit its form can repeat what a person wrote, and the AI SDK's errors
 * carry the answer, the prompt and the vendor's reply. The log and Sentry get how long the answer
 * was and which fields broke which rule.
 */
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'

type Event = Record<string, any>
const sdk = vi.hoisted(() => ({ init: vi.fn(), captureException: vi.fn(), captureMessage: vi.fn() }))
vi.mock('npm:@sentry/deno@^9', () => sdk)

const TYPED = 'my neighbour is called Made Up'
const answer = JSON.stringify({ severity: TYPED, [TYPED]: 1 })

/** The errors as ai@4 with @ai-sdk/provider@1.1.3 builds them (the texts are its own). */
function unfit(): Error {
  const zod = z.object({ severity: z.enum(['low', 'high']), title: z.string() }).safeParse(JSON.parse(answer)).error!
  const named = (name: string, message: string, fields: object) => Object.assign(new Error(message), { name, ...fields })
  const type = named('AI_TypeValidationError', `Type validation failed: Value: ${answer}.\nError message: ${JSON.stringify(zod.issues)}`, { cause: zod, value: JSON.parse(answer) })
  return named('AI_NoObjectGeneratedError', 'No object generated: response did not match schema.', { cause: type, text: answer, response: { body: answer }, finishReason: 'stop' })
}
const called = () => Object.assign(new Error('Overloaded'), { name: 'AI_APICallError', statusCode: 529, isRetryable: true, requestBodyValues: { messages: [TYPED] }, responseBody: TYPED })

const notJson = () => { try { return JSON.parse(TYPED) as never } catch (err) { return err as Error } }

let beforeSend: (event: Event) => Event | null
let lines: string[]
beforeAll(async () => {
  vi.stubEnv('MUSHI_LOG_FORMAT', 'json')
  vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'SENTRY_DSN_SERVER' ? 'https://a@o1.ingest.sentry.io/1' : undefined) } })
  const { ensureSentry } = await import('../../supabase/functions/_shared/sentry.ts')
  ensureSentry('api')
  beforeSend = sdk.init.mock.calls[0][0].beforeSend
})
beforeEach(() => {
  lines = []
  for (const kind of ['log', 'warn', 'error'] as const) vi.spyOn(console, kind).mockImplementation((line) => { lines.push(String(line)) })
})
afterAll(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

it('the log line of such an error has its length, fields and rules', async () => {
  const { log } = await import('../../supabase/functions/_shared/logger.ts')
  log.error('answer refused', { err: unfit(), text: String(unfit().cause) })
  log.error('call failed', { err: called() })
  // claude-messages.ts puts the bare Zod or JSON error behind it.
  const zod = (unfit().cause as Error).cause as Error
  log.error('answer refused', { err: Object.assign(unfit(), { cause: zod }), text: String(zod), message: zod.message })
  log.error('answer refused', { err: Object.assign(unfit(), { cause: notJson() }) })

  expect(lines).toHaveLength(4)
  expect(lines.join('\n')).not.toMatch(/neighbour|my neig/)
  expect(JSON.parse(lines[0]!).err).toMatchObject({
    message: 'No object generated: response did not match schema.', finishReason: 'stop',
    answerLength: answer.length, faults: ['severity:invalid_enum_value', 'title:invalid_type'],
  })
  expect(JSON.parse(lines[1]!).err).toMatchObject({ name: 'AI_APICallError', message: 'Overloaded', statusCode: 529 })
})

it('an event keeps the kind of error, without the answer behind it', () => {
  const err = unfit()
  const cause = err.cause as Error
  const event = beforeSend({ exception: { values: [{ type: cause.name, value: cause.message }, { type: err.name, value: err.message }, { type: 'AI_JSONParseError', value: `JSON parsing failed: Text: ${TYPED}.\nError message: Unexpected token 'm', "${TYPED}"` },
    { type: 'ZodError', value: (cause.cause as Error).message }, { type: 'SyntaxError', value: notJson().message }] } })!
  expect(event.exception.values.map((v: Event) => v.value)).toEqual([
    'Type validation failed (the answer is left out)', 'No object generated: response did not match schema.', 'JSON parsing failed (the answer is left out)',
    'ZodError: invalid_enum_value, invalid_type (the values are left out)', 'Unexpected token … is not valid JSON',
  ])
})

it('a field name the model made up is not logged', async () => {
  const { answerFault } = await import('../../supabase/functions/_shared/model-answer.ts')
  expect(answerFault({ text: answer, cause: { issues: [{ path: ['fields', TYPED, 0], code: 'custom' }] } })).toEqual({ answerLength: answer.length, faults: ['fields.?.0:custom'] })
  expect(answerFault('no error at all')).toEqual({ answerLength: null, faults: [] })
})

// These three run only inside a deployed function, so their log calls are read from the source.
it.each([
  ['classify-report', /visible_text_sample|visible_text_in_image\.slice/],
  ['fix-worker', /modelResponse:|\.text\?\.slice/],
  ['judge-batch', /rawText|\be\.text\b/],
])('%s logs no part of the answer', (name, part) => {
  expect(readFileSync(new URL(`../../supabase/functions/${name}/index.ts`, import.meta.url), 'utf8')).not.toMatch(part)
})

it('the body of a refusal is told, the body of a 200 is not', async () => {
  const { refusalText } = await import('../../supabase/functions/_shared/model-answer.ts')
  expect(refusalText({ statusCode: 429, responseBody: 'rate limit reached' })).toBe('rate limit reached')
  expect(refusalText({ statusCode: 200, responseBody: '{"summary":"typed words"' })).toBeUndefined()
  expect(refusalText(new Error('x'))).toBeUndefined()
})
