/**
 * FILE: packages/server/supabase/functions/_shared/screenshot-read.ts
 * PURPOSE: The picture behind a screenshot a web-fetch provider answered with
 *          (web-fetch-provider.ts), read safely. Its own file so only the
 *          functions that read screenshots (Screens' website check, in
 *          api-loop) carry it: api-ext and api-more are at their upload budget.
 *
 * No Deno globals at module scope; DNS and fetch are injectable for tests.
 */

import { guardedFetch, runtimeResolver, type DnsResolver } from './public-url-guard.ts'

export type ScreenshotRead = { ok: true; bytes: Uint8Array; type: 'image/png' | 'image/jpeg' } | { ok: false; why: string }

const DATA_IMAGE_RE = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=\s]+)$/

function base64Bytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ''))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/**
 * The picture behind a screenshot the provider answered with. A provider
 * answers with an address (the cloud: a storage link that expires in a day),
 * and a person's server could answer with any address at all
 * (http://169.254.169.254/…), so it is read only:
 *   - inline (`data:image/png;base64,…` or jpeg);
 *   - or from an https address that passes the public-address rules and DNS,
 *     with no redirect followed, a PNG or JPEG under `maxBytes`.
 */
export async function readScreenshot(src: string, opts: { maxBytes: number; timeoutMs?: number; fetchImpl?: typeof fetch; resolver?: DnsResolver | null }): Promise<ScreenshotRead> {
  const inline = DATA_IMAGE_RE.exec(src)
  if (inline) {
    let bytes: Uint8Array
    try {
      bytes = base64Bytes(inline[2]!)
    } catch {
      return { ok: false, why: 'The screenshot could not be read.' }
    }
    if (bytes.byteLength > opts.maxBytes) return { ok: false, why: 'The screenshot is too big.' }
    return { ok: true, bytes, type: inline[1] as 'image/png' | 'image/jpeg' }
  }
  if (!/^https:\/\//i.test(src)) return { ok: false, why: 'The screenshot address was refused: only https or an inline picture is read.' }
  let res: Response
  try {
    ;({ response: res } = await guardedFetch(src, {
      maxRedirects: 0,
      resolver: opts.resolver === undefined ? runtimeResolver() : opts.resolver,
      fetchImpl: opts.fetchImpl,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    }))
  } catch {
    return { ok: false, why: 'The screenshot address was refused: it is not a public https address, or it redirected.' }
  }
  const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
  const length = Number(res.headers.get('content-length') ?? '')
  if (!res.ok || (type !== 'image/png' && type !== 'image/jpeg')) {
    await res.body?.cancel().catch(() => {})
    return { ok: false, why: `The screenshot could not be read (${res.status}).` }
  }
  if (Number.isFinite(length) && length > opts.maxBytes) {
    await res.body?.cancel().catch(() => {})
    return { ok: false, why: 'The screenshot is too big.' }
  }
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (bytes.byteLength > opts.maxBytes) return { ok: false, why: 'The screenshot is too big.' }
  return { ok: true, bytes, type }
}
