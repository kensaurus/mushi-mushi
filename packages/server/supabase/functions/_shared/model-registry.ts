/**
 * FILE: packages/server/supabase/functions/_shared/model-registry.ts
 * PURPOSE: Turn LiteLLM's model map into model_registry rows (local models P0,
 *          ADR draft decision 11). Capabilities only: context, output cap,
 *          JSON-schema output, tools, vision, and whether the provider runs on
 *          the caller's own hardware. Hosted prices stay in the KENSAURUS
 *          catalogue; nothing here is a price.
 *
 *          Source: https://github.com/BerriAI/litellm, file
 *          model_prices_and_context_window.json. Its LICENSE is MIT for
 *          everything outside litellm/enterprise/ (checked 2026-12-06), and
 *          each row stores that attribution. OpenRouter's catalogue is never
 *          stored here (its terms grant no data licence); a user's own
 *          OpenRouter key may read it at runtime for their own picker.
 *
 *          Pure; the cron function model-registry-sync fetches and writes.
 */

export const LITELLM_MODEL_MAP_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json'
/** @internal Exported for tests. */
export const LITELLM_LICENCE = 'MIT (BerriAI/litellm, outside litellm/enterprise/)'

/** Providers whose rows Mushi keeps: what BYOK and self-host can call, plus local servers. */
const KEPT_PROVIDERS: ReadonlySet<string> = new Set([
  'openai', 'anthropic', 'openrouter', 'together_ai', 'fireworks_ai', 'groq', 'deepseek',
  'ollama', 'ollama_chat', 'lm_studio', 'vllm', 'hosted_vllm', 'llamafile',
])
/** Providers that serve a model on the caller's own hardware. */
const LOCAL_PROVIDERS: ReadonlySet<string> = new Set(['ollama', 'ollama_chat', 'lm_studio', 'vllm', 'hosted_vllm', 'llamafile'])
const KEPT_MODES: ReadonlySet<string> = new Set(['chat', 'completion', 'embedding', 'responses'])
/**
 * At most this many rows a day, whatever the file holds.
 * @internal Exported for tests.
 */
export const MAX_REGISTRY_ROWS = 4000

interface RegistryRow {
  key: string
  provider: string
  model_id: string
  mode: string | null
  context_tokens: number | null
  max_output_tokens: number | null
  supports_json_schema: boolean | null
  supports_tools: boolean | null
  supports_vision: boolean | null
  local: boolean
  source: 'litellm'
  source_url: string
  licence: string
  last_seen: string
}

const posInt = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 1e9 ? Math.round(v) : null)
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null)

/**
 * The rows to upsert from LiteLLM's map, one per key, sorted by key. Unknown shapes are skipped, never
 * guessed. A model listed twice, bare ("deepseek-chat") and prefixed ("deepseek/deepseek-chat"), is one
 * key: the prefixed spelling wins, whatever the file order, since it names the provider exactly as the
 * key does and a bare name is a shorthand LiteLLM may route elsewhere. One upsert must never carry a key
 * twice (2026-12-07: six DeepSeek duplicates failed the whole daily sync).
 */
export function registryRowsFromLiteLlm(map: unknown, now: Date): RegistryRow[] {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return []
  const byKey = new Map<string, { row: RegistryRow; prefixed: boolean }>()
  for (const [name, raw] of Object.entries(map as Record<string, unknown>)) {
    if (name === 'sample_spec' || !raw || typeof raw !== 'object') continue
    const e = raw as Record<string, unknown>
    const provider = typeof e.litellm_provider === 'string' ? e.litellm_provider : ''
    if (!KEPT_PROVIDERS.has(provider)) continue
    const mode = typeof e.mode === 'string' ? e.mode : null
    if (mode && !KEPT_MODES.has(mode)) continue
    // LiteLLM keys are `provider/model` for most providers and bare for OpenAI and Anthropic.
    const prefixed = name.startsWith(`${provider}/`)
    const modelId = prefixed ? name.slice(provider.length + 1) : name
    if (!modelId || modelId.length > 160 || /\s/.test(modelId)) continue
    const key = `${provider}/${modelId}`
    if (key.length > 200) continue
    const held = byKey.get(key)
    if (held && (held.prefixed || !prefixed)) continue
    byKey.set(key, { prefixed, row: {
      key,
      provider,
      model_id: modelId,
      mode,
      context_tokens: posInt(e.max_input_tokens) ?? posInt(e.max_tokens),
      max_output_tokens: posInt(e.max_output_tokens),
      supports_json_schema: bool(e.supports_response_schema),
      supports_tools: bool(e.supports_function_calling),
      supports_vision: bool(e.supports_vision),
      local: LOCAL_PROVIDERS.has(provider),
      source: 'litellm',
      source_url: LITELLM_MODEL_MAP_URL,
      licence: LITELLM_LICENCE,
      last_seen: now.toISOString(),
    } })
  }
  const rows = [...byKey.values()].map((h) => h.row)
  rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  return rows.slice(0, MAX_REGISTRY_ROWS)
}

/** One operator rename: the id Mushi asked for, the id their server serves, and whether it runs on their own hardware. */
interface AliasRow {
  from_model: string
  to_model: string
  local: boolean
}

/** OpenAI's own chat and embedding ids: the ones the OpenAI pool renames (openai-model-id.ts). */
const POOL_ID = /^(gpt-|o\d|text-embedding-)/i

/**
 * The rows local_model_aliases should hold for this server's environment,
 * mirroring openAiCompatibleModelId: a MUSHI_OPENAI_MODEL_MAP entry wins, else
 * MUSHI_OPENAI_EMBEDDING_MODEL for an embedding id, else MUSHI_OPENAI_MODEL.
 * `local` when MUSHI_ALLOW_PRIVATE_LLM_BASE_URL is true. No settings, no rows
 * (the hosted platform). The llm_invocations_local_alias trigger reads them.
 */
export function operatorAliases(env: (name: string) => string | undefined, knownIds: Iterable<string>): AliasRow[] {
  const get = (k: string) => env(k)?.trim() || undefined
  const map = new Map<string, string>()
  for (const pair of (get('MUSHI_OPENAI_MODEL_MAP') ?? '').split(',')) {
    const eq = pair.indexOf('=')
    if (eq <= 0) continue
    const from = pair.slice(0, eq).trim()
    const to = pair.slice(eq + 1).trim()
    if (from && to) map.set(from, to)
  }
  const chat = get('MUSHI_OPENAI_MODEL')
  const embedding = get('MUSHI_OPENAI_EMBEDDING_MODEL')
  const local = get('MUSHI_ALLOW_PRIVATE_LLM_BASE_URL') === 'true'
  const out = new Map<string, AliasRow>()
  for (const id of new Set([...knownIds, ...map.keys()])) {
    if (!POOL_ID.test(id) && !map.has(id)) continue
    const to = map.get(id) ?? (/^text-embedding-/.test(id) ? embedding : chat)
    if (to && to !== id && to.length <= 160 && id.length <= 160) out.set(id, { from_model: id, to_model: to, local })
  }
  return [...out.values()].sort((a, b) => (a.from_model < b.from_model ? -1 : 1))
}
