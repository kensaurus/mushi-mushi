/**
 * Fix selected together (ADR 0111): a claim that carries other reports asks
 * the local agent for every one of them, and the PR body lists each report.
 */
import { describe, expect, it } from 'vitest'
import { buildLocalPrompt } from './work.js'
import { fixPrBody } from './fix-agent-contract.js'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'

describe('a combined claim', () => {
  it('asks the agent to fix every report, not the first of several', () => {
    const prompt = buildLocalPrompt({ reportId: A, summary: 's', fixPacket: '# Fix these 2 Mushi reports in one pull request', earlier: '', baseRef: 'origin/main', combined: [{ id: B }] })
    expect(prompt).toContain(`# Fix Mushi reports ${A}, ${B}`)
    expect(prompt).toContain('The report block holds 2 reports, numbered. Fix every one of them')
    expect(prompt).not.toContain('fix the first one completely')
  })

  it('keeps the one-report prompt as it was', () => {
    const prompt = buildLocalPrompt({ reportId: A, summary: 's', fixPacket: 'Fix the cart.', earlier: '', baseRef: 'origin/main' })
    expect(prompt).toContain(`# Fix Mushi report ${A}`)
    expect(prompt).toContain('fix the first one completely')
  })

  it('puts one Mushi report line per report at the top of the PR body', () => {
    const body = fixPrBody({ reportId: A, whatBroke: 'Pay dead', whatChanged: 'bound it', files: [], evidence: null, alsoReports: [{ id: B, summary: 'Total wrong' }] })
    expect(body.split('\n').slice(0, 2)).toEqual([`Mushi report: ${A}`, `Mushi report: ${B}`])
  })
})
