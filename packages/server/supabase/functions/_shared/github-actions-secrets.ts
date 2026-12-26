/**
 * FILE: packages/server/supabase/functions/_shared/github-actions-secrets.ts
 * PURPOSE: GitHub Actions secrets and variables of a repo, through the REST
 *          API. Used by the SDK CI-secret sync (api/routes/project-ci-secrets.ts)
 *          and Screens' "Set it up for me" (api/routes/ux-capture-setup.ts).
 *
 * A secret is written sealed with the repo's public key (libsodium
 * crypto_box_seal), as GitHub requires. Mushi only ever reads a secret's name
 * and dates, never its value (GitHub never returns it). A variable's value is
 * readable, so a reader can check it holds what it should.
 *
 * The `write*` / `read*` helpers return the HTTP status instead of throwing,
 * so a caller can say which permission GitHub refused (403 / 404); the `write*`
 * ones add `why` when GitHub refused for another reason (github-refusal.ts).
 */

import { ghFetch, ghFetchOptional } from './github-pr.ts'
import { GithubApiError } from './github-api-error.ts'
import { githubRefusalOfAnswer, type GithubRefusal } from './github-refusal.ts'

const GH_API = 'https://api.github.com'

export function ghActionsHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'mushi-mushi/1.0',
    'Content-Type': 'application/json',
  }
}

interface GhPublicKey {
  key_id: string
  key: string
}

/**
 * Encrypt a secret value with the repo's libsodium public key (sealed box),
 * as required by the GitHub Actions Secrets API. Deno has no built-in sealed
 * box, so libsodium-wrappers loads from esm.sh at run time (a remote import:
 * it adds nothing to the function's upload size).
 */
export async function encryptSecret(publicKeyB64: string, secretValue: string): Promise<string> {
  // @ts-ignore — esm.sh dynamic import not in Deno type stubs
  const { default: _sodium } = await import('https://esm.sh/libsodium-wrappers@0.7.13')
  await _sodium.ready
  const sodium = _sodium as {
    ready: Promise<void>
    from_base64: (s: string, v?: number) => Uint8Array
    crypto_box_seal: (msg: Uint8Array, pk: Uint8Array) => Uint8Array
    to_base64: (b: Uint8Array, v?: number) => string
    base64_variants: { ORIGINAL: number }
  }

  const binKey = sodium.from_base64(publicKeyB64, sodium.base64_variants.ORIGINAL)
  const binSecret = new TextEncoder().encode(secretValue)
  const encryptedBytes = sodium.crypto_box_seal(binSecret, binKey)
  return sodium.to_base64(encryptedBytes, sodium.base64_variants.ORIGINAL)
}

/** List existing Actions secret names for a repo. */
export async function listRepoSecretNames(owner: string, repo: string, token: string): Promise<string[]> {
  const data = await ghFetchOptional(
    `${GH_API}/repos/${owner}/${repo}/actions/secrets?per_page=100`,
    { method: 'GET', headers: ghActionsHeaders(token) },
  ) as { secrets?: Array<{ name: string }> } | null
  return data?.secrets?.map((s) => s.name) ?? []
}

/** List existing Actions variable names for a repo. */
export async function listRepoVariableNames(owner: string, repo: string, token: string): Promise<string[]> {
  const data = await ghFetchOptional(
    `${GH_API}/repos/${owner}/${repo}/actions/variables?per_page=100`,
    { method: 'GET', headers: ghActionsHeaders(token) },
  ) as { variables?: Array<{ name: string }> } | null
  return data?.variables?.map((v) => v.name) ?? []
}

/** Write one Actions secret (sealed-box encrypted). Throws on any GitHub refusal. */
export async function putRepoSecret(
  owner: string,
  repo: string,
  name: string,
  value: string,
  token: string,
): Promise<void> {
  const pubKeyData = (await ghFetch(
    `${GH_API}/repos/${owner}/${repo}/actions/secrets/public-key`,
    { method: 'GET', headers: ghActionsHeaders(token) },
  )) as GhPublicKey

  const encryptedValue = await encryptSecret(pubKeyData.key, value)

  await ghFetch(`${GH_API}/repos/${owner}/${repo}/actions/secrets/${name}`, {
    method: 'PUT',
    headers: ghActionsHeaders(token),
    body: JSON.stringify({
      encrypted_value: encryptedValue,
      key_id: pubKeyData.key_id,
    }),
  })
}

