/**
 * The hosted MCP asks for the second step itself (ADR 0093): tools/list, the task methods and the
 * inventory stream answer from the MCP function and never reach the API's jwtAuth, so a console
 * token is checked when the connection is authenticated (resolveAuth), every request.
 */
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  aalOfVerifiedToken,
  forgetMfaRequirement,
  secondStepRefusal,
} from '../../supabase/functions/_shared/mfa-policy.ts'

const token = (claims: unknown) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`
const db = (answer: { data?: unknown; error?: { message: string } | null }) => {
  const calls: unknown[] = []
  return { calls, rpc: async (name: string, args: unknown) => (calls.push([name, args]), { data: answer.data ?? null, error: answer.error ?? null }) }
}

beforeEach(() => forgetMfaRequirement())

describe('aalOfVerifiedToken', () => {
  it('reads the claim, base64url and all', () => {
    expect(aalOfVerifiedToken(token({ aal: 'aal2', name: '>>>???' }))).toBe('aal2')
    expect(aalOfVerifiedToken(token({ aal: 'aal1' }))).toBe('aal1')
  })
  it('anything it cannot read counts as one step', () => {
    for (const t of ['', 'x', 'a.b.c', token({}), token({ aal: 2 }), token(null)]) expect(aalOfVerifiedToken(t), t).toBeUndefined()
  })
})

describe('secondStepRefusal', () => {
  it('a two-step session goes on without asking', async () => {
    const d = db({ data: true })
    expect(await secondStepRefusal(d, 'u1', 'aal2')).toBeNull()
    expect(d.calls).toEqual([])
  })
  it('a one-step session of a person who needs the second step is refused', async () => {
    expect(await secondStepRefusal(db({ data: true }), 'u2', 'aal1')).toMatchObject({ status: 403, code: 'MFA_REQUIRED' })
    expect(await secondStepRefusal(db({ data: true }), 'u3', undefined)).toMatchObject({ status: 403, code: 'MFA_REQUIRED' })
  })
  it('a person who needs no second step goes on', async () => {
    expect(await secondStepRefusal(db({ data: false }), 'u4', 'aal1')).toBeNull()
  })
  it('a check that fails or gives no answer is a refusal, never a pass', async () => {
    expect(await secondStepRefusal(db({ error: { message: 'down' } }), 'u5', 'aal1')).toMatchObject({ status: 503, code: 'MFA_CHECK_UNAVAILABLE' })
    expect(await secondStepRefusal(db({ data: 'yes' }), 'u6', 'aal1')).toMatchObject({ status: 503 })
  })
})

describe('the hosted MCP uses it', () => {
  const src = readFileSync(new URL('../../supabase/functions/mcp/index.ts', import.meta.url), 'utf8')
  const resolveAuth = src.split('async function resolveAuth(')[1]!.split('\n}\n')[0]!
  const bearer = resolveAuth.slice(resolveAuth.indexOf("auth?.startsWith('Bearer ')"))

  it('checks a console token after Supabase Auth accepted it and before any scope is granted', () => {
    const accepted = bearer.indexOf('if (!user?.id)')
    const checked = bearer.indexOf('await secondStepRefusal(getServiceClient(), user.id, aalOfVerifiedToken(token))')
    const refused = bearer.indexOf('if (refusal) throw new ConnectionConfigError(refusal.status, refusal.message)')
    const granted = bearer.indexOf("scope: 'mcp:write',\n")
    expect(accepted).toBeGreaterThan(0)
    expect(checked).toBeGreaterThan(accepted)
    expect(refused).toBeGreaterThan(checked)
    expect(granted).toBeGreaterThan(refused)
  })
  it('every entry point goes through resolveAuth: requests, the stream, and the stream\'s re-check', () => {
    expect(src.match(/await resolveAuth\(req, /g)?.length).toBeGreaterThanOrEqual(3)
    expect(src).toMatch(/const stillWatching = async \(\): Promise<boolean> => \{\s*try \{\s*const fresh = await resolveAuth\(req, ctx\.requestId\)/)
  })
  it('the refusal keeps its status and asks no new sign-in, so an OAuth client does not loop', () => {
    expect(src).toMatch(/constructor\(public readonly status: 400 \| 403 \| 503, message: string\)/)
    const failure = src.split('function authFailureResponse(')[1]!.split('\n}\n')[0]!
    expect(failure).toMatch(/if \(err instanceof ConnectionConfigError\) \{\s*return new Response\([\s\S]*status: err\.status/)
  })
})
