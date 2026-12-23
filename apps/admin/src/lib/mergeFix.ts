/**
 * Console-initiated PR merge — calls POST /v1/admin/fixes/:id/merge.
 * User-confirmed; same post-merge bookkeeping as the GitHub webhook.
 * Every gate runs on the server (ADR 0088); only an owner or admin can merge
 * past a failed one, with a reason.
 *
 * R4-2 (the lead's decision, on the owner's delegation, 2026-12-10): `personProof` after "Verify
 * it's you" (lib/personProof.ts). Merge anyway and a merge ADR 0132 asks a person's read for need
 * it; any other merge without it is recorded as not verified.
 */

import { apiFetch } from './supabase'
import { mergeRefusalFrom, type MergeRefusal } from './mergeGates'
import { automationField } from './automatedBrowser'
import type { ProofResult } from './personProof'

export type MergeMethod = 'merge' | 'squash' | 'rebase'

export interface MergeFixResult {
  ok: boolean
  reportStatus?: string | null
  alreadyMerged?: boolean
  error?: string
  /** Server error code; `REVIEW_HOLD` when the AI review says hold (ADR 0030). */
  code?: string
  /** Every gate that refused the merge, and whether this person may merge past them (ADR 0088). */
  refusal?: MergeRefusal
  /** Why a person's proof was refused (PERSON_PROOF_REQUIRED). */
  reason?: string
}

export async function mergeFixAttempt(
  fixId: string,
  mergeMethod: MergeMethod = 'squash',
  opts: { override?: boolean; overrideReason?: string; personProof?: boolean; personProofId?: string } = {},
): Promise<MergeFixResult> {
  const res = await apiFetch<{
    merged?: boolean
    alreadyMerged?: boolean
    reportStatus?: string | null
  }>(`/v1/admin/fixes/${fixId}/merge`, {
    method: 'POST',
    body: JSON.stringify({
      mergeMethod,
      ...(opts.override ? { override: true } : {}),
      ...(opts.overrideReason ? { overrideReason: opts.overrideReason } : {}),
      ...(opts.personProof ? { personProof: true } : {}),
      // One item of a batch proved once (claimBatchProof, R4-2).
      ...(opts.personProofId ? { personProofId: opts.personProofId } : {}),
      ...automationField(),
    }),
  })

  if (!res.ok) {
    return {
      ok: false,
      error: res.error?.message ?? 'Merge failed',
      code: res.error?.code,
      refusal: mergeRefusalFrom(res, 'Merge failed') ?? undefined,
      ...(res.error?.reason ? { reason: res.error.reason } : {}),
    }
  }

  return {
    ok: true,
    reportStatus: res.data?.reportStatus ?? null,
    alreadyMerged: res.data?.alreadyMerged,
  }
}

/** A merge result in the shape lib/personProof.ts `withPersonProof` reads, with the result kept. */
export function mergeProofView(out: MergeFixResult): ProofResult & { out: MergeFixResult } {
  return {
    ok: out.ok,
    error: out.ok ? null : { code: out.code, message: out.error, reason: out.reason },
    data: { gates: out.refusal?.gates ?? [] },
    out,
  }
}

export type MergeEligibleFix = {
  pr_url?: string | null
  pr_number?: number | null
  pr_state?: string | null
  status?: string
  merged_at?: string | null
}

/** PR landed on the default branch — console merge is closed and filters should treat the loop as shipped. */
export function isFixMerged(fix: MergeEligibleFix): boolean {
  return fix.pr_state === 'merged' || fix.status === 'merged' || Boolean(fix.merged_at)
}

export function canMergeFix(fix: MergeEligibleFix): boolean {
  return getMergeBlockerReason(fix) === null
}

/**
 * Human-readable reason when console merge is unavailable — drives bulk-bar hints and per-card affordances.
 * @internal Exported for tests only.
 */
export function getMergeBlockerReason(fix: MergeEligibleFix): string | null {
  if (!fix.pr_url) return 'No pull request opened yet'
  if (!fix.pr_number) return 'PR number missing — refresh CI or open on GitHub'
  if (isFixMerged(fix)) return 'Already merged on GitHub'
  if (fix.pr_state === 'closed') return 'PR was closed without merging — reopen it on GitHub or start a new fix'
  if (fix.status !== 'completed' && fix.status !== 'merged') {
    return `Attempt status is “${fix.status ?? 'unknown'}” — only completed attempts can merge from the console`
  }
  return null
}

/**
 * "#71 merged, but …": why a merged pull request did not close this open bug (server
 * _shared/outside-fix-proof.ts). Null when the bug is closed or its fix ended another way.
 */
export function notInMergeReason(fix: { status?: string; error?: string | null } | null | undefined, reportStatus: string): string | null {
  if (fix?.status !== 'cancelled' || ['fixed', 'verified', 'resolved', 'dismissed'].includes(reportStatus)) return null
  return /^#\d+ merged, but /.test(fix.error ?? '') ? (fix.error ?? null) : null
}

/** Pick the fix attempt the UI should treat as "current" — not always [0]
 *  when a later failed retry exists after a successful PR open. */
export function pickPrimaryFixAttempt<
  T extends {
    status?: string
    pr_url?: string | null
    pr_number?: number | null
    pr_state?: string | null
    merged_at?: string | null
  },
>(attempts: T[] | undefined | null): T | undefined {
  if (!attempts?.length) return undefined
  const mergeable = attempts.find((a) => canMergeFix(a))
  if (mergeable) return mergeable
  const withOpenPr = attempts.find((a) => a.pr_url && a.status === 'completed' && a.pr_state !== 'closed')
  if (withOpenPr) return withOpenPr
  const inFlight = attempts.find((a) =>
    ['queued', 'running', 'dispatched'].includes(a.status ?? ''),
  )
  if (inFlight) return inFlight
  return attempts[0]
}
