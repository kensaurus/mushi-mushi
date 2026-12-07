/**
 * FILE: apps/admin/src/lib/whoPaysChoice.ts
 * PURPOSE: The Start a fix "Who pays" options. Healthy saved Cursor accounts
 *          by label, most credit left first. The same rules as
 *          packages/server/supabase/functions/_shared/cursor-payer.ts.
 */

export interface WhoPaysAccount {
  id: string
  label: string
  remaining: number | null
  error: string | null
}

const SECRET_RE = /crsr_|sk-|ghp_|github_pat|xox[abpr]|Bearer\s/i

function payerLabel(label: string | null): string {
  const name = (label ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80)
  if (!name || SECRET_RE.test(name)) return 'Cursor account'
  return name
}

function accountError(row: {
  status: string | null
  test_status: string | null
  last_error: string | null
  exhausted_until: string | null
}, now: number): string | null {
  if (row.status && row.status !== 'active') return 'not active'
  if (row.test_status && row.test_status.startsWith('error')) return 'the key check failed'
  if (row.last_error) return 'it has an error'
  const until = row.exhausted_until ? Date.parse(row.exhausted_until) : NaN
  if (Number.isFinite(until) && until > now) return 'used up'
  return null
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

/** Cursor rows from GET /v1/admin/byok/keys, without the key or its hint. */
export function whoPaysAccounts(keys: readonly Record<string, unknown>[], now = Date.now()): WhoPaysAccount[] {
  const out: WhoPaysAccount[] = []
  for (const k of keys) {
    const provider = k.provider_slug ?? k.provider
    if (provider !== 'cursor') continue
    const id = str(k.id)
    if (!id || id.startsWith('legacy:')) continue
    const usage = k.usage
    const used = usage && typeof usage === 'object'
      ? ((usage as { total?: unknown; first?: unknown; other?: unknown }).total
        ?? (usage as { first?: unknown }).first
        ?? (usage as { other?: unknown }).other)
      : null
    const remaining = typeof used === 'number' && Number.isFinite(used) ? Math.max(0, Math.round(100 - used)) : null
    out.push({
      id,
      label: payerLabel(str(k.label)),
      remaining,
      error: accountError({
        status: str(k.status),
        test_status: str(k.test_status),
        last_error: str(k.last_error),
        exhausted_until: str(k.exhausted_until),
      }, now),
    })
  }
  return out
}

/** Mushi picks, then each healthy account. A failing account is left out. */
export function whoPaysOptions(accounts: readonly WhoPaysAccount[]): Array<{ value: string; label: string }> {
  const healthy = accounts.filter((a) => a.id && !a.error).sort((a, b) => {
    const ar = a.remaining ?? -1
    const br = b.remaining ?? -1
    if (br !== ar) return br - ar
    return a.label.localeCompare(b.label) || a.id.localeCompare(b.id)
  })
  if (!healthy.length) return []
  return [
    { value: 'auto', label: 'Mushi picks' },
    ...healthy.map((a) => ({ value: a.id, label: a.remaining == null ? a.label : `${a.label} · ${a.remaining}% left` })),
  ]
}
