/**
 * FILE: packages/server/supabase/functions/_shared/key-action-scopes.ts
 * PURPOSE: The two key scopes that let a coding agent ASK Mushi to act
 *          (ADR 0088): fixes:merge (merge a fix's pull request) and
 *          fixes:dispatch (start a fix agent). Neither is implied by
 *          mcp:write, and a key holding one only asks: a person approves
 *          each request (approvals.ts).
 *
 *   - `withDispatchScope`: a newly minted key that carries mcp:write also
 *     gets fixes:dispatch, written out on the key (never implied), the same
 *     as migration 20261202200000 did for existing keys. fixes:merge is never
 *     added by default: an owner or admin switches it on per key.
 *   - `parseKeyScopeChange` / `applyKeyScopeChange`: the console switches
 *     (PATCH /v1/admin/projects/:id/keys/:keyId/scopes).
 */

export const KEY_ACTION_SCOPES = ['fixes:merge', 'fixes:dispatch'] as const
export type KeyActionScope = (typeof KEY_ACTION_SCOPES)[number]

const ACTION: ReadonlySet<string> = new Set(KEY_ACTION_SCOPES)

/** mcp:write keys also get fixes:dispatch, spelled out on the key. */
export function withDispatchScope<T extends string>(scopes: readonly T[]): Array<T | 'fixes:dispatch'> {
  const out: Array<T | 'fixes:dispatch'> = [...scopes]
  if (out.includes('mcp:write' as T) && !out.includes('fixes:dispatch')) out.push('fixes:dispatch')
  return out
}

export interface KeyScopeChange {
  add: KeyActionScope[]
  remove: KeyActionScope[]
}

function scopeList(v: unknown, field: string): KeyActionScope[] | { error: string } {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) return { error: `${field} must be a list of scopes` }
  const out: KeyActionScope[] = []
  for (const s of v) {
    if (typeof s !== 'string' || !ACTION.has(s)) {
      return { error: `Only ${KEY_ACTION_SCOPES.join(' and ')} can be switched on a key here; got ${JSON.stringify(s)}.` }
    }
    if (!out.includes(s as KeyActionScope)) out.push(s as KeyActionScope)
  }
  return out
}

/** `{ add?, remove? }` → the change, or a plain error. */
export function parseKeyScopeChange(body: { add?: unknown; remove?: unknown }): KeyScopeChange | { error: string } {
  const add = scopeList(body.add, 'add')
  if ('error' in add) return add
  const remove = scopeList(body.remove, 'remove')
  if ('error' in remove) return remove
  if (add.length === 0 && remove.length === 0) return { error: 'Say which scope to add or remove.' }
  if (add.some((s) => remove.includes(s))) return { error: 'A scope cannot be added and removed at once.' }
  return { add, remove }
}

/**
 * The key's scopes after the change. Only a coding-agent key (mcp:read or
 * mcp:write) may carry the action scopes, and a key never ends up empty.
 */
export function applyKeyScopeChange(scopes: readonly string[], change: KeyScopeChange): { scopes: string[] } | { error: string } {
  if (change.add.length > 0 && !scopes.some((s) => s === 'mcp:read' || s === 'mcp:write')) {
    return { error: 'Only a coding-agent key (MCP or the CLI) can ask to merge or start fixes. This key is not one.' }
  }
  const next = scopes.filter((s) => !change.remove.includes(s as KeyActionScope))
  for (const s of change.add) if (!next.includes(s)) next.push(s)
  if (next.length === 0) return { error: 'A key needs at least one scope.' }
  return { scopes: next }
}
