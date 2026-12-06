/**
 * FILE: apps/admin/src/lib/aiTextMark.tsx
 * PURPOSE: The console's copy of the AI-text marks (EU AI Act Art. 50): the
 *          "you're talking to an AI" line (50(1)) and the visible
 *          "AI-generated:" line plus `data-ai-generated` on model-written
 *          answers (50(2)). The strings match
 *          packages/server/supabase/functions/_shared/ai-text-mark.ts
 *          byte for byte; aiTextMark.test.ts reads that file to keep them so.
 *
 * Every console panel that shows answers from an AI endpoint (Ask Mushi,
 * the Cmd+K answer, NL query, Explore chat) renders <AiPanelNotice /> once,
 * where it is always visible, and sets AI_ATTR on each model-written answer.
 * aiTextMark.test.ts fails when a file that calls an AI endpoint does neither.
 */

/** Every visible line starts with this, so a person and a parser both find it. @internal Exported for the parity test. */
export const AI_MARK_PREFIX = 'AI-generated:'

/** Art. 50(1): said before or with the first answer. @internal Exported for the parity test. */
export const AI_INTERACTION_LINE = "You're talking to Mushi Mushi's AI, not a person."

/** Art. 50(2): the visible line for a panel of model-written answers. @internal Exported for the parity test. */
export const AI_ANSWER_NOTICE = `${AI_MARK_PREFIX} Mushi Mushi's AI wrote these answers.`

/** The machine-readable mark on each model-written answer element. */
export const AI_ATTR = { 'data-ai-generated': 'true' } as const

/**
 * Both marks in one short line, for a panel with little room under its composer (Ask Mushi,
 * lead 2026-12-06: the two sentences said the same thing). It keeps the "AI-generated:" prefix
 * a parser looks for, says the answers are the AI's (50(2)) and that it is not a person (50(1)).
 */
export const AI_COMPACT_NOTICE = `${AI_MARK_PREFIX} answers from Mushi Mushi's AI, not a person.`

/** The interaction line and the visible answer line, once per panel. */
export function AiPanelNotice({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <p
      role="note"
      data-ai-interaction-notice="true"
      className={className ?? 'text-2xs text-fg-muted leading-snug'}
    >
      {compact ? AI_COMPACT_NOTICE : `${AI_INTERACTION_LINE} ${AI_ANSWER_NOTICE}`}
    </p>
  )
}
