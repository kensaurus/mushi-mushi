/**
 * FILE: packages/server/supabase/functions/_shared/screens-recheck.ts
 * PURPOSE: Screens checks again after a deploy (opt-in per app, ADR 0110
 *          amendment 2026-12-04), the parts with no I/O.
 *
 *          The signal is the one Mushi already receives for every app: a
 *          production deploy (`deploy_observations`: GitHub deployments and
 *          workflow runs). Mushi releases were not used (none published since
 *          May on the owner's apps), and the version a site shows is often
 *          not recorded.
 *
 *          The re-check is the same kind as the app's newest check, so it
 *          never replaces a fuller check with a thinner one:
 *            - a website check (signed out) → a website check;
 *            - signed-in pages on a computer → the same, queued for it;
 *            - a folder upload or a phone capture → none (the toggle says why).
 *
 *          Guards: opt-in (off by default, owner or admin); a deploy newer
 *          than the newest check and at least 10 minutes old (it has gone
 *          live); no check open; at most one automatic check per app a day.
 *          The start itself goes through the same code as a press (its
 *          budget, Firecrawl key and address checks).
 *
 * Pure: no Deno globals, no npm: specifiers, so vitest imports it directly.
 */

/** A deploy goes live over a few minutes; the check waits this long after it was seen. */
export const RECHECK_SETTLE_MS = 10 * 60_000
/** At most one automatic check per app in this long. */
export const RECHECK_MIN_GAP_MS = 24 * 3_600_000
/** The words an automatic check's run row starts with, so the next tick finds the last one. */
export const RECHECK_DETAIL_PREFIX = 'After deploy'

export type RecheckKind = 'site' | 'signed_in'

/** The newest check's row, as far as the kind goes. */
export interface RecheckRun {
  status: string
  started_at: string
  mode: string | null
  platform: string | null
  capture_source: string | null
  start_url: string | null
  device: string | null
  current_progress: unknown
}

/** Pure: which kind of check repeats the newest one, or why none does. */
export function recheckKind(run: RecheckRun | null): { kind: RecheckKind; viewport: 'phone' | 'desktop' } | { kind: null; why: string } {
  if (!run) return { kind: null, why: 'Run a first check: Mushi Mushi repeats the same kind after each deploy.' }
  const viewport = /phone/i.test(run.device ?? '') ? 'phone' : 'desktop'
  const p = run.current_progress as { kind?: unknown; platform?: unknown } | null
  if (p?.kind === 'worker_capture' && p.platform === 'web') return { kind: 'signed_in', viewport }
  // "Check my site" runs are stored by the capture upload with mode 'local', so the progress kind names them.
  if (!isPhoneCheck(run) && run.start_url && (p?.kind === 'site_check' || run.mode === 'cloud')) return { kind: 'site', viewport }
  if (isPhoneCheck(run)) return { kind: null, why: 'Your only checks are of the phone app. Mushi Mushi repeats website checks and signed-in pages only: check your website once, and Mushi Mushi repeats that.' }
  return { kind: null, why: 'Your last check was a folder of screenshots, which Mushi Mushi cannot take again by itself. Check your website or its signed-in pages once, and Mushi Mushi repeats that.' }
}

/** Pure: a check of the phone app (Android or iOS), which a website re-check neither repeats nor waits on. */
export function isPhoneCheck(run: Pick<RecheckRun, 'platform'>): boolean {
  return !!run.platform && run.platform !== 'web'
}

/**
 * Pure: the check "Check again after each deploy" repeats: the newest
 * finished website check (signed out, signed in, or a folder, which says why
 * it cannot repeat). A newer phone capture is another kind and does not hide
 * it; with no website check at all, the newest check says why.
 */
export function recheckSource<T extends RecheckRun>(runs: T[]): T | null {
  const done = runs.filter((r) => r.status === 'done')
  return done.find((r) => !isPhoneCheck(r)) ?? done[0] ?? null
}

/** A production deploy Mushi saw. */
export interface RecheckDeploy {
  observed_at: string
  observed_version: string | null
  observed_commit: string | null
}

/** Pure: how the check names the deploy it followed ("1.4.2", "commit 1a2b3c4", "a deploy"). */
export function recheckDeployLabel(d: RecheckDeploy): string {
  const v = (d.observed_version ?? '').trim()
  if (v && v.length <= 40 && !/\s/.test(v)) return v
  const c = (d.observed_commit ?? '').trim()
  if (/^[0-9a-f]{7,40}$/i.test(c)) return `commit ${c.slice(0, 7)}`
  return 'a deploy'
}

/**
 * Pure: the deploy a check is due for now, or null. `newestCheckAt` is the
 * newest check of any kind (a person's press counts too); `lastAutoAt` the
 * newest automatic one; `triedAt` when the tick last tried to start one,
 * whatever came of it (a deploy seen before then was already tried).
 */
export function recheckDue(input: { deploy: RecheckDeploy | null; newestCheckAt: string | null; lastAutoAt: string | null; checkOpen: boolean; now: Date; triedAt?: string | null }): RecheckDeploy | null {
  const { deploy, now } = input
  if (!deploy || input.checkOpen) return null
  const seen = Date.parse(deploy.observed_at)
  if (!Number.isFinite(seen) || now.getTime() - seen < RECHECK_SETTLE_MS) return null
  // A start refused for this deploy (budget spent, no Firecrawl key, no computer) is not tried again every minute.
  const tried = input.triedAt ? Date.parse(input.triedAt) : Number.NaN
  if (Number.isFinite(tried) && seen <= tried) return null
  const newest = input.newestCheckAt ? Date.parse(input.newestCheckAt) : Number.NaN
  if (Number.isFinite(newest) && newest >= seen) return null
  const last = input.lastAutoAt ? Date.parse(input.lastAutoAt) : Number.NaN
  if (Number.isFinite(last) && now.getTime() - last < RECHECK_MIN_GAP_MS) return null
  return deploy
}

/** Pure: the run row's detail for an automatic check, read back by the console's check line. */
export function recheckDetail(d: RecheckDeploy, rest: string): string {
  return `${RECHECK_DETAIL_PREFIX} ${recheckDeployLabel(d)} · ${rest}`.slice(0, 300)
}
