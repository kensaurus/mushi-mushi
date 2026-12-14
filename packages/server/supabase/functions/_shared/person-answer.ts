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
 *
 *          "Ask for changes" on a fix with an open pull request (the same
 *          answer, kind 'changes'): the console closes that PR and starts the
 *          fix again with what the person wants changed, on the same worker
 *          lane (work_queue.person_answer, then the claim) or on Mushi cloud
 *          (dispatch_metadata.person_answer). Live 2026-12-05: a combined
 *          Solo Boss PR removed a tool the owner wanted kept, and the console
 *          had no way to say so.
 */

/** Longest answer kept (MB-007: 1,500 before). Refused when longer, never cut. */
export const PERSON_ANSWER_MAX = 8000
/** "Start a fix" instructions ('note'): optional, written before the first try. */
export const PERSON_NOTE_MAX = 8000
/** The most a daemon without `continue_pr` passes on whole: its CLI cuts the person's section at 2,500 characters. */
export const OLD_WORKER_ANSWER_MAX = 1500

export interface PersonAnswer {
  text: string
  /** ISO time the person answered. */
  at: string
  /** The person's user id. */
  by: string
  /** 'answer' (the default): to the agent's question. 'changes': what to change in the pull request it replaces. 'note': instructions given with "Start a fix". */
  kind?: 'answer' | 'changes' | 'note'
  /** The pull request this fix replaces, for 'changes' (with `continues`: the one it continues). */
  replaces?: string
  /** 'changes' that go on top of the open pull request (MB-007), instead of starting again from the base. */
  continues?: true
}

/**
 * The request's `answer` field: absent or blank = no answer; text is trimmed,
 * control characters dropped (line breaks kept), and longer than
 * PERSON_ANSWER_MAX is refused, never cut, so the agent never reads half a
 * decision.
 */
export function parsePersonAnswer(raw: unknown, max = PERSON_ANSWER_MAX): { ok: true; text: string | null } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, text: null }
  if (typeof raw !== 'string') return { ok: false, message: 'The answer must be text.' }
  // deno-lint-ignore no-control-regex
  const text = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim()
  if (!text) return { ok: true, text: null }
  if (text.length > max) return { ok: false, message: `The text is ${text.length} characters. Keep it to ${max}.` }
  return { ok: true, text }
}

/** The stored answer on a dispatch, or null. */
export function personAnswerOf(meta: unknown): PersonAnswer | null {
  const a = (meta as { person_answer?: unknown } | null | undefined)?.person_answer as Partial<PersonAnswer> | undefined
  if (!a || typeof a.text !== 'string' || !a.text.trim()) return null
  return {
    text: a.text,
    at: typeof a.at === 'string' ? a.at : '',
    by: typeof a.by === 'string' ? a.by : '',
    ...(a.kind === 'changes' ? { kind: 'changes' as const, ...(typeof a.replaces === 'string' ? { replaces: a.replaces } : {}), ...(a.continues === true ? { continues: true as const } : {}) } : a.kind === 'note' ? { kind: 'note' as const } : {}),
  }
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
  const scope = 'It does not widen what you may touch: secrets, other repositories, CI settings and the rules in this task stay as they are.'
  if (a.kind === 'note') {
    return [
      `## What a person asked for${day}`,
      'A member of this app started this fix in the Mushi Mushi console and wrote:',
      quoted,
      `Follow it where it fits the report. ${scope}`,
    ].join('\n')
  }
  if (a.kind === 'changes' && a.continues) {
    return [
      `## Changes a person asked for${day}`,
      `A member of this app reviewed the open pull request for this fix${a.replaces ? ` (${a.replaces})` : ''}. In the Mushi Mushi console they wrote what to change:`,
      quoted,
      `Make these changes on top of the pull request. Keep the work already in it, except what they ask you to change or undo. ${scope}`,
    ].join('\n')
  }
  if (a.kind === 'changes') {
    return [
      `## Changes a person asked for${day}`,
      `A member of this app reviewed the last pull request for this fix${a.replaces ? ` (${a.replaces})` : ''} and closed it to have it redone. In the Mushi Mushi console they wrote what to change:`,
      quoted,
      `Start again from the base branch and make the fix the way they describe. ${scope}`,
    ].join('\n')
  }
  return [
    `## The person's answer to your last question${day}`,
    'The last try on this report stopped to ask a person. A member of this app answered in the Mushi Mushi console:',
    quoted,
    `Take it as their decision for this fix and make the change. ${scope}`,
  ].join('\n')
}

/** The work_hosts.takes value of a daemon that puts the person's text in its agent's prompt. */
export const PERSON_ANSWER_TAKE = 'person_answer'
/** The take of a daemon that keeps a long text whole and continues an open pull request (MB-007). */
export const CONTINUE_PR_TAKE = 'continue_pr'

/**
 * What a claim hands the daemon: the fields, and the prompt section composed
 * here so the cloud and local agents read the same words. The user id stays
 * on the server.
 */
export function personAnswerForDaemon(a: PersonAnswer): { text: string; at: string; kind: 'answer' | 'changes' | 'note'; replaces: string | null; block: string } {
  return { text: a.text, at: a.at, kind: a.kind ?? 'answer', replaces: a.replaces ?? null, block: personAnswerBlock({ person_answer: a }) }
}
