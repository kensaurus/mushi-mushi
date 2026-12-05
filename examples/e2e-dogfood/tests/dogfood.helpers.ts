/**
 * The widget specs drive the SDK inside a dogfood app (glot.it under `/glot-it`, or a preview set
 * with MUSHI_DOGFOOD_URL). No app is served on the live-console CI run, so these specs skip with
 * this reason, the same way `sdk-widget-a11y.spec.ts` always has. A fixture page with an ingest
 * stub (like examples/realworld) would let them run in CI; it is listed as an open decision.
 */
import type { APIRequestContext } from '@playwright/test'

export const DOGFOOD_URL = (process.env.MUSHI_DOGFOOD_URL ?? 'http://localhost:3000').replace(/\/$/, '')

export async function dogfoodUnreachable(request: APIRequestContext, path: string): Promise<string | null> {
  try {
    const res = await request.get(`${DOGFOOD_URL}${path}`, { timeout: 8_000 })
    if (res.ok()) return null
  } catch {
    /* unreachable */
  }
  return `Dogfood app not reachable at ${DOGFOOD_URL}${path}: start glot.it or set MUSHI_DOGFOOD_URL`
}
