/**
 * FILE: apps/admin/src/components/projects/RevokeKeyReason.tsx
 * PURPOSE: The Revoke dialog's optional "Why?" field, and the DELETE it sends.
 *          The reason is kept in the key's `api_key.revoked` audit row
 *          (project-keys.ts), so the audit log says why a key stopped working,
 *          not only which one (user-walk 2026-12-06). It travels in the body,
 *          never the URL, so it stays out of request logs.
 */

import { Input } from '../ui'

/** The server keeps at most this many characters. */
const REVOKE_REASON_MAX = 500

/** The request for a key revoke; a blank reason sends no body, as before. */
export function revokeKeyInit(reason: string): { method: 'DELETE'; body?: string } {
  const text = reason.trim()
  return text ? { method: 'DELETE', body: JSON.stringify({ reason: text.slice(0, REVOKE_REASON_MAX) }) } : { method: 'DELETE' }
}

export function RevokeKeyReasonField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="space-y-1">
      <Input
        label="Why? (optional)"
        value={value}
        maxLength={REVOKE_REASON_MAX}
        onChange={(e) => onChange(e.currentTarget.value)}
        placeholder="For example: leaked in a CI log"
        data-testid="revoke-key-reason"
      />
      <p className="text-xs text-fg-muted">Kept in the audit log with the key it names.</p>
    </div>
  )
}
