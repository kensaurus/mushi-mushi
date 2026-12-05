// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/cursor-key-check.ts
 * PURPOSE: Ask Cursor whether it takes a key (GET /v1/me), with four answers
 *          instead of a yes/no: it works, Cursor refused it (401/403), the
 *          vault entry is empty, or nobody knows (the vault or Cursor could
 *          not be read, or Cursor answered something else).
 *
 *          Spend-down only needs "refused or empty, or not"
 *          (spend-down-db.ts cursorLegacyKeyAlive, which reads this). The
 *          console's "Who fixes your bugs" view needs all four, so a key
 *          nobody could check never shows as working.
 *
 *          Answers are kept for 15 minutes per id, except an unread vault,
 *          which is asked again next time. No key or account name is kept.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

/** Cursor's answer about one key. */
export type CursorKeyAnswer = 'works' | 'refused' | 'empty' | 'unknown'

const CHECK_TTL_MS = 15 * 60_000
const answers = new Map<string, { answer: CursorKeyAnswer; at: number }>()

interface CheckOptions {
  fetchFn?: typeof fetch
  nowMs?: number
}

/**
 * One key, already read from the vault. `cacheId` names it in the cache (a
 * vault ref or a `byok_keys` id), never the key itself.
 */
export async function checkCursorKey(cacheId: string, key: string | null, o: CheckOptions = {}): Promise<CursorKeyAnswer> {
  const nowMs = o.nowMs ?? Date.now()
  const hit = answers.get(cacheId)
  if (hit && nowMs - hit.at < CHECK_TTL_MS) return hit.answer
  let answer: CursorKeyAnswer = 'empty'
  if (key) {
    try {
      const res = await (o.fetchFn ?? fetch)('https://api.cursor.com/v1/me', {
        headers: { Authorization: `Bearer ${key}`, 'User-Agent': 'mushi-mushi-key-check/1.0' },
        signal: AbortSignal.timeout(3_000),
      })
      answer = res.status === 401 || res.status === 403 ? 'refused' : res.ok ? 'works' : 'unknown'
    } catch {
      answer = 'unknown'
    }
  }
  answers.set(cacheId, { answer, at: nowMs })
  return answer
}

/**
 * An app's Integrations key (`project_settings.cursor_api_key_ref`): a vault
 * ref, or a key stored before the vault. An unread vault is 'unknown' and is
 * not kept, so the next call reads it again.
 */
export async function checkCursorKeyRef(db: SupabaseClient, ref: string, o: CheckOptions = {}): Promise<CursorKeyAnswer> {
  const nowMs = o.nowMs ?? Date.now()
  const hit = answers.get(ref)
  if (hit && nowMs - hit.at < CHECK_TTL_MS) return hit.answer
  let key: string | null = ref
  if (ref.startsWith('vault://')) {
    const { data, error } = await db.rpc('vault_get_secret', { secret_id: ref.slice('vault://'.length) })
    if (error) return 'unknown'
    key = typeof data === 'string' && data.length > 0 ? data : null
  }
  return checkCursorKey(ref, key, { ...o, nowMs })
}
