/**
 * FILE: packages/server/supabase/functions/_shared/ux-captures.ts
 * PURPOSE: UX captures from any driver (ADR 0073, Plan 025 P2), with no I/O.
 *          `POST /v1/ux/captures` takes the pages a Maestro flow, adb, the iOS
 *          simulator, an SDK's debug screenshot or a browser wrote (PNG +
 *          facts.json, the scorecard's own capture layout) and opens a
 *          scorecard run for them, so the rubric, its probes and the judge
 *          score a phone screen exactly as they score a web page. Native runs
 *          carry a platform and a device for the UX runs list.
 *
 *          The wire shape, the run row, the page rows and the upload names.
 *
 * Pure apart from zod: vitest imports it directly.
 */

import { z } from 'npm:zod@3'
import { boundedArray } from './bounded-array.ts'
import { scorecardPageKey, UX_SCORECARD_PROMPT_VERSION } from './ux-scorecard.ts'
import { provenanceColumns, UxProvenanceFields } from './ux-provenance.ts'
import { thumbsWithShot } from './missed-screen.ts'
import { newUploadReview } from './upload-review.ts'
import { parseViewport, scorecardShotPath, scorecardSurfaceKey, scorecardSurfaceRow, UxScorecardFacts, UX_SCORECARD_RUN_ID_RE } from './ux-scorecard-io.ts'

export const UX_CAPTURE_PLATFORMS = ['web', 'ios', 'android', 'flutter', 'react_native', 'capacitor', 'other'] as const
export type UxCapturePlatform = (typeof UX_CAPTURE_PLATFORMS)[number]
export const UX_CAPTURE_SOURCES = ['playwright', 'maestro', 'adb', 'simctl', 'sdk', 'other'] as const
export type UxCaptureSource = (typeof UX_CAPTURE_SOURCES)[number]

/** Pages one upload request may hold (each is one model call when scored on the server). */
export const UX_CAPTURES_MAX_PAGES = 60
/**
 * Pages one check may hold, sent in parts of UX_CAPTURES_MAX_PAGES (live
 * re-score 2026-12-04: a 74-screen console had to drop 14 pages). The group
 * pass and the Screens page read up to 200 pages of a run.
 */
export const UX_CAPTURES_MAX_RUN_PAGES = 200
/**
 * The note a phone screen closes with when its capture did not check it (ADR 0113: its link
 * showed another screen, such as a sign-in or onboarding gate). mushi-ux upload writes it; the
 * Screens page shows the screen with its picture and this reason, never a score.
 */
export const UX_NOT_CHECKED_NOTE = 'Not checked: '
/**
 * The note a screen closes with when the check's AI budget ran out before its turn (hhtp
 * 2026-12-05: 1 screen held, 25 taken, 23 refused with a raw 402). mushi-ux upload writes
 * it with the number of screens the budget covered; the Screens page offers "Score the
 * rest", which holds more budget only when the person presses it.
 */
export const UX_BUDGET_NOT_SCORED_NOTE = 'Not scored: the AI budget held for this check covered '
/** Pure: the whole note, for `covered` screens scored before the budget ran out. */
export function budgetNotScoredNote(covered: number): string {
  const n = Math.max(0, Math.floor(covered))
  return `${UX_BUDGET_NOT_SCORED_NOTE}${n} screen${n === 1 ? '' : 's'}.`
}

/** A screen the check's AI budget ran out before (UX_BUDGET_NOT_SCORED_NOTE), never scored since. */
export function isBudgetLeftSurface(p: { status: string; note: string | null }): boolean {
  return p.status === 'blocked' && (p.note ?? '').startsWith(UX_BUDGET_NOT_SCORED_NOTE)
}
/** Bytes one screenshot may be; the client checks before it asks, the bucket enforces its own limit too. */
export const UX_CAPTURE_MAX_PNG_BYTES = 8 * 1024 * 1024
/** ux_surfaces.facts is capped at 64 KB stored (ux_surfaces_facts_check); refuse well before it. */
const UX_CAPTURE_MAX_FACTS_BYTES = 60_000

const Shot = z.enum(['early', 'settled'])

