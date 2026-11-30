/**
 * FILE: tool-search.ts
 * PURPOSE: find_tools' ranking, shared by both MCP transports (ADR 0075 §8).
 *          The default surface is the core preset; find_tools searches every
 *          tool the key may call, including the ones not turned on, and
 *          returns one line per tool so an agent can pick a toolset to enable.
 *
 *          The stdio server (packages/mcp/src/server.ts) and the hosted server
 *          (functions/mcp/index.ts) run this file byte-for-byte;
 *          check-catalog-sync.mjs fails if the two copies drift. No imports.
 */

interface SearchableTool {
  name: string
  title?: string
  description: string
}

interface ToolSearchHit {
  name: string
  /** The description's first sentence, at most 160 characters. */
  description: string
  score: number
}

export const FIND_TOOLS_DEFAULT_LIMIT = 10
export const FIND_TOOLS_MAX_LIMIT = 25

/**
 * First sentence of a tool description, trimmed to 160 characters.
 *
 * @internal exported for tests
 */
export function oneLineDescription(description: string): string {
  const flat = description.replace(/\s+/g, ' ').trim()
  const end = flat.search(/[.!?](\s|$)/)
  const sentence = end >= 0 ? flat.slice(0, end + 1) : flat
  return sentence.length <= 160 ? sentence : `${sentence.slice(0, 157).trimEnd()}...`
}

function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1)
}

/**
 * Rank tools for a keyword query. Each query word scores 3 in the tool name,
 * 2 in the title and 1 in the description; a tool with no matching word is
 * left out. Ties keep the input order. An empty query returns nothing.
 */
export function searchTools(
  tools: readonly SearchableTool[],
  query: string,
  limit: number = FIND_TOOLS_DEFAULT_LIMIT,
): ToolSearchHit[] {
  const words = [...new Set(wordsOf(query))]
  if (words.length === 0) return []
  const cap = Math.max(1, Math.min(FIND_TOOLS_MAX_LIMIT, Math.floor(limit) || FIND_TOOLS_DEFAULT_LIMIT))
  const hits: ToolSearchHit[] = []
  for (const tool of tools) {
    const name = wordsOf(tool.name.replace(/_/g, ' '))
    const title = wordsOf(tool.title ?? '')
    const description = wordsOf(tool.description)
    let score = 0
    for (const word of words) {
      // Prefix match, so "report" finds reports and "fix" finds fixes.
      const hit = (list: string[]) => list.some((w) => w === word || w.startsWith(word))
      if (hit(name)) score += 3
      if (hit(title)) score += 2
      if (hit(description)) score += 1
    }
    if (score > 0) hits.push({ name: tool.name, description: oneLineDescription(tool.description), score })
  }
  return hits
    .map((hit, index) => ({ hit, index }))
    .sort((a, b) => b.hit.score - a.hit.score || a.index - b.index)
    .slice(0, cap)
    .map(({ hit }) => hit)
}
