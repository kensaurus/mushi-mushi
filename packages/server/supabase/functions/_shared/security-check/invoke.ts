/**
 * FILE: packages/server/supabase/functions/_shared/security-check/invoke.ts
 * PURPOSE: Ask the security-check function (ADR 0095) to check one app now,
 *          fire and forget. No other imports beyond background.ts, so `api`,
 *          `api-loop` and fix-merge.ts can call it without the detectors.
 */

import { runInBackground } from '../background.ts'

export type SecurityCheckTrigger = 'manual' | 'mcp' | 'fix_merged' | 'verify_fix'

declare const Deno: { env: { get(k: string): string | undefined } } | undefined

export function invokeSecurityCheck(projectId: string, trigger: SecurityCheckTrigger): void {
  if (typeof Deno === 'undefined') return
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const internalSecret = Deno.env.get('MUSHI_INTERNAL_CALLER_SECRET') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !internalSecret) return
  // The daily re-test checks the app anyway if this call is lost.
  runInBackground(
    fetch(`${supabaseUrl}/functions/v1/security-check`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${internalSecret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, trigger }),
    }),
    'security check now',
  )
}
