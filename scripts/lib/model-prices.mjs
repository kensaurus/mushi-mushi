/**
 * scripts/lib/model-prices.mjs — list prices per 1M tokens for the cost importer
 * (ADR 0098), read from each provider's official pricing page on the date shown.
 * Standard tier, short context. Public list prices only.
 *
 * Model ids are normalised: lower case, dots as dashes, no provider prefix and
 * no date suffix (claude-haiku-4-5-20251001 → claude-haiku-4-5).
 */

/** @type {Record<string, { provider: string; input: number; output: number; url: string; readDate: string }>} */
export const MODEL_PRICES = {
  "claude-fable-5": { provider: "anthropic", input: 10, output: 50, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-fable-5-1": { provider: "anthropic", input: 10, output: 50, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-fable-5-2": { provider: "anthropic", input: 8, output: 40, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-haiku-4-5": { provider: "anthropic", input: 1, output: 5, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-haiku-5-5": { provider: "anthropic", input: 0.1, output: 0.5, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-mythos-5": { provider: "anthropic", input: 10, output: 50, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-mythos-5-1": { provider: "anthropic", input: 10, output: 50, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-mythos-5-2": { provider: "anthropic", input: 8, output: 40, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-opus-4": { provider: "anthropic", input: 15, output: 75, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-opus-4-1": { provider: "anthropic", input: 15, output: 75, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-opus-4-5": { provider: "anthropic", input: 5, output: 25, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-opus-4-6": { provider: "anthropic", input: 5, output: 25, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-opus-4-7": { provider: "anthropic", input: 5, output: 25, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-opus-4-8": { provider: "anthropic", input: 5, output: 25, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-opus-5": { provider: "anthropic", input: 5, output: 25, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-opus-5-5": { provider: "anthropic", input: 4, output: 20, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-sonnet-4": { provider: "anthropic", input: 3, output: 15, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-sonnet-4-5": { provider: "anthropic", input: 3, output: 15, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-sonnet-4-6": { provider: "anthropic", input: 3, output: 15, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-sonnet-5": { provider: "anthropic", input: 2, output: 10, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "claude-sonnet-5-5": { provider: "anthropic", input: 2, output: 10, url: "https://platform.claude.com/docs/en/about-claude/pricing", readDate: "2026-12-02" },
  "gemini-2-5-flash-lite": { provider: "gemini", input: 0.1, output: 0.4, url: "https://aistudio.google.com/docs/pricing", readDate: "2026-12-02" },
  "gemini-3-1-flash-lite": { provider: "gemini", input: 0.25, output: 1.5, url: "https://aistudio.google.com/docs/pricing", readDate: "2026-12-02" },
  "gemini-3-1-pro-preview": { provider: "gemini", input: 2, output: 12, url: "https://aistudio.google.com/docs/pricing", readDate: "2026-12-02" },
  "gemini-3-5-flash-lite": { provider: "gemini", input: 0.3, output: 2.5, url: "https://aistudio.google.com/docs/pricing", readDate: "2026-12-02" },
  "gemini-3-6-flash": { provider: "gemini", input: 0.75, output: 3.75, url: "https://aistudio.google.com/docs/pricing", readDate: "2026-12-02" },
  "gemini-3-8-flash": { provider: "gemini", input: 0.75, output: 3.75, url: "https://aistudio.google.com/docs/pricing", readDate: "2026-12-02" },
  "gemini-3-flash-preview": { provider: "gemini", input: 0.5, output: 3, url: "https://aistudio.google.com/docs/pricing", readDate: "2026-12-02" },
  "gemini-4-argon": { provider: "gemini", input: 4, output: 20, url: "https://aistudio.google.com/docs/pricing", readDate: "2026-12-02" },
  "gemini-4-carbon": { provider: "gemini", input: 4, output: 20, url: "https://aistudio.google.com/docs/pricing", readDate: "2026-12-02" },
  "gemini-4-hydrogen": { provider: "gemini", input: 1.5, output: 7.5, url: "https://aistudio.google.com/docs/pricing", readDate: "2026-12-02" },
  "gemini-4-neon": { provider: "gemini", input: 3, output: 15, url: "https://aistudio.google.com/docs/pricing", readDate: "2026-12-02" },
  "gpt-4-1": { provider: "openai", input: 2, output: 8, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-4-1-mini": { provider: "openai", input: 0.4, output: 1.6, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-4o": { provider: "openai", input: 2.5, output: 10, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-4o-mini": { provider: "openai", input: 0.15, output: 0.6, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-5": { provider: "openai", input: 1.25, output: 10, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-5-1": { provider: "openai", input: 1.25, output: 10, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-5-2": { provider: "openai", input: 1.75, output: 14, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-5-2-pro": { provider: "openai", input: 21, output: 168, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-5-4": { provider: "openai", input: 2.5, output: 15, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-5-4-mini": { provider: "openai", input: 0.75, output: 4.5, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-5-4-nano": { provider: "openai", input: 0.2, output: 1.25, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-5-4-pro": { provider: "openai", input: 30, output: 180, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-5-5": { provider: "openai", input: 5, output: 30, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-5-5-pro": { provider: "openai", input: 30, output: 180, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-5-6-luna": { provider: "openai", input: 0.2, output: 1.2, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-5-6-sol": { provider: "openai", input: 5, output: 30, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-5-6-terra": { provider: "openai", input: 2, output: 12, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-5-mini": { provider: "openai", input: 0.25, output: 2, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-5-nano": { provider: "openai", input: 0.05, output: 0.4, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-5-pro": { provider: "openai", input: 15, output: 120, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-6-1-sol": { provider: "openai", input: 2, output: 10, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-6-1-terra": { provider: "openai", input: 1, output: 5, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-6-2-astra": { provider: "openai", input: 8, output: 40, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-6-2-sol": { provider: "openai", input: 2, output: 10, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-6-astra": { provider: "openai", input: 10, output: 50, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-6-luna": { provider: "openai", input: 0.1, output: 0.5, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-6-sol": { provider: "openai", input: 2, output: 10, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-realtime-2-1-audio": { provider: "openai", input: 32, output: 64, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-realtime-2-1-mini-audio": { provider: "openai", input: 10, output: 20, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-realtime-2-1-mini-text": { provider: "openai", input: 0.6, output: 2.4, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-realtime-2-1-text": { provider: "openai", input: 4, output: 24, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-realtime-audio": { provider: "openai", input: 32, output: 64, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-realtime-mini-audio": { provider: "openai", input: 10, output: 20, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-realtime-mini-text": { provider: "openai", input: 0.6, output: 2.4, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "gpt-realtime-text": { provider: "openai", input: 4, output: 16, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "o3": { provider: "openai", input: 2, output: 8, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
  "o3-pro": { provider: "openai", input: 20, output: 80, url: "https://developers.openai.com/api/docs/pricing.md", readDate: "2026-12-02" },
}

/** The id as MODEL_PRICES keys it. @internal Exported for the tests. */
export function normaliseModel(raw) {
  if (typeof raw !== 'string' || !raw) return null
  let id = raw.trim().toLowerCase()
  id = id.replace(/^(openai|anthropic|google|gemini|models)\//, '')
  id = id.replace(/-\d{8}$/, '')
  id = id.replace(/\./g, '-')
  return id
}

/** USD for one call, or null when the model has no list price here. */
export function priceTokens(model, inputTokens, outputTokens) {
  const p = MODEL_PRICES[normaliseModel(model) ?? '']
  if (!p) return null
  return ((Number(inputTokens) || 0) * p.input + (Number(outputTokens) || 0) * p.output) / 1_000_000
}