/** Write one Actions variable (plaintext). Throws on any GitHub refusal. */
export async function putRepoVariable(
  owner: string,
  repo: string,
  name: string,
  value: string,
  token: string,
): Promise<void> {
  // Try PATCH first (update existing); fall back to POST (create new).
  const patchRes = await fetch(`${GH_API}/repos/${owner}/${repo}/actions/variables/${name}`, {
    method: 'PATCH',
    headers: ghActionsHeaders(token),
    body: JSON.stringify({ name, value }),
  })
  if (patchRes.status === 404) {
    await ghFetch(`${GH_API}/repos/${owner}/${repo}/actions/variables`, {
      method: 'POST',
      headers: ghActionsHeaders(token),
      body: JSON.stringify({ name, value }),
    })
  } else if (!patchRes.ok) {
    const txt = await patchRes.text()
    throw new GithubApiError(`GitHub PATCH variable ${name} → ${patchRes.status}: ${txt.slice(0, 200)}`, patchRes.url, patchRes, txt, token)
  }
}

// ── Status-returning helpers (Screens "Set it up for me") ──────────────────

/** GitHub did not take a write: its HTTP status (0 = no answer), and why when it refused (github-refusal.ts). */
export type GhRefused = { ok: false; status: number; why?: GithubRefusal | null }
export type GhWrite = { ok: true } | GhRefused

async function refused(url: string, res: Response | null, token: string): Promise<GhRefused> {
  if (!res) return { ok: false, status: 0 }
  return { ok: false, status: res.status, why: githubRefusalOfAnswer(url, res, await res.text().catch(() => ''), token) }
}

const TIMEOUT_MS = 10_000

async function call(url: string, init: RequestInit): Promise<Response | null> {
  return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => null)
}

/** Seal and PUT one secret. The value is never logged or returned. */
export async function writeActionsSecret(owner: string, repo: string, name: string, value: string, token: string): Promise<GhWrite> {
  const api = `${GH_API}/repos/${owner}/${repo}/actions/secrets`
  const keyRes = await call(`${api}/public-key`, { headers: ghActionsHeaders(token) })
  if (!keyRes?.ok) return await refused(`${api}/public-key`, keyRes, token)
  const pub = (await keyRes.json().catch(() => null)) as GhPublicKey | null
  if (!pub?.key || !pub.key_id) return { ok: false, status: 0 }
  const sealed = await encryptSecret(pub.key, value)
  const put = await call(`${api}/${encodeURIComponent(name)}`, {
    method: 'PUT',
    headers: ghActionsHeaders(token),
    body: JSON.stringify({ encrypted_value: sealed, key_id: pub.key_id }),
  })
  return put && (put.status === 201 || put.status === 204) ? { ok: true } : await refused(api, put, token)
}

/** Create or update one variable (PATCH, POST when it does not exist yet). */
export async function writeActionsVariable(owner: string, repo: string, name: string, value: string, token: string): Promise<GhWrite> {
  const api = `${GH_API}/repos/${owner}/${repo}/actions/variables`
  const body = JSON.stringify({ name, value })
  const patch = await call(`${api}/${encodeURIComponent(name)}`, { method: 'PATCH', headers: ghActionsHeaders(token), body })
  if (patch && patch.status === 204) return { ok: true }
  if (patch?.status !== 404) return await refused(api, patch, token)
  const post = await call(api, { method: 'POST', headers: ghActionsHeaders(token), body })
  return post?.status === 201 ? { ok: true } : await refused(api, post, token)
}

/** A secret's name and dates (never its value): present, missing, or null when GitHub would not say. */
export async function readActionsSecret(owner: string, repo: string, name: string, token: string): Promise<{ present: true; updatedAt: string | null } | { present: false } | null> {
  const res = await call(`${GH_API}/repos/${owner}/${repo}/actions/secrets/${encodeURIComponent(name)}`, { headers: ghActionsHeaders(token) })
  if (res?.status === 404) return { present: false }
  if (!res?.ok) return null
  const j = (await res.json().catch(() => null)) as { updated_at?: string; created_at?: string } | null
  return { present: true, updatedAt: j?.updated_at ?? j?.created_at ?? null }
}

/** A variable's value: present with its value, missing, or null when GitHub would not say. */
export async function readActionsVariable(owner: string, repo: string, name: string, token: string): Promise<{ present: true; value: string } | { present: false } | null> {
  const res = await call(`${GH_API}/repos/${owner}/${repo}/actions/variables/${encodeURIComponent(name)}`, { headers: ghActionsHeaders(token) })
  if (res?.status === 404) return { present: false }
  if (!res?.ok) return null
  const j = (await res.json().catch(() => null)) as { value?: string } | null
  return { present: true, value: typeof j?.value === 'string' ? j.value : '' }
}
