/**
 * FILE: packages/server/supabase/functions/_shared/provider-name.ts
 * PURPOSE: The name a person knows an AI key's provider by, from its slug.
 */

const PROVIDER_NAME: Record<string, string> = {
  anthropic: 'Anthropic (Claude)',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  firecrawl: 'Firecrawl',
  browserbase: 'Browserbase',
  cursor: 'Cursor',
  supabase: 'Supabase',
}

export function providerName(slug: string): string {
  return PROVIDER_NAME[slug] ?? slug
}
