/**
 * FILE: packages/server/supabase/functions/_shared/route-request-params.ts
 * PURPOSE: A KENSAURUS AI route's request params (CONTRACT §7, §10) reach the
 *          chat-completions request of the candidate that runs them, without
 *          every call site passing them along.
 *
 * `withPlatformRoute` (llm-failover.ts) runs each OpenAI-family candidate
 * inside `runWithRouteParams`; the fetch wrapper in openai-compat.ts reads the
 * active params and adds them to the request body:
 *   - `reasoning_effort`: OpenAI takes `reasoning_effort`, OpenRouter
 *     `reasoning: { effort }`. Luna rows say 'none' (latency and cost), Sol
 *     rows 'low' (Sol refuses 'none').
 *   - `temperature`, `max_output_tokens`: used when the caller set none.
 *   - `body`: extra chat-completions fields from the row, merged in.
 * Claude calls read the same params in claude-messages.ts (`thinking`,
 * `effort`, `max_output_tokens`, `temperature`).
 * A field the caller already set wins. Only route calls carry route params,
 * so an app's own key (BYOK) gets none of them.
 *
 * One exception, by policy (openrouter-privacy.ts, ADR 0096): `openrouter_privacy`
 * adds OpenRouter's `provider` data-policy fields, on OpenRouter's host only.
 * Every platform OpenRouter candidate runs with 'no_training'; an app's own
 * OpenRouter key runs with its project's setting (`runWithOpenRouterPrivacy`).
 * Fields the row or caller set in `provider` win, field by field.
 * Plain module (no npm), so the api function's static graph stays small.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { openRouterPrivacyFields, parseOpenRouterPrivacy, rewritePrivacy404, type OpenRouterPrivacy } from './openrouter-privacy.ts'

const active = new AsyncLocalStorage<Record<string, unknown>>()

/** Run `fn` with this route candidate's params active for its requests. */
export function runWithRouteParams<T>(params: Record<string, unknown> | undefined, fn: () => Promise<T>): Promise<T> {
  return params && Object.keys(params).length > 0 ? active.run(params, fn) : fn()
}

/**
 * Run `fn` with an OpenRouter data policy active for its requests (an app's
 * own OpenRouter key, under its project's setting). 'off' adds nothing.
 */
export function runWithOpenRouterPrivacy<T>(level: OpenRouterPrivacy | undefined, fn: () => Promise<T>): Promise<T> {
  return level && level !== 'off' ? active.run({ openrouter_privacy: level }, fn) : fn()
}

/** Run `fn` under the data policy a resolved key carries (`ResolvedKey.openRouterPrivacy`). */
export function runWithKeyPrivacy<T>(key: { openRouterPrivacy?: OpenRouterPrivacy } | null | undefined, fn: () => Promise<T>): Promise<T> {
  return runWithOpenRouterPrivacy(key?.openRouterPrivacy, fn)
}

/** The active route candidate's params, or undefined outside a route call. */
export function activeRouteParams(): Record<string, unknown> | undefined {
  return active.getStore()
}

/**
 * The chat-completions body with the active route params added. Unchanged
 * outside a route call, and for fields the caller set.
 *
 * @internal Exported for tests only.
 */
export function applyRouteParams(body: Record<string, unknown>, url: string): Record<string, unknown> {
  const params = active.getStore()
  if (!params) return body
  const host = hostOf(url)
  const onOpenRouter = host === 'openrouter.ai' || host.endsWith('.openrouter.ai')
  const out: Record<string, unknown> = { ...body }
  const extra = params.body
  if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
    for (const [k, v] of Object.entries(extra as Record<string, unknown>)) if (!(k in out)) out[k] = v
  }
  if (typeof params.temperature === 'number' && !('temperature' in out)) out.temperature = params.temperature
  const maxOut = params.max_output_tokens
  if (typeof maxOut === 'number' && maxOut > 0 && !('max_tokens' in out) && !('max_completion_tokens' in out)) {
    // OpenAI's own host takes the new name; other OpenAI-compatible hosts the old one.
    if (host === 'api.openai.com') out.max_completion_tokens = maxOut
    else out.max_tokens = maxOut
  }
  const effort = params.reasoning_effort
  if (typeof effort === 'string' && effort) {
    if (onOpenRouter) {
      if (!('reasoning' in out)) out.reasoning = { effort }
    } else if (!('reasoning_effort' in out)) {
      out.reasoning_effort = effort
    }
  }
  const privacy = onOpenRouter ? openRouterPrivacyFields(parseOpenRouterPrivacy(params.openrouter_privacy)) : null
  if (privacy) {
    const own = out.provider && typeof out.provider === 'object' && !Array.isArray(out.provider) ? out.provider as Record<string, unknown> : {}
    out.provider = { ...privacy, ...own }
  }
  return out
}

/** The active OpenRouter data policy for a request to `url`, or 'off'. */
function activePrivacy(url: string): OpenRouterPrivacy {
  const host = hostOf(url)
  if (host !== 'openrouter.ai' && !host.endsWith('.openrouter.ai')) return 'off'
  return parseOpenRouterPrivacy(active.getStore()?.openrouter_privacy)
}

/** The request's hostname, lower-cased ('' when the URL does not parse). */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/** Wrap a fetch so chat-completions requests carry the active route params. */
export function withRouteParamsFetch(inner: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!active.getStore() || !init?.body || typeof init.body !== 'string' || !url.endsWith('/chat/completions')) {
      return inner(input, init)
    }
    let body: Record<string, unknown>
    try {
      body = applyRouteParams(JSON.parse(init.body) as Record<string, unknown>, url)
    } catch {
      return inner(input, init)
    }
    // No provider met the data policy: say so plainly (openrouter-privacy.ts).
    return rewritePrivacy404(await inner(input, { ...init, body: JSON.stringify(body) }), activePrivacy(url))
  }) as typeof fetch
}
