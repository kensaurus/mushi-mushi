/**
 * FILE: packages/server/src/__tests__/experience-border-rules.test.ts
 * PURPOSE: Review r4 R4-1 (2026-12-10, lead, on the owner's delegation). The border rules R1 to R5
 *          of docs/experience/breakdowns.md live in one constant (experience-breakdown.ts
 *          EB_BORDER_RULES), and Stage 1, Stage 2 and the grader carry it word for word. The grader
 *          used to get only R1 and R5.
 *
 *          The doc is the source. Its R1 to R5 bullets are pinned by sha256
 *          (EB_BORDER_RULES_DOC_SHA256), so an edit to the doc fails here until the constant is
 *          checked against the new wording and the hash is updated. Next to the hash, each rule
 *          must name the same codes in the doc and in the constant, which catches the constant
 *          drifting on its own.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  EB_BORDER_PLAIN,
  EB_BORDER_RULES,
  EB_BORDER_RULES_DOC_SHA256,
  EB_CODES,
} from '../../supabase/functions/_shared/experience-breakdown.ts'
import { STAGE1_EXPERIENCE_BLOCK } from '../../supabase/functions/_shared/stage1-prompt.ts'
import { STAGE2_EXPERIENCE_BLOCK } from '../../supabase/functions/_shared/stage2-prompt.ts'
import { buildJudgeUserPrompt, type JudgeReportInput } from '../../supabase/functions/_shared/judge-prompt.ts'

const DOC = resolve(__dirname, '../../../../docs/experience/breakdowns.md')

/** The "## Border rules" bullets, each on one line (wrapped lines joined), LF, trailing spaces trimmed. */
function borderBullets(): string[] {
  const doc = readFileSync(DOC, 'utf8').replace(/\r\n/g, '\n')
  const start = doc.indexOf('\n## Border rules\n')
  expect(start, 'breakdowns.md has no "## Border rules" section').toBeGreaterThan(-1)
  const section = doc.slice(start).split('\n## ')[1] ?? ''
  const bullets: string[] = []
  for (const line of section.split('\n')) {
    if (line.startsWith('- ')) bullets.push(line.trimEnd())
    else if (/^\s+\S/.test(line) && bullets.length) bullets[bullets.length - 1] += ` ${line.trim()}`
  }
  return bullets
}

const ruleBullets = () => borderBullets().filter((b) => /^- \*\*R[1-5]\.\*\*/.test(b))

/** Codes named in backticks in a doc bullet, in order, once each. */
const docCodes = (bullet: string) =>
  [...new Set([...bullet.matchAll(/`([a-z]+)`/g)].map((m) => m[1]!))].filter((c) => (EB_CODES as readonly string[]).includes(c))

/** Codes named in a stretch of prompt words, in order, once each. */
const promptCodes = (text: string) =>
  [...new Set(text.split(/[^a-z]+/).filter((w) => (EB_CODES as readonly string[]).includes(w)))]

const REPORT: JudgeReportInput = {
  description: 'The banner says All OK while the sync has failed.',
  user_category: '',
  category: 'bug',
  severity: 'high',
  summary: 'A false All OK banner',
  component: 'SyncBanner',
  confidence: 0.9,
  stage2_analysis: {},
  reproduction_steps: [],
  console_logs: [],
  eb_primary: 'mis',
}

describe('one set of border rules in every prompt', () => {
  it('Stage 1, Stage 2 and the grader carry EB_BORDER_RULES word for word', () => {
    expect(STAGE1_EXPERIENCE_BLOCK).toContain(`\n${EB_BORDER_RULES}\n`)
    expect(STAGE2_EXPERIENCE_BLOCK).toContain(`\n${EB_BORDER_RULES}\n`)
    const judge = buildJudgeUserPrompt(REPORT)
    expect(judge).toContain(`Border rules: ${EB_BORDER_RULES} ${EB_BORDER_PLAIN}`)
  })

  it('the grader gets the rules only when it grades a breakdown code', () => {
    expect(buildJudgeUserPrompt({ ...REPORT, eb_primary: null })).not.toContain(EB_BORDER_RULES)
  })

  it('names R1 to R5 once each, in order', () => {
    expect([...EB_BORDER_RULES.matchAll(/\bR(\d) /g)].map((m) => m[1])).toEqual(['1', '2', '3', '4', '5'])
  })
})

describe('the constant still says what breakdowns.md says', () => {
  it("the doc's R1 to R5 are the ones EB_BORDER_RULES was checked against (sha256)", () => {
    const bullets = ruleBullets()
    expect(bullets).toHaveLength(5)
    const now = createHash('sha256').update(bullets.join('\n')).digest('hex')
    expect(
      now,
      'docs/experience/breakdowns.md "Border rules" R1 to R5 changed. Make EB_BORDER_RULES (and EB_BORDER_PLAIN) in ' +
        '_shared/experience-breakdown.ts say the same, then set EB_BORDER_RULES_DOC_SHA256 to the hash this test prints. ' +
        'The prompt eval record then needs a new run (pnpm prompts:eval).',
    ).toBe(EB_BORDER_RULES_DOC_SHA256)
  })

  it('each rule names the same codes in the doc and in the constant', () => {
    const constant = Object.fromEntries(
      EB_BORDER_RULES.split(/(?=\bR[1-5] )/).map((part) => [part.slice(0, 2), promptCodes(part.slice(3))]),
    )
    for (const bullet of ruleBullets()) {
      const rule = /^- \*\*(R[1-5])\./.exec(bullet)![1]!
      expect(constant[rule], rule).toEqual(docCodes(bullet))
    }
  })

  it("the grader's plain lines name the doc's codes for saved-but-not-saved, translation and clipped text", () => {
    const plain = borderBullets().filter((b) => !/^- \*\*R/.test(b) && docCodes(b).length > 0)
    expect(plain).toHaveLength(2)
    expect(promptCodes(EB_BORDER_PLAIN)).toEqual(plain.flatMap(docCodes))
  })
})
