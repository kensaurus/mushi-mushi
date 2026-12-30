/**
 * FILE: fix-agent-contract.ts
 * PURPOSE: One fix-agent contract for every agent that edits a repo for Mushi
 *          (2026-12-02, plan Q4): the local worker (`mushi work`,
 *          packages/cli work.ts buildLocalPrompt), cloud agents
 *          (agent-adapters.ts buildCloudAgentPrompt) and the fix packet an
 *          MCP agent receives (fix-packet.ts).
 *
 * Before, the three said different things: the packet said "run the project
 * test suite before committing" and "open a PR", the local prompt said skip
 * full suites and never commit, and a cloud agent got the LLM path's "output
 * a structured fix plan" task above its own steps. None asked for a test
 * that fails first, and none said how to report what was checked.
 *
 * The contract: reproduce with a failing test, fix, run the focused tests and
 * typecheck, end with an evidence footer. "No test can show this" is a valid,
 * visible answer, never a failure.
 *
 * packages/cli/src/commands/fix-agent-contract.ts is a byte-identical copy
 * from `export const FIX_AGENT_CONTRACT` down (the CLI is MIT and never
 * imports server code); the server suite checks it.
 *
 * Pure: no Deno globals, no npm: specifiers.
 */

import { textOnly } from './outbound-text.ts'

export const FIX_AGENT_CONTRACT = `## How to fix it
0. First check whether the default branch already handles this: search it for the report id, the Sentry short id, the error text and the code path the report names. If it is already fixed, change nothing and answer \`already_fixed\` (below), naming the commit and the file and line that handle it.
1. Reproduce it first, before you change the code. Find or write a test that fails because of this bug, and run it to see it fail on an assertion about what the user should see or get, not only that the code runs. Name it for the behaviour it protects, and put the comment \`mushi-report: <report id>\` on the line above it: it becomes this bug's guard. A bug that only shows in a browser gets a Playwright spec with the tag \`@mushi-guard\` when the repository already runs Playwright tests. When no test can show it (no test setup for this code, or it only shows on a device), say so: that is a valid answer, not a failure.
2. Find the cause, then make the smallest change that removes it. Do not refactor unrelated code. Never add a guard, a try/catch or a log line only to hide the symptom.
3. Run that test again and see it pass. Then run the tests of the files you changed and a typecheck of their package. Skip full suites and end-to-end runs; CI runs them.
4. If you cannot find the cause, change nothing and give a verdict instead (below).
5. End your final message with this evidence footer, one line per check you ran:

Evidence:
- Test: <file and name of the test that fails without the fix and passes with it>, or none: <why no test can show this bug>
- \`<command you ran>\`: <passed, failed, or what it printed, in a few words>

## When you change nothing
Make the first line of your final message \`Mushi verdict: <verdict>\`, where <verdict> is one of:
- \`already_fixed\`: the bug no longer happens. Name the commit that fixed it and the file and line that handle it now; without a commit, Mushi leaves the report open for a person to confirm.
- \`wrong_repo\`: the code to change is in another repository.
- \`not_actionable\`: nothing in the evidence ties it to code.
- \`needs_human\`: it waits on a person (a decision, an account, a device, money).

With \`needs_human\` or \`not_actionable\`, make the second line \`Needs from you: <one sentence>\`: the one decision, fact, file or access you need, as a question or an instruction ("Send the server log for this request."). Never the symptom or what you found; that goes below it. When a person cannot help, write \`Needs from you: nothing\`.`

/**
 * The prompt without its "## Your task" section (any case), up to the next
 * "## " heading, or with `toEnd` to the end (the fix packet's task holds the
 * contract's own headings and is always last). The fix packet and the LLM fix
 * prompt each end with their own task; an agent that gets FIX_AGENT_CONTRACT
 * must not get a second, different one.
 */
