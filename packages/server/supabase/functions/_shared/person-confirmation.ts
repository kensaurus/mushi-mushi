/**
 * FILE: packages/server/supabase/functions/_shared/person-confirmation.ts
 * PURPOSE: Proof, from the hosted MCP server to the api function, that a
 *          person accepted an MCP elicitation for one action (ADR 0088).
 *
 * An API key's merge or dispatch waits for a person's OK (approvals.ts). A
 * 2026-07-28 MCP client that declares the elicitation capability can ask the
 * person in the client instead: the hosted MCP server answers the tool call
 * with `input_required` (an elicitation), and when the client comes back with
 * `accept` and a valid requestState, the MCP server signs this token and sends
 * it to the api function in PERSON_CONFIRMED_HEADER.
 *
 * The token is HMAC-signed with the edge functions' internal secret
 * (resolveRequestStateSecret), which no client holds, so a client calling the
 * REST API directly cannot make one. It names the action, the thing it acts
 * on and the key that asked, expires in 2 minutes, and its nonce is single use
 * in the isolate that checks it. A requestState (MRTR) cannot be replayed as a
 * confirmation: the payload must say `purpose: 'person_confirmed'`.
 *
 * What it does not prove: that the MCP client really showed the question to a
 * person. A conforming client shows elicitations to its user and does not let
 * the model answer them; a client that does not is outside what MCP can check.
 * The ADR records this.
 */

import { createRequestStateCodec, resolveRequestStateSecret, type RequestStateCodec } from './mcp-mrtr.ts'

export const PERSON_CONFIRMED_HEADER = 'X-Mushi-Person-Confirmed'
export const PERSON_CONFIRMATION_TTL_MS = 2 * 60_000

export type ConfirmedAction = 'fix_merge' | 'fix_dispatch'

export interface PersonConfirmation {
  purpose: 'person_confirmed'
  action: ConfirmedAction
  /** fix_merge: the fix attempt id; fix_dispatch: the report id. */
  target: string
  /** The API key that asked (project_api_keys.id). */
  keyId: string
  /** How the person confirmed. */
  via: 'mcp_elicitation'
}

let codecCache: { secret: string; codec: RequestStateCodec<PersonConfirmation> } | null = null

function codecFor(secret: string): RequestStateCodec<PersonConfirmation> {
  if (codecCache?.secret === secret) return codecCache.codec
  const codec = createRequestStateCodec<PersonConfirmation>({ secret, ttlMs: PERSON_CONFIRMATION_TTL_MS })
  codecCache = { secret, codec }
  return codec
}

function envSecret(): string | null {
  try {
    const env = (globalThis as { Deno?: { env: { get(n: string): string | undefined } } }).Deno?.env
    return env ? resolveRequestStateSecret(env) : null
  } catch {
    return null
  }
}

/** Sign a confirmation (hosted MCP server only). Null when no secret is configured. */
export async function signPersonConfirmation(
  input: Omit<PersonConfirmation, 'purpose' | 'via'>,
  opts: { secret?: string | null; now?: number } = {},
): Promise<string | null> {
  const secret = opts.secret ?? envSecret()
  if (!secret) return null
  return await codecFor(secret).sign({ purpose: 'person_confirmed', via: 'mcp_elicitation', ...input }, opts.now)
}

/**
 * Whether the request carries a valid confirmation for exactly this action,
 * target and key. Anything else (missing, forged, expired, replayed, another
 * action, another key) is false: the caller then asks for an approval.
 */
export async function verifyPersonConfirmation(
  token: string | null | undefined,
  expect: { action: ConfirmedAction; target: string; keyId: string | null | undefined },
  opts: { secret?: string | null; now?: number } = {},
): Promise<boolean> {
  if (!token || !expect.keyId) return false
  const secret = opts.secret ?? envSecret()
  if (!secret) return false
  const res = await codecFor(secret).verify(token, opts.now)
  if (!res.ok) return false
  const p = res.payload
  return (
    p?.purpose === 'person_confirmed' &&
    p.via === 'mcp_elicitation' &&
    p.action === expect.action &&
    p.target === expect.target &&
    p.keyId === expect.keyId
  )
}
