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
import { FIX_AGENT_CONTRACT, parseEvidence, stripTaskSection } from '../../supabase/functions/_shared/fix-agent-contract.ts'
import { composeFixPacket } from '../../supabase/functions/_shared/fix-packet.ts'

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

  it('a local claim gets the packet with no task: its own prompt has one', () => {
    const packet = composeFixPacket(ctx as never, { task: 'none' })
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