export const UxCapturesBody = z
  .object({
    /** The app, when the key or session does not name one. */
    projectId: z.string().uuid().optional(),
    /** Add the pages to this run (a retry); omit to open a new one. */
    runId: z.string().regex(UX_SCORECARD_RUN_ID_RE).optional(),
    platform: z.enum(UX_CAPTURE_PLATFORMS),
    device: z.string().trim().min(1).max(120).optional(),
    source: z.enum(UX_CAPTURE_SOURCES).optional(),
    /** What to call the app in the run's line ("glot.it Android"). */
    app: z.string().trim().min(1).max(120).optional(),
    /** WIDTHxHEIGHT in points; default the first page's viewport. */
    viewport: z.string().optional(),
    /** The most this run may spend on server scoring (default: its pages' estimate). */
    maxCostUsd: z.number().min(0.05).max(20).optional(),
    /** A check sent in parts: every screen it will hold, on its first part (its budget is held for all of them). */
    totalPages: z.number().int().min(1).max(UX_CAPTURES_MAX_RUN_PAGES).optional(),
    /** The console's own upload: once it is sent, the server reviews it (ux-upload-review.ts). A run opened without it is never taken over. */
    review: z.literal('server').optional(),
    /** Which build the screens show: app version, build, OTA, commit, address, time, OS, model (ux-provenance.ts). */
    ...UxProvenanceFields,
    pages: boundedArray(z.object({ facts: UxScorecardFacts, shots: boundedArray(Shot, 2, { min: 1 }), shotHash: z.string().regex(/^[0-9a-f]{16}$/).optional() }), UX_CAPTURES_MAX_PAGES, { min: 1 }),
  })
  .strict()
export type UxCapturesBody = z.infer<typeof UxCapturesBody>

/**
 * Pure: a refused body as one plain line that names the screen when the
 * problem is in one ("Screen \"Home\" (3rd): facts.path: …"), so the person
 * knows which file to fix.
 */
export function capturesBodyError(issues: ReadonlyArray<{ path: ReadonlyArray<string | number>; message: string }>, raw: unknown): string {
  const pages = (raw as { pages?: unknown } | null)?.pages
  return issues
    .slice(0, 3)
    .map((i) => {
      if (i.path[0] === 'pages' && typeof i.path[1] === 'number') {
        const f = Array.isArray(pages) ? (pages[i.path[1]] as { facts?: { label?: unknown; key?: unknown } } | undefined)?.facts : undefined
        const name = typeof f?.label === 'string' && f.label ? f.label : typeof f?.key === 'string' ? f.key : null
        const where = i.path.slice(2).join('.')
        return `Screen ${name ? `"${name.slice(0, 80)}" ` : ''}(number ${i.path[1] + 1})${where ? ` ${where}` : ''}: ${i.message}`
      }
      return `${i.path.join('.') || 'body'}: ${i.message}`
    })
    .join('; ')
}

/** Pure: the run's one-line description (ux_runs.detail). */
export function capturesDetail(b: Pick<UxCapturesBody, 'platform' | 'device' | 'app'>, viewport: string): string {
  const label: Record<UxCapturePlatform, string> = { web: 'Web', ios: 'iOS', android: 'Android', flutter: 'Flutter', react_native: 'React Native', capacitor: 'Capacitor', other: 'App' }
  return [b.app, label[b.platform], b.device, `viewport ${viewport}`].filter(Boolean).join(' · ').slice(0, 300)
}

/** Pure: the viewport the run records, or null when neither the body nor the pages give a valid one. */
export function capturesViewport(b: Pick<UxCapturesBody, 'viewport' | 'pages'>): string | null {
  if (b.viewport !== undefined) {
    const v = parseViewport(b.viewport)
    return v ? `${v.width}x${v.height}` : null
  }
  const first = b.pages[0]?.facts.viewport
  return first ? `${first.width}x${first.height}` : null
}

