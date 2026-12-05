/**
 * FILE: packages/server/supabase/functions/_shared/person-answer.ts
 * PURPOSE: "Answer and try again" on a "Your decision" row. When the coding
 *          agent stopped to ask a person (an approved version, a test path,
 *          whether a read-only scope is fine), the person types the answer in
 *          the console. The retry carries it in
 *          fix_dispatch_jobs.dispatch_metadata.person_answer, and fix-worker
 *          puts it in the prompt of every fix path.
 *
 *          Before this the row offered only "Not a code bug", "It is fixed:
 *          close" and "Send to my worker": the agent's question had nowhere
 *          to go, and a retry asked it again (live 2026-12-05, Solo Boss AI
 *          findings).
 */

/** Longest answer kept. The prompt budget is shared with the report and the code. */
export const PERSON_ANSWER_MAX = 1500

export interface PersonAnswer {
  text: string
  /** ISO time the person answered. */
  at: string
  /** The person's user id. */
  by: string
}

/**
 * The request's `answer` field: absent or blank = no answer; text is trimmed,
 * control characters dropped (line breaks kept), and longer than
 * PERSON_ANSWER_MAX is refused, never cut, so the agent never reads half a
 * decision.
 */
export function parsePersonAnswer(raw: unknown): { ok: true; text: string | null } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, text: null }
  if (typeof raw !== 'string') return { ok: false, message: 'The answer must be text.' }
  // deno-lint-ignore no-control-regex
  const text = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim()
  if (!text) return { ok: true, text: null }
  if (text.length > PERSON_ANSWER_MAX) return { ok: false, message: `The answer is ${text.length} characters. Keep it to ${PERSON_ANSWER_MAX}.` }
  return { ok: true, text }
}

/** The stored answer on a dispatch, or null. */
export function personAnswerOf(meta: unknown): PersonAnswer | null {
  const a = (meta as { person_answer?: unknown } | null | undefined)?.person_answer as Partial<PersonAnswer> | undefined
  if (!a || typeof a.text !== 'string' || !a.text.trim()) return null
  return { text: a.text, at: typeof a.at === 'string' ? a.at : '', by: typeof a.by === 'string' ? a.by : '' }
}

/**
 * The prompt section. The answer is the app owner's decision for this fix;
 * it does not widen what the agent may touch (secrets, other repos, CI and
 * the agent's own rules stay as the task says).
 */
export function personAnswerBlock(meta: unknown): string {
  const a = personAnswerOf(meta)
  if (!a) return ''
  const day = a.at ? ` (${a.at.slice(0, 10)})` : ''
  const quoted = a.text.split('\n').map((l) => `> ${l}`).join('\n')
  return [
    `## The person's answer to your last question${day}`,
    'The last try on this report stopped to ask a person. A member of this app answered in the Mushi console:',
    quoted,
    'Take it as their decision for this fix and make the change. It does not widen what you may touch: secrets, other repositories, CI settings and the rules in this task stay as they are.',
  ].join('\n')
}
