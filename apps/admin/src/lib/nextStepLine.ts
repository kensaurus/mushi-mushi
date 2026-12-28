/**
 * FILE: apps/admin/src/lib/nextStepLine.ts
 * PURPOSE: The one sentence over a bug's next step: the server's line, less what the page already says, and with
 *          the reason when no agent could act on the bug. The panel beside the list and the bug's page share it.
 */

import type { BugState } from './bugState'

const NO_CODE_LINE = "Nothing here names a file to change, so a coding agent usually can't fix this one."
/** Only where "Dismiss" stands beside the line: "close it" sent newcomers to the panel's Close (2026-12-28). */
const DISMISS_LINE = 'If it is a setting or an outage, dismiss it.'

/** "PR #9 was closed without merging." from the server's line. */
function firstSentence(line: string): string {
  const m = /^.*?[.!?](?=\s|$)/.exec(line.trim())
  return m ? m[0] : line.trim()
}

/**
 * The server's line without its first sentence when that sentence names the PR the status sentence
 * already names ("PR #1442 was closed without merging." beside "Diagnosed · fix PR #1442 closed, not
 * merged"): the fact stays on the bar once. A line that is only that sentence is kept.
 */
function withoutPrSentence(line: string, sentence: string, clause: string | null): string {
  // Every PR the clause names counts: "fix PR #28 closed, folded into #30 (merged)" beside "The fix
  // shipped in PR #30 and is running in production." said #30 twice (text walls round 3).
  const prs = clause ? [...clause.matchAll(/#(\d+)/g)].map((m) => m[1]!) : []
  if (!prs.some((pr) => new RegExp(`#${pr}(?!\\d)`).test(sentence))) return line
  const rest = line.trim().slice(firstSentence(line).length).trim()
  return rest || line
}

const FOUND = 'Mushi Mushi found the likely cause.'
/** "Why it broke · low confidence" and a line that says how to start the fix contradict each other. */
function likelyCauseLine(line: string, unsure: boolean): string {
  if (!unsure || !line.startsWith(FOUND)) return line
  // What follows the two sentences (why no fix was drafted) stays.
  const rest = line.slice(FOUND.length).trim()
  return ['This is the likely cause. Check it before you start a fix.', rest.slice(firstSentence(rest).length).trim()].filter(Boolean).join(' ')
}

/**
 * The server's line always leads (2026-12-01): swapping the whole line for the no-code reason hid "PR #1613
 * was closed without merging". With nothing to change its first sentence stays, and the reason follows instead
 * of the server's "Copy the fix prompt" advice. "Mushi Mushi sorted this" is not said again: the picture shows it.
 */
export function nextStepLine(state: Pick<BugState, 'line'>, { unsure = false, noCode = false, mayDismiss = false, clause = null }: { unsure?: boolean; noCode?: boolean; /** The person has the Dismiss button here. */ mayDismiss?: boolean; /** What the page already says about its pull request. */ clause?: string | null } = {}): string {
  // The agent's button stands beside the sentence, not below it.
  const said = state.line.replace('to a coding agent below', 'to a coding agent')
  const line = likelyCauseLine(withoutPrSentence(said, firstSentence(said), clause), unsure)
  if (!noCode) return line
  return [line === said && !line.startsWith('Mushi Mushi ') ? firstSentence(line) : null, NO_CODE_LINE, mayDismiss ? DISMISS_LINE : null].filter(Boolean).join(' ')
}
