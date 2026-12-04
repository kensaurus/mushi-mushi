/**
 * FILE: packages/server/supabase/functions/_shared/ai-scan/invoke.ts
 * PURPOSE: Ask the security-check function to run the AI and agents scan of
 *          one app's GitHub repo now (ADR 0101), fire and forget. Only
 *          background.ts is imported, so `api-loop` and fix-merge.ts can call
 *          it without the scanner.
 */

import { runInBackground } from '../background.ts'

export type AiScanInvokeTrigger = 'manual' | 'mcp' | 'fix_merged'
/** Probes also resume a round the endpoint's daily limit split (the daily cron). */
export type ProbeInvokeTrigger = AiScanInvokeTrigger | 'resume'

declare const Deno: { env: { get(k: string): string | undefined } } | undefined

export function invokeAiScan(projectId: string, trigger: AiScanInvokeTrigger, runId: string | null = null): void {
  if (typeof Deno === 'undefined') return
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const internalSecret = Deno.env.get('MUSHI_INTERNAL_CALLER_SECRET') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !internalSecret) return
  runInBackground(
    fetch(`${supabaseUrl}/functions/v1/security-check`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${internalSecret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'ai_scan', projectId, trigger, runId }),
    }),
    'ai scan now',
  )
}

/**
 * Record a CLI push in the security-check function and wait for its answer.
 * The scanner's rule table lives there, so `api-loop` stays under its upload
 * budget. Throws when the function cannot be reached or refuses.
 */
/**
 * Endpoint probes (ADR 0107) in the security-check function. "verify" waits
 * for the answer (a person clicked Check now); "run" goes in the background
 * and the page polls ai_probe_runs.
 */
export async function verifyProbesInFunction(projectId: string): Promise<unknown> {
  if (typeof Deno === 'undefined') throw new Error('no Deno runtime')
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const internalSecret = Deno.env.get('MUSHI_INTERNAL_CALLER_SECRET') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !internalSecret) throw new Error('internal caller not configured')
  const res = await fetch(`${supabaseUrl}/functions/v1/security-check`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${internalSecret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'ai_probe_verify', projectId }),
  })
  const body = (await res.json().catch(() => null)) as { ok?: boolean; data?: unknown; error?: string } | null
  if (!res.ok || !body?.ok) throw new Error(body?.error ?? `security-check answered ${res.status}`)
  return body.data
}

export function invokeProbes(projectId: string, trigger: ProbeInvokeTrigger): void {
  if (typeof Deno === 'undefined') return
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const internalSecret = Deno.env.get('MUSHI_INTERNAL_CALLER_SECRET') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !internalSecret) return
  runInBackground(
    fetch(`${supabaseUrl}/functions/v1/security-check`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${internalSecret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'ai_probe', projectId, trigger }),
    }),
    'ai probes now',
  )
}

export async function pushAiScanToFunction(projectId: string, push: unknown): Promise<unknown> {
  if (typeof Deno === 'undefined') throw new Error('no Deno runtime')
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const internalSecret = Deno.env.get('MUSHI_INTERNAL_CALLER_SECRET') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !internalSecret) throw new Error('internal caller not configured')
  const res = await fetch(`${supabaseUrl}/functions/v1/security-check`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${internalSecret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'ai_scan_push', projectId, push }),
  })
  const body = (await res.json().catch(() => null)) as { ok?: boolean; data?: unknown; error?: string } | null
  if (!res.ok || !body?.ok) throw new Error(body?.error ?? `security-check answered ${res.status}`)
  return body.data
}


/** File a "Worth a look" item as a finding in the security-check function (ADR 0101); waits for the report id. */
export async function fileListedInFunction(projectId: string, key: string): Promise<{ reportId: string }> {
  if (typeof Deno === 'undefined') throw new Error('no Deno runtime')
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const internalSecret = Deno.env.get('MUSHI_INTERNAL_CALLER_SECRET') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !internalSecret) throw new Error('internal caller not configured')
  const res = await fetch(`${supabaseUrl}/functions/v1/security-check`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${internalSecret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'ai_scan_file', projectId, key }),
  })
  const body = (await res.json().catch(() => null)) as { ok?: boolean; data?: { reportId: string }; error?: string } | null
  if (!res.ok || !body?.ok || !body.data) throw new Error(body?.error ?? `security-check answered ${res.status}`)
  return body.data
}

/** ADR 0113: "Show the latest code" runs in the security-check function (the app's proved project, its key, the mailbox). Waits. */
export async function qaCodeInFunction(projectId: string): Promise<unknown> {
  if (typeof Deno === 'undefined') throw new Error('no Deno runtime')
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const internalSecret = Deno.env.get('MUSHI_INTERNAL_CALLER_SECRET') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !internalSecret) throw new Error('internal caller not configured')
  const res = await fetch(`${supabaseUrl}/functions/v1/security-check`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${internalSecret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'ai_probe_qa_code', projectId }),
  })
  const body = (await res.json().catch(() => null)) as { ok?: boolean; data?: unknown; error?: string } | null
  if (!res.ok || !body?.ok) throw new Error(body?.error ?? `security-check answered ${res.status}`)
  return body.data
}
