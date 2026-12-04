// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/who-fixes.ts
 * PURPOSE: The rules behind the console's "Who fixes your bugs, and who pays"
 *          view (GET /v1/admin/who-fixes, api/routes/who-fixes.ts), kept pure
 *          so vitest loads them without Deno:
 *
 *            - each Cursor key's state in plain terms (works, refused, used
 *              up, off, not checked), from a live check when there is one,
 *              else from its last test, never guessed;
 *            - an app's Cursor keys in the order a cloud fix tries them
 *              (cursor-keys.ts), each with why it is skipped, and which one
 *              fixes. The fixing key is the dispatch's own pick, passed in,
 *              so the view and the bill cannot disagree;
 *            - who pays for Mushi Mushi's own fixer (its AI key or Mushi
 *              Mushi's allowance).
 */

import type { CursorKeyAnswer } from './cursor-key-check.ts'

/** A Cursor key's state, in the words the console shows. */
export type AccountState = 'works' | 'refused' | 'used_up' | 'off' | 'empty' | 'not_checked' | 'unknown'

/** A `byok_keys` row with provider 'cursor', as the view reads it. */
export interface CursorKeyRow {
  id: string
  label: string | null
  key_hint: string | null
  project_id: string | null
  organization_id: string | null
  owner_user_id?: string | null
  status: string
  test_status: string | null
  last_tested_at: string | null
  exhausted_until: string | null
  cooldown_until?: string | null
  spend_down_enabled: boolean | null
}

export interface AccountStateView {
  state: AccountState
  /** When the state was read: just now for a live check, else the key's last test. */
  checkedAt: string | null
  checkedLive: boolean
  /** Used up: when Cursor takes it again, if known. */
  until: string | null
}

const later = (iso: string | null | undefined, now: Date): boolean => !!iso && Date.parse(iso) > now.getTime()

/**
 * A pool key's state. `live` is Cursor's answer just now, or null when the
 * key was not checked (only the key each app's fixes use is). Turned off and
 * refused win over everything; a key Cursor refused before stays refused
 * until a new test.
 */
export function poolKeyState(row: CursorKeyRow, live: CursorKeyAnswer | null, now: Date): AccountStateView {
  const at = now.toISOString()
  if (row.status === 'disabled') return { state: 'off', checkedAt: null, checkedLive: false, until: null }
  if (live === 'refused') return { state: 'refused', checkedAt: at, checkedLive: true, until: null }
  if (row.status === 'auth_failed' || row.test_status === 'error_auth') {
    return { state: 'refused', checkedAt: row.last_tested_at, checkedLive: false, until: null }
  }
  if (later(row.exhausted_until, now)) return { state: 'used_up', checkedAt: row.last_tested_at, checkedLive: false, until: row.exhausted_until }
  if (row.status === 'quota_exhausted' && later(row.cooldown_until, now)) {
    return { state: 'used_up', checkedAt: row.last_tested_at, checkedLive: false, until: row.cooldown_until ?? null }
  }
  if (live === 'works') return { state: 'works', checkedAt: at, checkedLive: true, until: null }
  if (row.test_status === 'ok') return { state: 'works', checkedAt: row.last_tested_at, checkedLive: false, until: null }
  if (row.test_status === 'error_quota') return { state: 'used_up', checkedAt: row.last_tested_at, checkedLive: false, until: null }
  return { state: 'not_checked', checkedAt: null, checkedLive: false, until: null }
}

/** An app's Integrations key: what Cursor said just now (cursor-key-check.ts). */
export function integrationsKeyState(answer: CursorKeyAnswer, now: Date): AccountStateView {
  const at = now.toISOString()
  if (answer === 'works') return { state: 'works', checkedAt: at, checkedLive: true, until: null }
  if (answer === 'refused') return { state: 'refused', checkedAt: at, checkedLive: true, until: null }
  if (answer === 'empty') return { state: 'empty', checkedAt: at, checkedLive: true, until: null }
  return { state: 'unknown', checkedAt: null, checkedLive: false, until: null }
}

