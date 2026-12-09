/**
 * FILE: fix-agent-contract.test.ts
 * PURPOSE: One fix-agent contract for the local worker, cloud agents and the
 *          fix packet (plan Q4, 2026-12-02). Before, the packet said "run the
 *          project test suite before committing" and "open a PR" while the
 *          local prompt said the opposite, and a cloud agent also got the LLM
 *          path's "output a structured fix plan" task (pinned in
 *          agent-adapters.test.ts, which mocks that module's Deno deps).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FIX_AGENT_CONTRACT, changeSummary, fixPrBody, parseEvidence, stripTaskSection } from '../../supabase/functions/_shared/fix-agent-contract.ts'
import { composeFixPacket, fixPacketContextFromReport } from '../../supabase/functions/_shared/fix-packet.ts'
import { PLAIN_WRITING_RULES } from '../../supabase/functions/_shared/plain-writing.ts'
import { readFileSync as readSrc } from 'node:fs'
import { resolve as resolvePath } from 'node:path'

const R = '11111111-1111-4111-8111-111111111111'

describe('the contract', () => {
  it('asks for a failing test first, focused checks and an evidence footer; no test is a valid answer', () => {
    expect(FIX_AGENT_CONTRACT).toMatch(/Find or write a test that fails because of this bug/)
    expect(FIX_AGENT_CONTRACT).toMatch(/that is a valid answer, not a failure/)
    expect(FIX_AGENT_CONTRACT).toMatch(/Evidence:\n- Test: /)
    expect(FIX_AGENT_CONTRACT).toContain('`Mushi verdict: <verdict>`')
  })

  it('the CLI copy (packages/cli, MIT) is byte-identical from the first export down', () => {
    const tail = (p: string) => {
      const s = readFileSync(resolve(__dirname, p), 'utf8')
      return s.slice(s.indexOf('\nexport const FIX_AGENT_CONTRACT'))
    }
    expect(tail('../../../cli/src/commands/fix-agent-contract.ts')).toBe(tail('../../supabase/functions/_shared/fix-agent-contract.ts'))
  })
})

describe('every fix agent gets the same task, once', () => {
  const ctx = { id: R, summary: 'Cart total is NaN', rootCause: 'price parsed as string', confidence: 0.9 }

  it('the packet an MCP agent gets carries the contract instead of "run the whole suite before committing"', () => {
    const packet = composeFixPacket(ctx as never)
    expect(packet).toContain(FIX_AGENT_CONTRACT)
    expect(packet).not.toMatch(/Run the project test suite before committing/)
    expect(packet).toContain(`Mushi report: ${R}`)
    expect(packet.match(/## Your task/g)).toHaveLength(1)
  })

  // ADR 0084: the fix prompts this file's owner composes carry the shared
  // writing rules once, at the very end, after any cut.
  // The output format stays the last instruction: the rules go right before
  // the task (the contract and the PR format), and a cut never reaches it.
  it('a handed-off packet ends with its task, the writing rules right before it, even when cut', () => {
    const lastLine = 'then say what broke, what you changed, and the evidence footer.'
    for (const packet of [composeFixPacket(ctx as never), composeFixPacket(ctx as never, { maxTotalChars: 200 })]) {
      expect(packet.endsWith(lastLine)).toBe(true)
      expect(packet.split(PLAIN_WRITING_RULES)).toHaveLength(2)
      expect(packet.indexOf(PLAIN_WRITING_RULES)).toBeLessThan(packet.indexOf('## Your task'))
      expect(packet).toContain(FIX_AGENT_CONTRACT)
    }
    expect(composeFixPacket(ctx as never, { maxTotalChars: 200 })).toContain('_[fix packet truncated at budget limit]_')
  })

  // The summary is a ~200-character clip; agents answered "the report is cut
  // off mid-sentence" while the stored description was complete.
  it("carries the reporter's full text inside the report fence, capped", () => {
    const description = `${'The chart labels overlap on a narrow screen. '.repeat(12)}Done when: every label is readable at 320 px.`
    const packet = composeFixPacket(fixPacketContextFromReport({ id: R, summary: 'The chart labels overlap on a narrow…', description }), { task: 'none' })
    expect(packet).toContain('Done when: every label is readable at 320 px.')
    expect(packet.indexOf('What the reporter wrote:')).toBeLessThan(packet.indexOf('</mushi_report>'))
    const long = composeFixPacket({ ...ctx, description: 'x'.repeat(9_000) } as never, { task: 'none' })
    // The fence's sanitizer writes the cut mark as three dots.
    expect(long).toMatch(/x{4000}(…|\.\.\.)/)
    expect(long).not.toContain('x'.repeat(4_001))
  })

  it('a local claim gets the packet with no task: its own prompt has one', () => {
    const packet = composeFixPacket(ctx as never, { task: 'none' })
    expect(packet).not.toContain(PLAIN_WRITING_RULES)
    expect(packet).not.toMatch(/## Your task/i)
    expect(packet).not.toContain(FIX_AGENT_CONTRACT)
    expect(packet).toContain('price parsed as string')
  })
})

describe('stripTaskSection', () => {
  it('drops only the task section, wherever it sits', () => {
    expect(stripTaskSection('# A\n\n## Your task\n1. x\n2. y\n\n## Next\nz')).toBe('# A\n\n## Next\nz')
    expect(stripTaskSection('# A\nbody')).toBe('# A\nbody')
    // The packet's task holds the contract's own headings: cut to the end.
    const packet = composeFixPacket({ id: R, summary: 'Cart total is NaN', rootCause: 'x', confidence: 0.9 } as never)
    const cut = stripTaskSection(packet, { toEnd: true })
    expect(cut).toContain('Cart total is NaN')
    expect(cut).not.toMatch(/## Your task|## How to fix it|## The pull request/)
  })
})

describe('parseEvidence', () => {
  it('reads the last footer: the test, and each command with its result', () => {
    const text = [
      'I fixed the parse.',
      'Evidence:',
      '- Test: src/cart/total.test.ts › sums prices as numbers',
      '- `npx vitest run src/cart/total.test.ts`: passed (4 tests)',
      '- `npx tsc --noEmit -p apps/web`: passed',
      '',
      'Thanks.',
    ].join('\n')
    expect(parseEvidence(`Evidence:\n- Test: old one\n\n${text}`)).toEqual({
      test: 'src/cart/total.test.ts › sums prices as numbers',
      noTest: null,
      checks: [
        { command: 'npx vitest run src/cart/total.test.ts', result: 'passed (4 tests)' },
        { command: 'npx tsc --noEmit -p apps/web', result: 'passed' },
      ],
    })
  })

  it('keeps "no test possible" as a visible answer, and returns null without a footer', () => {
    expect(parseEvidence('**Evidence:**\n- Test: none: the crash only shows on an iPhone\n- `npm run typecheck`: passed')).toMatchObject({
      test: null,
      noTest: 'the crash only shows on an iPhone',
    })
    expect(parseEvidence('I changed the button.')).toBeNull()
  })
})

describe('the fix PR body (plan Q7): what broke, what changed, how it was checked', () => {
  const agentSaid = [
    'The cart summed prices as strings. I parse them as numbers before the sum.',
    '',
    'Evidence:',
    '- Test: src/cart/total.test.ts › sums prices as numbers',
    '- `npx vitest run src/cart/total.test.ts`: passed',
  ].join('\n')

  it("reads the agent's own paragraph, not the last lines of its chat", () => {
    expect(changeSummary(`Looking at the code...\n\n${agentSaid}`)).toBe('The cart summed prices as strings. I parse them as numbers before the sum.')
    expect(changeSummary('Mushi verdict: needs_human. x')).toBeNull()
  })

  it('has the report line first, three sections, no banner or footer, and masks personal data', () => {
    const body = fixPrBody({
      reportId: R,
      whatBroke: 'Cart total shows NaN for jane@example.com',
      whatChanged: changeSummary(agentSaid),
      files: [{ path: 'src/cart/total.ts' }, { path: 'src/cart/total.test.ts', reason: 'the failing test' }],
      evidence: parseEvidence(agentSaid),
      checkedBy: ["Mushi's AI review reads it before it can merge."],
    })
    expect(body.startsWith(`Mushi report: ${R}\n\n## What broke`)).toBe(true)
    expect(body).toContain('## What changed\nThe cart summed prices as strings.')
    expect(body).toContain('- `src/cart/total.test.ts`: the failing test')
    expect(body).toContain('## How it was checked\n- Test that fails without the fix: `src/cart/total.test.ts › sums prices as numbers`\n- `npx vitest run src/cart/total.test.ts`: passed')
    expect(body).not.toContain('jane@example.com')
    expect(body).not.toMatch(/⚠️|generated by Mushi Mushi|\n---\n/)
  })

  it('says plainly when nothing was checked, and when no test was possible', () => {
    expect(fixPrBody({ reportId: R, whatBroke: 'x', whatChanged: 'y', files: [], evidence: null })).toContain('- Nothing was run before this pull request opened. CI checks it.')
    const noTest = fixPrBody({ reportId: R, whatBroke: 'x', whatChanged: 'y', files: [], evidence: parseEvidence('Evidence:\n- Test: none: only on a device') })
    expect(noTest).toContain('- No test: only on a device')
  })
})

describe('the LLM fix path composes the writing rules after the output contract (ADR 0084)', () => {
  it('wraps the system prompt it sends, managed prompt rows included', () => {
    const fw = readSrc(resolvePath(__dirname, '../../supabase/functions/fix-worker/index.ts'), 'utf8')
    expect(fw).toContain("import { withPlainWriting } from '../_shared/plain-writing.ts'")
    // The strict output format stays last: the rules wrap the prompt, then the contract follows.
    // The rationale is measured (never rewritten) before it reaches the PR, the commit and the fix row.
    const guard = fw.indexOf("guardProse(fix.rationale, { surface: 'fix_rationale', model: usedModel, promptVersion: fixPromptVersion, trace })")
    expect(guard).toBeGreaterThan(0)
    // The PR body gets the AI-generated line (ai-disclosure.ts) around the same builder.
    expect(guard).toBeLessThan(fw.indexOf('const prBody = withAiGeneratedLine(buildPrBody('))
    expect(fw).not.toMatch(/guardProse\([^)]*rewrite/)
    expect(fw).toMatch(/const activeFixSystemPrompt = `\$\{withPlainWriting\(fixPromptSelection\.promptTemplate \?\? SYSTEM_PROMPT\)\}\\n\\n\$\{FIX_OUTPUT_CONTRACT\}`;/)
  })
})

// Owner walk 2026-12-09 (F10/F17): agents re-fixed bugs already fixed on master (SERVER-4E, fa5706718).
describe('the agent checks the default branch first', () => {
  it('step 0 asks it to search for the report id, the Sentry short id and the code path, and answer already_fixed with where', () => {
    const step0 = FIX_AGENT_CONTRACT.split('\n').find((l) => l.startsWith('0. '))!
    expect(step0).toMatch(/default branch already handles this/)
    expect(step0).toMatch(/report id, the Sentry short id/)
    expect(step0).toMatch(/answer `already_fixed`/)
    expect(step0).toMatch(/commit and the file and line/)
    // It comes before reproducing: a fixed bug needs no failing test.
    expect(FIX_AGENT_CONTRACT.indexOf('0. First check')).toBeLessThan(FIX_AGENT_CONTRACT.indexOf('1. Reproduce it first'))
  })

  it('the report text names the Sentry issue, so the agent can search for it', async () => {
    const { buildUserPrompt } = await import('../../supabase/functions/_shared/fix-worker-prompt.ts')
    const repo = { owner: 'acme', repo: 'app', defaultBranch: 'main' }
    const withId = buildUserPrompt({ id: R, summary: 'Crash on save', custom_metadata: { sentryShortId: 'MUSHI-MUSHI-SERVER-4E' } }, null, '', repo)
    expect(withId).toContain('Sentry issue: MUSHI-MUSHI-SERVER-4E')
    expect(buildUserPrompt({ id: R, summary: 'Crash on save' }, null, '', repo)).not.toContain('Sentry issue:')
  })
})