export function stripTaskSection(prompt: string, opts: { toEnd?: boolean } = {}): string {
  if (opts.toEnd) return prompt.replace(/(?<!\n)\n*(?:^|(?<=\n))##[ \t]+Your task\b[\s\S]*$/i, '').trimEnd()
  return prompt.replace(/(?<!\n)\n*(?:^|(?<=\n))##[ \t]+Your task\b[\s\S]*?(?=\n##\s|$)/i, '\n').replace(/^\n+/, '').trimEnd()
}

export interface FixEvidence {
  /** The test that fails without the fix and passes with it, as the agent named it. */
  test: string | null
  /** Why no test can show the bug, when the agent said so. */
  noTest: string | null
  /** Each check the agent ran: the command and its result. */
  checks: Array<{ command: string; result: string }>
}

/**
 * The evidence footer from an agent's final message (the last "Evidence:"
 * block), or null when there is none. Lines are capped and at most 12 checks
 * are kept: the footer lands in a PR body.
 */
export function parseEvidence(text: string | null | undefined): FixEvidence | null {
  const src = String(text ?? '')
  const heads = [...src.matchAll(/(^|\n)[ \t>*_#]*Evidence[*_]*[ \t]*:[*_]*[ \t]*(?=\r?\n|$)/gi)]
  const last = heads[heads.length - 1]
  if (!last) return null
  const lines = src.slice((last.index ?? 0) + last[0].length).split(/\r?\n/).slice(1)
  const out: FixEvidence = { test: null, noTest: null, checks: [] }
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) {
      if (out.test || out.noTest || out.checks.length) break
      continue
    }
    const item = /^[-*•]\s+(.*)$/.exec(line)?.[1]
    if (!item) break
    const test = /^test\s*:\s*(.+)$/i.exec(item)?.[1]?.trim()
    if (test) {
      const none = /^none\b[\s:,.-]*(.*)$/i.exec(test)
      if (none) out.noTest = clip(none[1] || 'no reason given', 200)
      else out.test = clip(test.replace(/^`|`$/g, ''), 200)
      continue
    }
    const check = /^`([^`]+)`\s*[:\-–—]\s*(.+)$/.exec(item) ?? /^([^:]{2,160}):\s*(.+)$/.exec(item)
    if (check && out.checks.length < 12) out.checks.push({ command: clip(check[1]!.trim(), 160), result: clip(check[2]!.trim(), 160) })
  }
  return out.test || out.noTest || out.checks.length ? out : null
}

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s
}

/**
 * The agent's own one-paragraph account of the change: the last prose
 * paragraph before its evidence footer (the contract asks for it there), or
 * of the whole message when there is no footer. Verdict lines and lists are
 * skipped. Null when there is none.
 */
export function changeSummary(text: string | null | undefined): string | null {
  const src = String(text ?? '')
  const heads = [...src.matchAll(/(^|\n)[ \t>*_#]*Evidence[*_]*[ \t]*:[*_]*[ \t]*(?=\r?\n|$)/gi)]
  const last = heads[heads.length - 1]
  const before = last ? src.slice(0, last.index ?? 0) : src
  const paragraphs = before
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.trim())
    .filter((p) => p && !/^[-*•]\s|^\d+\.\s|^#|^```/.test(p) && !/^[\s>*_#-]*mushi verdict/i.test(p))
  const pick = paragraphs[paragraphs.length - 1]
  return pick ? clip(pick.replace(/\s+/g, ' '), 800) : null
}

export interface FixPrBodyInput {
  reportId: string
  /** What the report says broke (its summary). */
  whatBroke: string | null
  /** What the agent changed and why, in its own words. */
  whatChanged: string | null
  /** Changed files, each with the agent's reason when it gave one. */
  files: ReadonlyArray<{ path: string; reason?: string | null }>
  /** The agent's evidence footer (parseEvidence). */
  evidence: FixEvidence | null
  /** Checks Mushi itself ran or will run, one line each. */
  checkedBy?: readonly string[]
  /** Set when the change needs a careful read: why. */
  needsReview?: string | null
  /** The other reports one combined pull request fixes (ADR 0111), each with its summary. */
  alsoReports?: ReadonlyArray<{ id: string; summary?: string | null }>
  /** One agent run per report (ADR 0111 amendment 2026-12-30): what each run changed and checked, instead of whatChanged and evidence. */
  perReport?: ReadonlyArray<{ summary: string | null; whatChanged: string | null; evidence: FixEvidence | null }>
  /** Reports picked for this pull request whose own run did not fix them. Named without a `Mushi report:` line, so a merge never closes them. */
  leftOut?: ReadonlyArray<{ summary: string | null; reason: string }>
}

/**
 * The pull request body every fix agent's PR gets (plan Q7): what broke,
 * what changed, how it was checked. No banner, no footer, no pasted chat.
 * The `Mushi report: <id>` line stays first: the indexer and the console
 * read it. Personal data and token-shaped strings are masked and every part
 * is capped, so the body fits in a PR on a public repo.
 */
export function fixPrBody(input: FixPrBodyInput): string {
  const also = (input.alsoReports ?? []).slice(0, 20)
  // One line per report: the indexer and the release check read each of them.
  const out: string[] = [[`Mushi report: ${input.reportId}`, ...also.map((r) => `Mushi report: ${safe(r.id, 64)}`)].join('\n')]
  if (input.needsReview) out.push(`**Needs a careful review:** ${safe(input.needsReview, 300)}`)
  const broke = also.length
    ? [input.whatBroke, ...also.map((r) => r.summary)].map((t) => `- ${safe(t, 300) || 'The report gives no summary; see the report.'}`).join('\n')
    : safe(input.whatBroke, 600) || 'The report gives no summary; see the report.'
  out.push(`## What broke\n${broke}`)
  const files = input.files.slice(0, 20).map((f) => `- \`${safe(f.path, 200)}\`${f.reason ? `: ${safe(f.reason, 200)}` : ''}`)
  const more = input.files.length > 20 ? [`- and ${input.files.length - 20} more`] : []
  const each = (input.perReport ?? []).slice(0, 20)
  const said = each.map((r, i) => `${i + 1}. ${oneLine(r.summary, 160) || 'No summary'}: ${oneLine(r.whatChanged, 800) || 'see the diff'}`).join('\n')
  out.push(`## What changed\n${[said || safe(input.whatChanged, 1500), [...files, ...more].join('\n')].filter(Boolean).join('\n\n') || 'See the diff.'}`)
  const left = (input.leftOut ?? []).slice(0, 20)
  if (left.length) out.push(`## Not fixed here\n${left.map((r) => `- ${oneLine(r.summary, 160) || 'A report with no summary'}: ${oneLine(r.reason, 300)}`).join('\n')}`)
  const checks: string[] = []
  const evidence = each.length ? each.map((r, i) => ({ ev: r.evidence, of: `${i + 1}. ` })) : [{ ev: input.evidence, of: '' }]
  for (const { ev, of } of evidence) {
    if (ev?.test) checks.push(`- ${of}Test that fails without the fix: \`${safe(ev.test, 200)}\``)
    if (ev?.noTest) checks.push(`- ${of}No test: ${safe(ev.noTest, 200)}`)
    for (const c of ev?.checks ?? []) checks.push(`- ${of}\`${safe(c.command, 160)}\`: ${safe(c.result, 160)}`)
  }
  for (const line of input.checkedBy ?? []) checks.push(`- ${safe(line, 300)}`)
  out.push(`## How it was checked\n${checks.join('\n') || '- Nothing was run before this pull request opened. CI checks it.'}`)
  return out.join('\n\n')
}

/** A word an address can start with, then the address's domain when it is one: each word is read once. */
const EMAIL_RE = /[\w.+-]+(@[\w-]+(?:\.[\w-]+)+)?/g
const TOKEN_RE = /\b(?:sk|pk|rk|ghp|gho|ghs|github_pat|xox[abpr]|AKIA)[-_]?[A-Za-z0-9_-]{12,}\b/g
/** Read once per word: the part before the token is group 1. */
const JWT_RE = /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b)([A-Za-z0-9_-]*?)\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g

/** Keys and sign-in tokens masked, whichever starts first. */
function maskTokens(text: string): string {
  let out = ''
  let at = 0
  const next = (re: RegExp) => {
    re.lastIndex = at
    return re.exec(text)
  }
  let key = next(TOKEN_RE)
  let jwt = next(JWT_RE)
  while (key || jwt) {
    const keyAt = key ? key.index : Infinity
    const jwtAt = jwt ? jwt.index + jwt[1]!.length : Infinity
    out += `${text.slice(at, Math.min(keyAt, jwtAt))}[secret]`
    at = keyAt < jwtAt ? keyAt + key![0].length : jwt!.index + jwt![0].length
    if (keyAt < at) key = next(TOKEN_RE)
    if (jwtAt < at) jwt = next(JWT_RE)
  }
  return out + text.slice(at)
}

/** Agent or reporter text on one line, so it can never start a `Mushi report:` line of its own. */
function oneLine(text: string | null | undefined, n: number): string {
  return safe(String(text ?? '').replace(/\s+/g, ' '), n)
}

/** One line of PR text: control characters out, emails and token-shaped strings masked, pictures as words, capped. */
function safe(text: string | null | undefined, n: number): string {
  const flat = String(text ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(EMAIL_RE, (word, domain?: string) => (domain ? '[email]' : word))
    .trim()
  return clip(textOnly(maskTokens(flat)), n)
}
