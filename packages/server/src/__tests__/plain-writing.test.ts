/**
 * `_shared/plain-writing.ts`: the one "write plainly" block, appended in code
 * to every prompt whose output people read (Q6, 2026-12-02).
 *
 * The source scan below is the guard that matters: a managed or auto-tuned
 * prompt row replaces the code's constant, so the block must be composed onto
 * whatever prompt is actually sent, at each call site.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PLAIN_WRITING_RULES, withPlainWriting } from '../../supabase/functions/_shared/plain-writing.ts'
import { buildCodebaseChatSystemPrompt, buildSummaryPrompt } from '../../supabase/functions/_shared/codebase-understand.ts'
import { buildCiRepairPrompt, buildFollowupPrompt, FOLLOWUP_PROMPT_MAX_CHARS } from '../../supabase/functions/_shared/review-followup.ts'

const FN = resolve(__dirname, '../../supabase/functions')
const src = (rel: string) => readFileSync(resolve(FN, rel), 'utf8')

describe('PLAIN_WRITING_RULES', () => {
  it('the server and CLI copies are byte-identical', () => {
    const server = src('_shared/plain-writing.ts')
    const cli = readFileSync(resolve(__dirname, '../../../cli/src/lib/plain-writing.ts'), 'utf8')
    expect(cli).toBe(server)
  })

  it('is short, scoped to prose, and credits humanizer', () => {
    expect(PLAIN_WRITING_RULES.split('\n').length).toBeLessThanOrEqual(14)
    expect(PLAIN_WRITING_RULES).toMatch(/never change code, identifiers, file paths, quoted evidence, JSON keys/)
    expect(PLAIN_WRITING_RULES).toMatch(/any format, length or structure this prompt asks for/)
    expect(src('_shared/plain-writing.ts')).toMatch(/blader\/humanizer\s+\*?\s*\(MIT, SKILL\.md at a32f244/)
    // It must not itself carry the tells it bans: no dash between clauses, no curly quotes.
    expect(PLAIN_WRITING_RULES).not.toMatch(/[\u2013\u2014\u201c\u201d]/)
  })

  it('withPlainWriting appends once, after the prompt it is given', () => {
    const managed = 'A project-managed prompt row.'
    const once = withPlainWriting(managed)
    expect(once.startsWith(managed)).toBe(true)
    expect(once.endsWith(PLAIN_WRITING_RULES)).toBe(true)
    expect(withPlainWriting(once)).toBe(once)
    expect(once.split(PLAIN_WRITING_RULES).length - 1).toBe(1)
  })
})

/**
 * Every prose-writing call site, and the shape that proves the block is
 * composed onto the prompt actually sent (managed row included). The fix
 * prompts (fix-worker, agent-adapters, fix-packet, the CLI's work.ts) are
 * composed by their own owner and are not listed here.
 */
const SITES: Array<[file: string, composed: RegExp]> = [
  ['classify-report/index.ts', /withPlainWriting\(promptSelection\.promptTemplate \?\? SYSTEM_PROMPT\)/],
  // ADR 0089: the judge prompt is composed in _shared/judge-prompt.ts (with
  // the untrusted-data rule); judge-batch passes the managed row into it.
  ['_shared/judge-prompt.ts', /withPlainWriting\(template \?\? JUDGE_DEFAULT_PROMPT\)/],
  ['intelligence-report/index.ts', /withPlainWriting\(\s*intelSelection\.promptTemplate \?\?/],
  ['sentinel-audit/index.ts', /withPlainWriting\(managedSystemPrompt \?\? SENTINEL_SYSTEM_PROMPT\)/],
  ['_shared/nl-query.ts', /withPlainWriting\(nlSummarySelection\.promptTemplate\s*\?\?/],
  ['agent-pr-review/index.ts', /system: withPlainWriting\(files \? `\$\{AGENT_PR_REVIEW_SYSTEM_PROMPT\}\\n\\n\$\{REVIEW_FILES_RULES\}` : AGENT_PR_REVIEW_SYSTEM_PROMPT\)/],
  ['fix-verifier/index.ts', /system: withPlainWriting\(AGENT_PR_REVIEW_SYSTEM_PROMPT\)/],
  ['api/routes/ci-job-debug.ts', /system: withPlainWriting\(CI_EXPLAIN_SYSTEM\)/],
  ['api/routes/ask-mushi.ts', /withPlainWriting\(navigateMode[\s\S]*withPlainWriting\(buildAskMushiSystemPrompt\(/],
  ['api/routes/sdk-assistant.ts', /withPlainWriting\(buildSystemPrompt\(/],
  ['library-modernizer/index.ts', /const auditSystem = withPlainWriting\(/],
  ['mistake-summarizer/index.ts', /const prompt = withPlainWriting\(task\)/],
]

describe('every prose-writing prompt carries the block, composed in code', () => {
  for (const [file, composed] of SITES) {
    it(file, () => {
      const s = src(file)
      expect(s).toMatch(/import \{ withPlainWriting \} from '(\.\.\/)+_shared\/plain-writing\.ts'|import \{ withPlainWriting \} from '\.\/plain-writing\.ts'/)
      expect(s).toMatch(composed)
    })
  }

  it('judge-batch sends the managed judge row through judgeSystemPrompt', () => {
    expect(src('judge-batch/index.ts')).toMatch(/judgeSystemPrompt\(judgePromptSelection\.promptTemplate\s*\?\?/)
  })

  it('the codebase chat and explain prompts end with it, after the retrieved code', () => {
    const chat = buildCodebaseChatSystemPrompt({ projectName: 'demo', codeContext: 'export const x = 1', citations: [] })
    expect(chat.endsWith(PLAIN_WRITING_RULES)).toBe(true)
    expect(chat.indexOf('export const x = 1')).toBeLessThan(chat.indexOf(PLAIN_WRITING_RULES))
    const explain = buildSummaryPrompt({ file_path: 'src/a.ts', symbol_name: null, signature: null, layer: 'ui', content: 'code' })
    expect(explain.endsWith(PLAIN_WRITING_RULES)).toBe(true)
  })

  it('the follow-up and CI-repair prompts carry it inside their size cap, before the safety rules', () => {
    const report = { id: 'r1', summary: 'Lesson crashes', component: 'Lesson', rootCause: null, suggestedFix: null }
    const common = { report, prUrl: 'https://github.com/o/r/pull/1', branch: 'b', headSha: 'a'.repeat(40), scrub: (t: string) => t }
    const big = Array.from({ length: 30 }, (_, i) => ({ severity: 'minor', file: `f${i}.ts`, line: i, issue: 'x'.repeat(1400), suggested_fix: 'y'.repeat(1400) }))
    const follow = buildFollowupPrompt({ ...common, findings: big }).text
    expect(follow).toContain(PLAIN_WRITING_RULES)
    expect(follow.length).toBeLessThanOrEqual(FOLLOWUP_PROMPT_MAX_CHARS)
    expect(follow.indexOf(PLAIN_WRITING_RULES)).toBeLessThan(follow.indexOf('Safety rules'))
    const repair = buildCiRepairPrompt({ ...common, checks: [{ name: 'CI', workflow: 'CI', failedSteps: [], excerpt: null }] }).text
    expect(repair).toContain(PLAIN_WRITING_RULES)
    expect(repair.indexOf(PLAIN_WRITING_RULES)).toBeLessThan(repair.indexOf('Safety rules'))
  })
})
