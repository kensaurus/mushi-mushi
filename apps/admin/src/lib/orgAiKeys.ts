/**
 * FILE: apps/admin/src/lib/orgAiKeys.ts
 * PURPOSE: Words for an organization's AI keys (lead, 2026-12-05): the
 *          Members › AI keys tab (GET/DELETE /v1/org/:id/byok/keys) and the
 *          sentence after a key is removed anywhere, saying where the same key
 *          is still saved. Pure, so the wording is tested without rendering.
 */

export type OrgKeyRemoval = 'yes' | 'if_dead' | 'no'

export interface OrgAiKey {
  id: string
  provider: string
  providerName: string
  label: string | null
  keyHint: string | null
  status: string
  testStatus: string | null
  lastTestedAt: string | null
  lastError: string | null
  scope: 'organization' | 'universal'
  ownedByMe: boolean
  removal: OrgKeyRemoval
  createdAt: string | null
}

export interface OrgAiKeysResponse {
  organization: { id: string; name: string; slug: string | null; apps: number }
  role: string
  keys: OrgAiKey[]
}

export interface KeyCopies {
  places: Array<{ scope: 'project' | 'organization' | 'universal'; organizationId: string | null; organizationName: string | null; organizationSlug: string | null; projectName: string | null }>
  hidden: number
}

/** Where a key is used, in plain words. */
export function orgKeyScopeLine(key: Pick<OrgAiKey, 'scope' | 'ownedByMe'>, orgName: string): string {
  if (key.scope === 'organization') return `Shared by every app in ${orgName}`
  return key.ownedByMe ? 'Your key for all your apps' : "Another owner's key for all of their apps"
}

/** The key's last test, as a person reads it; the provider's refusal first. */
export function orgKeyHealthWord(key: Pick<OrgAiKey, 'status' | 'testStatus'>): { word: string; tone: 'ok' | 'danger' | 'warn' | 'neutral' } {
  if (key.testStatus === 'error_auth' || key.status === 'auth_failed') return { word: 'Rejected by the provider', tone: 'danger' }
  if (key.status === 'disabled') return { word: 'Turned off', tone: 'neutral' }
  if (key.testStatus === 'error_quota' || key.status === 'quota_exhausted') return { word: 'Out of quota', tone: 'warn' }
  if (key.testStatus === 'ok') return { word: 'Works', tone: 'ok' }
  return { word: 'Not tested yet', tone: 'neutral' }
}

/** The button for one key, or null when this person cannot remove it here. */
export function orgKeyRemoveLabel(key: Pick<OrgAiKey, 'removal'>): string | null {
  if (key.removal === 'yes') return 'Remove'
  if (key.removal === 'if_dead') return 'Remove if it no longer works'
  return null
}

/** Why a key has no button: one sentence, so a read-only row never looks broken. */
export function orgKeyNoRemoveReason(key: Pick<OrgAiKey, 'scope'>): string {
  return key.scope === 'organization'
    ? 'An owner or admin can remove it.'
    : 'Only its owner can remove it. An owner or admin can remove it once it stops working.'
}

/** The confirm text for a removal. */
export function orgKeyRemoveConfirm(key: Pick<OrgAiKey, 'removal' | 'scope' | 'providerName' | 'keyHint'>, orgName: string): string {
  const which = `the ${key.providerName} key${key.keyHint ? ` ending in ${key.keyHint.replace(/^[.…]+/, '')}` : ''}`
  if (key.removal === 'if_dead') {
    return `Mushi tests ${which} first. It is removed only if ${key.providerName} rejects it, and then from every organization its owner uses it in. Its owner gets an email.`
  }
  return key.scope === 'organization'
    ? `Every app in ${orgName} stops using ${which}. Apps with a key of their own keep it.`
    : `All your apps stop using ${which}.`
}

/**
 * After a removal: where the same key is still saved, or null when nowhere.
 * Names only places the person belongs to; the rest are counted.
 */
export function keyCopiesSentence(copies: KeyCopies | null | undefined): string | null {
  if (!copies || (copies.places.length === 0 && copies.hidden === 0)) return null
  const names = copies.places.map((p) =>
    p.scope === 'universal' ? 'your key for all your apps' : p.projectName ? `${p.projectName} (${p.organizationName ?? 'an organization'})` : (p.organizationName ?? 'an organization'),
  )
  if (copies.hidden > 0) names.push(`${copies.hidden} other ${copies.hidden === 1 ? 'place' : 'places'} you can't see`)
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  return `The same key is still saved in ${list}. If it no longer works, remove it there too.`
}

/** Links to the AI keys pages of the organizations named in `copies`. */
export function keyCopyLinks(copies: KeyCopies | null | undefined): Array<{ label: string; to: string }> {
  const seen = new Set<string>()
  const out: Array<{ label: string; to: string }> = []
  for (const p of copies?.places ?? []) {
    if (!p.organizationId || seen.has(p.organizationId)) continue
    seen.add(p.organizationId)
    out.push({ label: `AI keys in ${p.organizationName ?? 'that organization'}`, to: orgAiKeysPath(p.organizationId) })
  }
  return out
}

/** The organization's AI keys tab. */
export function orgAiKeysPath(organizationId: string): string {
  return `/organization/members?${new URLSearchParams({ org: organizationId, tab: 'keys' }).toString()}`
}
