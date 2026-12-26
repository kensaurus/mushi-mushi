/** The gateway an embedding call (embeddings.ts) goes to: its base URL, its host name, and what an answer without an embedding says. */

/**
 * Normalise a BYOK / env base URL to the form the embeddings call expects.
 *
 * Convention: callers of `createEmbedding` append `/v1/embeddings` to the
 * returned `baseUrl`. If the stored BYOK value already includes the `/v1`
 * version prefix (which is the OpenAI SDK default — e.g. OpenRouter stores
 * `https://openrouter.ai/api/v1`), we'd hit `/api/v1/v1/embeddings` and get
 * a Next.js 404 HTML page — the exact failure that kept the glot.it repo
 * index at 0 rows.
 *
 * Sentry MUSHI-MUSHI-SERVER-G/B (regression, 2026-04-23): the original fix
 * stripped exactly ONE trailing `/v1` segment — so a stored URL of
 * `https://openrouter.ai/api/v1/v1` (a doubled prefix that crept in via copy-
 * paste from the OpenAI Python SDK docs, or a settings UI that auto-appends
 * `/v1`) leaked one suffix through and produced the same `/api/v1/v1/embeddings`
 * 404. Loop the strip so the function is idempotent against any number of
 * trailing `/v1` segments and any trailing-slash mix.
 */
export function normalizeOpenAiBaseUrl(raw: string | null | undefined): string {
  let trimmed = (raw ?? '').trim().replace(/\/+$/, '')
  if (!trimmed) return 'https://api.openai.com'
  // Strip every trailing `/v1` (and any slashes that re-surface between hops)
  // so `…/api`, `…/api/v1`, `…/api/v1/`, `…/api/v1/v1` all collapse to `…/api`.
  while (/\/v1\/*$/i.test(trimmed)) {
    trimmed = trimmed.replace(/\/v1\/*$/i, '').replace(/\/+$/, '')
  }
  return trimmed
}

/**
 * Return the hostname of a base URL, or the raw string if it isn't parsable.
 * Used purely for error-message context (e.g. "openrouter.ai" vs "api.openai.com")
 * so an operator seeing a Sentry event knows which gateway returned the bad
 * payload without us leaking the full URL (which may contain auth in the
 * path for self-hosted proxies).
 */
export function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname
  } catch {
    return baseUrl
  }
}

/**
 * Extract a human-useful diagnostic string from a 200-OK response body that
 * *didn't* contain an embedding.
 *
 * Why this exists: `createEmbedding` originally threw a bare
 * `'No embedding returned from API'` whenever `data[0].embedding` was
 * missing, which is exactly what fired MUSHI-MUSHI-SERVER-B — we only knew
 * the embedding call failed, never *why*. OpenAI-compatible gateways
 * (OpenRouter, Together, Groq, etc.) tend to return `200 OK` with an
 * `{ error: { message, code, type } }` envelope for:
 *   - model routing failures (unprefixed model name on OpenRouter)
 *   - quota / credit exhaustion
 *   - content filter rejections
 *   - per-model capability gaps ("this model doesn't support embeddings")
 *
 * Surfacing `error.message` (when present) or the first 300 chars of the raw
 * body gives the admin an actionable signal in Sentry `extra.error` without
 * us guessing what each gateway does.
 */
export function describeEmptyEmbeddingResponse(result: unknown): string {
  if (result && typeof result === 'object') {
    const r = result as { error?: { message?: string; code?: string | number; type?: string } }
    if (r.error?.message) {
      const code = r.error.code !== undefined ? ` (code=${r.error.code})` : ''
      return `${r.error.message}${code}`
    }
  }
  try {
    const raw = JSON.stringify(result)
    return raw.length > 300 ? `${raw.slice(0, 300)}…` : raw
  } catch {
    return String(result)
  }
}
