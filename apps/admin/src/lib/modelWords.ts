/**
 * FILE: apps/admin/src/lib/modelWords.ts
 * PURPOSE: A model id in words for the bug page (owner's review r4, 2026-12-15, P2-10c): the page
 *          showed `grok-4.7?reasoning_effort=xhigh&context=500k`. It now reads "Grok 4.7, xhigh effort";
 *          the raw id stays in the element's title for whoever needs it.
 */

import { modelLabel } from './claudeModels'

const UPPER: ReadonlySet<string> = new Set(['gpt', 'ai', 'llm'])

/** "Grok 4.7, xhigh effort", "Claude Opus 5.5", "GPT 6.1 sol"; the id itself when it is not one. */
export function modelWords(id: string | null | undefined): string | null {
  if (!id) return null
  const [base, query = ''] = id.split('?')
  const known = modelLabel(base)
  const name = known !== base
    ? known
    : base
        .split(/[-_/]/)
        .filter(Boolean)
        .map((w) => (UPPER.has(w.toLowerCase()) ? w.toUpperCase() : /^\d/.test(w) ? w : w[0].toUpperCase() + w.slice(1)))
        .join(' ')
  const effort = new URLSearchParams(query).get('reasoning_effort') ?? new URLSearchParams(query).get('effort')
  return effort ? `${name}, ${effort} effort` : name
}
