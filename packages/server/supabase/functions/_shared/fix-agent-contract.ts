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

export const FIX_AGENT_CONTRACT = `## How to fix it
1. Reproduce it first. Find or write a test that fails because of this bug, and run it to see it fail. When no test can show it (no test setup for this code, or it only shows on a device or in a browser), say so: that is a valid answer, not a failure.
2. Find the cause, then make the smallest change that removes it. Do not refactor unrelated code. Never add a guard, a try/catch or a log line only to hide the symptom.
3. Run that test again and see it pass. Then run the tests of the files you changed and a typecheck of their package. Skip full suites and end-to-end runs; CI runs them.
4. If you cannot find the cause, change nothing and give a verdict instead (below).
5. End your final message with this evidence footer, one line per check you ran:

Evidence:
- Test: <file and name of the test that fails without the fix and passes with it>, or none: <why no test can show this bug>
- \`<command you ran>\`: <passed, failed, or what it printed, in a few words>

## When you change nothing
Make the first line of your final message \`Mushi verdict: <verdict>\`, where <verdict> is one of:
- \`already_fixed\`: the bug no longer happens. Name the commit that fixed it; without one, Mushi leaves the report open for a person to confirm.
- \`wrong_repo\`: the code to change is in another repository.
- \`not_actionable\`: nothing in the evidence ties it to code.
- \`needs_human\`: it waits on a person (a decision, an account, a device, money).`

/**
 * The prompt without its "## Your task" section (any case), up to the next
 * "## " heading, or with `toEnd` to the end (the fix packet's task holds the
 * contract's own headings and is always last). The fix packet and the LLM fix
 * prompt each end with their own task; an agent that gets FIX_AGENT_CONTRACT
 * must not get a second, different one.
 */
export function stripTaskSection(prompt: string, opts: { toEnd?: boolean } = {}): string {
  if (opts.toEnd) return prompt.replace(/\n*(?:^|(?<=\n))##[ \t]+Your task\b[\s\S]*$/i, '').trimEnd()
  return prompt.replace(/\n*(?:^|(?<=\n))##[ \t]+Your task\b[\s\S]*?(?=\n##\s|$)/i, '\n').replace(/^\n+/, '').trimEnd()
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