/** Pure: the ux_runs row a new captures run opens (kind scorecard, scored later by the server). */
export function capturesRunRow(b: UxCapturesBody, ctx: { projectId: string; localRunId: string; userId: string; viewport: string; now: Date }): Record<string, unknown> {
  const at = ctx.now.toISOString()
  return {
    project_id: ctx.projectId,
    local_run_id: ctx.localRunId,
    created_by: ctx.userId,
    kind: 'scorecard',
    mode: 'local',
    agent: 'ux-scorecard',
    model: 'server',
    status: 'running',
    start_url: null,
    platform: b.platform,
    device: b.device ?? null,
    capture_source: b.source ?? (b.platform === 'web' ? 'playwright' : 'other'),
    detail: capturesDetail(b, ctx.viewport),
    ...provenanceColumns(b),
    ...(b.review === 'server' ? { current_progress: newUploadReview({ app: b.app ?? 'this app', viewport: ctx.viewport, token: crypto.randomUUID() }) } : {}),
    counts: { pages: b.totalPages ?? b.pages.length, scored: 0, failed: 0, mean: null, causes: 0, prompt: UX_SCORECARD_PROMPT_VERSION },
    started_at: at,
    finished_at: null,
    updated_at: at,
  }
}

/** Pure: the upload name of one page's shot, as the score route and the console read it (`<surface-key>/<early|settled>.png`). */
export function captureShotName(pageKey: string, shot: 'early' | 'settled'): string {
  return `${scorecardSurfaceKey(scorecardPageKey(pageKey))}/${shot}.png`
}

/** Pure: the page rows (unscored) and the uploads a captures body asks for, or the first bad page key. */
export function capturesPlan(
  b: UxCapturesBody,
  ctx: { projectId: string; runRowId: string; now: Date },
): { ok: true; surfaces: Array<Record<string, unknown>>; uploads: Array<{ page: string; name: string; path: string }> } | { ok: false; message: string } {
  const seen = new Set<string>()
  const surfaces: Array<Record<string, unknown>> = []
  const uploads: Array<{ page: string; name: string; path: string }> = []
  for (const p of b.pages) {
    const key = scorecardPageKey(p.facts.key)
    const surfaceKey = scorecardSurfaceKey(key)
    const name = `"${(p.facts.label || key).slice(0, 80)}"`
    if (seen.has(surfaceKey)) return { ok: false, message: `Two pages have the key "${key.slice(0, 80)}". Give each screen its own key.` }
    // What the ux_surfaces checks enforce, refused here with the page's name (a DB refusal was a bare 500, live 2026-11-30).
    if (key.length > 500) return { ok: false, message: `The screen ${name} has a key over 500 characters. Shorten it.` }
    if (new TextEncoder().encode(JSON.stringify(p.facts)).length > UX_CAPTURE_MAX_FACTS_BYTES) return { ok: false, message: `The screen ${name} carries too much text in facts.json (over 60 KB). Trim its text.` }
    seen.add(surfaceKey)
    const names = [...new Set(p.shots)].map((s) => captureShotName(p.facts.key, s))
    for (const name of names) {
      const path = scorecardShotPath(ctx.projectId, ctx.runRowId, name)
      if (!path) return { ok: false, message: `The page key "${key.slice(0, 80)}" makes no valid screenshot name.` }
      uploads.push({ page: key, name, path })
    }
    // Shot names go on the row now; the score route reads the screenshots by them once uploaded.
    const row = scorecardSurfaceRow({ facts: { ...p.facts, key }, shots: names }, ctx)
    // The picture's hash, when the sender has it: the server's review sends it on, so an unchanged screen keeps its score.
    surfaces.push(p.shotHash ? { ...row, thumbs: thumbsWithShot(names, p.shotHash) } : row)
  }
  return { ok: true, surfaces, uploads }
}

/**
 * Pure: why a part of a check is refused, or null. The first part names every
 * screen the check will hold (`totalPages`); a later part may not take the
 * check past it, so its held budget always covers what it scores.
 */
export function capturesPartRefusal(input: { first: boolean; totalPages?: number; adding: number; planned: number | null; saved: number }): string | null {
  if (input.first) {
    if (input.totalPages !== undefined && input.totalPages < input.adding) return `totalPages (${input.totalPages}) is less than the ${input.adding} screens in this part.`
    return null
  }
  const planned = input.planned ?? input.saved
  if (input.saved + input.adding > planned) {
    return `This check was opened for ${planned} screens and has ${input.saved}; ${input.adding} more would pass it. Start a new check for the rest.`
  }
  return null
}

/** Pure: the surface keys a part's pages are stored under (as capturesPlan writes them). */
export function capturesSurfaceKeys(b: Pick<UxCapturesBody, 'pages'>): string[] {
  return [...new Set(b.pages.map((p) => scorecardSurfaceKey(scorecardPageKey(p.facts.key))))]
}
