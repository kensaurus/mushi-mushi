/**
 * FILE: packages/server/supabase/functions/_shared/openrouter-privacy.ts
 * PURPOSE: Which model providers OpenRouter may send a call to, by data policy
 *          (ADR 0096). OpenRouter picks the upstream provider per request, and
 *          by default it may pick one that keeps prompts and trains on them
 *          (`provider.data_collection` defaults to "allow"). The request's
 *          `provider` object narrows that:
 *            - `no_training`: `data_collection: "deny"`, only providers that
 *              don't train on the data. Retention is not covered: OpenRouter
 *              lists first-party OpenAI and Anthropic as retaining for a
 *              period, and they still pass.
 *            - `zero_retention`: also `zdr: true`, only endpoints that keep
 *              nothing (Claude then runs on Bedrock or Vertex, GPT on Azure;
 *              some models have no such endpoint). No request field excludes
 *              OpenRouter's "Safety Retention" endpoints; only the account
 *              setting "ZDR only" does.
 * Mushi's own (platform) OpenRouter calls always send `no_training`
 * (llm-failover.ts withPlatformRoute). A project's own OpenRouter key sends
 * the project's setting (`project_settings.openrouter_privacy`, off by default).
 *
 * When no provider meets the policy, OpenRouter answers 404. That answer is
 * rewritten into one clear error (AI_PRIVACY_NO_PROVIDER) so the person sees
 * why, and the call is never retried on a less private route.
 * Plain module (no npm), so the api function's graph stays small.
 */

export type OpenRouterPrivacy = 'off' | 'no_training' | 'zero_retention'

export const OPENROUTER_PRIVACY_LEVELS: readonly OpenRouterPrivacy[] = ['off', 'no_training', 'zero_retention']

/** The stored setting, or 'off' for anything else (an unknown value adds no filter it cannot name). */
export function parseOpenRouterPrivacy(value: unknown): OpenRouterPrivacy {
  return value === 'no_training' || value === 'zero_retention' ? value : 'off'
}

/** The project's setting could not be read, so the call was not made (byok.ts `projectOpenRouterPrivacy`). */
export class LlmPrivacyUnavailableError extends Error {
  readonly code = 'LLM_PRIVACY_UNAVAILABLE'
  constructor() {
    super(
      "llm_privacy_unavailable: Mushi Mushi could not read this app's AI privacy setting, so it did not call the model. " +
        'Try again in a minute; if it keeps happening, check Health.',
    )
    this.name = 'LlmPrivacyUnavailableError'
  }
}

/** OpenRouter `provider` fields for a level; null for 'off'. */
export function openRouterPrivacyFields(level: OpenRouterPrivacy): Record<string, unknown> | null {
  if (level === 'no_training') return { data_collection: 'deny' }
  if (level === 'zero_retention') return { data_collection: 'deny', zdr: true }
  return null
}

/** The code every "no provider meets the privacy setting" error carries. */
export const AI_PRIVACY_NO_PROVIDER = 'AI_PRIVACY_NO_PROVIDER'

const LEVEL_WORDS: Record<Exclude<OpenRouterPrivacy, 'off'>, string> = {
  no_training: 'only providers that do not train on data',
  zero_retention: 'zero data retention',
}

/** The message for a call OpenRouter could not place under the policy. */
export function privacyNoProviderMessage(level: OpenRouterPrivacy, upstream: string): string {
  const words = level === 'off' ? 'the privacy setting' : LEVEL_WORDS[level]
  const said = upstream.replace(/\s+/g, ' ').trim().slice(0, 160)
  return `${AI_PRIVACY_NO_PROVIDER}: OpenRouter has no provider for this model that meets the AI privacy setting (${words}). Pick another model, or change the setting in Settings > AI keys.${said ? ` OpenRouter said: ${said}` : ''}`
}

/** True for the error a privacy-filtered call raises when no provider qualifies. */
export function isPrivacyNoProviderError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return msg.includes(AI_PRIVACY_NO_PROVIDER)
}

/**
 * A 404 from OpenRouter under a policy, as an OpenAI-shaped error body whose
 * message says why. Any other answer comes back as it was.
 */
export async function rewritePrivacy404(res: Response, level: OpenRouterPrivacy): Promise<Response> {
  if (res.status !== 404 || level === 'off') return res
  const upstream = await res.clone().json()
    .then((b: { error?: { message?: unknown } }) => String(b?.error?.message ?? ''))
    .catch(() => '')
  const message = privacyNoProviderMessage(level, upstream)
  return new Response(JSON.stringify({ error: { message, type: 'invalid_request_error', code: AI_PRIVACY_NO_PROVIDER } }), {
    status: 404,
    headers: { 'content-type': 'application/json' },
  })
}