/** Why a cloud fix passes over a key. */
type StepSkip = 'refused' | 'empty' | 'used_up' | 'cannot_reach'

export interface CursorStep {
  /** A `byok_keys` id, `integrations:<projectId>`, or `server` (the self-host env key). */
  accountId: string
  skip: StepSkip | null
  /** The key the next cloud fix uses and bills. */
  fixes: boolean
}

/** What the dispatch picked (cursor-keys.ts CursorKeyPick, without the key). */
interface FixerPick {
  source: 'pool' | 'legacy' | 'env'
  keyId: string | null
}

export const SERVER_ACCOUNT_ID = 'server'
export const integrationsAccountId = (projectId: string): string => `integrations:${projectId}`

/**
 * An app's Cursor keys in the order a cloud fix tries them: its own keys, or
 * else its Integrations key; then its organization's shared keys and its
 * owners' universal keys, by priority (`candidates` is resolveLlmKeys'
 * order); the server key only when there is nothing else. `fixer` is the
 * dispatch's own pick after a refused Integrations key fell through
 * (cursorKeyForNewWork, then again with skipLegacy).
 */
export function cursorSteps(input: {
  projectId: string
  candidates: ReadonlyArray<{ keyId?: string | null; scope?: 'project' | 'organization' | 'universal'; source: 'byok' | 'env' }>
  /** Cursor's answer about the Integrations key; null when the app has none. */
  integrations: CursorKeyAnswer | null
  usedUp: ReadonlySet<string>
  cannotReach: (keyId: string) => boolean
  fixer: FixerPick | null
}): CursorStep[] {
  const pool = input.candidates.filter((c) => c.source === 'byok' && c.keyId)
  const own = pool.filter((c) => c.scope === 'project')
  const rest = pool.filter((c) => c.scope !== 'project')
  const env = input.candidates.some((c) => c.source === 'env')
  const fixer = input.fixer
  const steps: CursorStep[] = []
  for (const c of own) steps.push(poolStep(c.keyId!, input, fixer))
  if (own.length === 0 && input.integrations) {
    const skip = input.integrations === 'refused' ? 'refused' : input.integrations === 'empty' ? 'empty' : null
    steps.push({ accountId: integrationsAccountId(input.projectId), skip, fixes: fixer?.source === 'legacy' })
  }
  for (const c of rest) steps.push(poolStep(c.keyId!, input, fixer))
  if (env && pool.length === 0) steps.push({ accountId: SERVER_ACCOUNT_ID, skip: null, fixes: fixer?.source === 'env' })
  return steps
}

function poolStep(keyId: string, input: { usedUp: ReadonlySet<string>; cannotReach: (keyId: string) => boolean }, fixer: FixerPick | null): CursorStep {
  const skip: StepSkip | null = input.cannotReach(keyId) ? 'cannot_reach' : input.usedUp.has(keyId) ? 'used_up' : null
  return { accountId: keyId, skip, fixes: fixer?.source === 'pool' && fixer.keyId === keyId }
}

/** Who pays for Mushi Mushi's own fixer: the app's AI key, its organization's, an owner's, or Mushi Mushi's allowance. */
export type AiPayer = 'app' | 'shared' | 'universal' | 'mushi'

/**
 * From resolveLlmKeySources(['anthropic', 'openai']): the fixer tries the
 * app's Claude keys, then its OpenAI keys, then Mushi Mushi's own AI route
 * (llm-failover.ts withAnthropicOrOpenAi).
 */
export function aiPayer(sources: ReadonlyArray<string | null>): { payer: AiPayer; provider: 'anthropic' | 'openai' | null } {
  const providers = ['anthropic', 'openai'] as const
  for (let i = 0; i < providers.length; i++) {
    const s = sources[i]
    if (s === 'project') return { payer: 'app', provider: providers[i] }
    if (s === 'organization') return { payer: 'shared', provider: providers[i] }
    if (s === 'owner_universal') return { payer: 'universal', provider: providers[i] }
  }
  return { payer: 'mushi', provider: null }
}
