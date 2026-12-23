import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/** The console lines a refused call prints. The once-per-process flags are fresh in each test. */
let client: Record<string, () => Promise<unknown>>
let printed: string[]
const answer = (status: number, code: string, message: string) =>
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: false, error: { code, message } }, { status })))

beforeEach(async () => {
  printed = []
  vi.spyOn(console, 'error').mockImplementation((line: string) => { printed.push(line) })
  vi.resetModules()
  const { createApiClient } = await import('./api-client')
  client = createApiClient({ projectId: 'proj_1', apiKey: 'key_1', apiEndpoint: 'https://api.example.test', maxRetries: 0 }) as never
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
const call = () => client.getSdkConfig!()

it.each([
  [401, 'IDENTITY_PROOF_REQUIRED'],
  [403, 'IDENTITY_SUBJECT_MISMATCH'],
  [401, 'HOST_JWT_REQUIRED'],
  [403, 'HOST_JWT_SUBJECT_MISMATCH'],
])('%s %s: names the person as the reason, not the key, and says it once', async (status, code) => {
  answer(status, code, 'What the server says.')
  await call()
  await call()
  expect(printed).toEqual([`[Mushi] Could not confirm the signed-in person (${code}). What the server says. The project ID and API key are fine.`])
})

it('a refused key still reads as one, also after an unconfirmed person', async () => {
  answer(403, 'IDENTITY_SUBJECT_MISMATCH', 'x')
  await call()
  answer(401, 'INVALID_API_KEY', 'Invalid or revoked API key')
  await call()
  expect(printed).toHaveLength(2)
  expect(printed[1]).toContain('Credentials rejected (HTTP 401)')
})
