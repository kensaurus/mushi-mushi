/**
 * FILE: apps/admin/src/components/fixes/WordsCount.tsx
 * PURPOSE: The line under a box whose text goes to a coding agent: how long it
 *          may be, and by how much it is too long. The box has no maxLength,
 *          because the browser then cuts a long paste without a word (MB-007).
 */

import { AGENT_WORDS_MAX } from '../../lib/fixTogether'

export function WordsCount({ text, children }: { text: string; children?: string }) {
  const n = text.trim().length
  const over = n - AGENT_WORDS_MAX
  return (
    <p className={`text-xs ${over > 0 ? 'text-danger' : 'text-fg-muted'}`} role={over > 0 ? 'alert' : undefined} data-testid="words-count">
      {over > 0 ? `${n}/${AGENT_WORDS_MAX}. Too long by ${over}: shorten it to send it. Nothing is cut.` : `${n}/${AGENT_WORDS_MAX}. ${children ?? ''}`}
    </p>
  )
}
