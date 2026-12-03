/**
 * Plan Q7 (2026-12-02): a `mushi work` PR and commit say what broke, what
 * changed and how it was checked, from the agent's evidence footer. Before,
 * the PR body was the last six lines of the agent's chat.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkedLine } from './work.js'
import { parseEvidence } from './fix-agent-contract.js'

describe('checkedLine', () => {
  it('lists the failing test and each command from the footer', () => {
    const ev = parseEvidence('Fixed.\n\nEvidence:\n- Test: src/a.test.ts › sums\n- `npx vitest run src/a.test.ts`: passed')
    expect(checkedLine(ev)).toBe('Checked: test src/a.test.ts › sums fails without the fix and passes with it; npx vitest run src/a.test.ts: passed.')
  })

  it('says so when the agent listed nothing, or no test was possible', () => {
    expect(checkedLine(null)).toBe('Checked: the agent listed no checks.')
    expect(checkedLine(parseEvidence('Evidence:\n- Test: none: device only'))).toBe('Checked: no test (device only).')
  })
})

describe('the PR mushi work opens', () => {
  const src = readFileSync(join(__dirname, 'work.ts'), 'utf8')
  it('builds its body with the shared template, never from the last lines of the chat', () => {
    // The template body gets the AI-generated line (ai-disclosure.ts) on top.
    expect(src).toMatch(/const body = withAiGeneratedLine\(\s*fixPrBody\(\{/)
    expect(src).not.toMatch(/const last = run\.stdout\.trim\(\)\.split\('\\n'\)[^\n]*\n\s*await commitWithHooks\(wt, \['--quiet', '-m', prTitle/)
    expect(src).not.toContain("Mushi's AI review decides whether it merges.`")
  })

  // ADR 0083: the red-green check runs before the commit and is said in the commit and the PR.
  it('runs the red-green check before the commit and says it in both', () => {
    const body = src.slice(src.indexOf('export async function workOne('), src.indexOf('export interface LocalFollowupCandidate'))
    expect(body.indexOf('await localRedGreen(wt')).toBeGreaterThan(0)
    expect(body.indexOf('await localRedGreen(wt')).toBeLessThan(body.indexOf('await commitWithHooks('))
    expect(body).toMatch(/commitBody\([^\n]*redGreenSaid/)
    expect(body).toContain('checkedBy: [redGreenSaid,')
    expect(body).toContain('needsReview: redGreenConcern(redGreen)')
    // The agent's tests never see the worker's keys.
    // ADR 0087: the tests are the agent's code, so they run in the sandbox (box), never with the host's environment.
    expect(body).toMatch(/run: \(cmd, args, cwd\) => box\(cmd, args, \{ cwd,/)
  })
})
