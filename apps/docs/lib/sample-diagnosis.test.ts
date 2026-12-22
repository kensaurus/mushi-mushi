/**
 * The public sample diagnosis (/demo/diagnosis) must stay honest and match
 * what the console produces:
 *   - it says "Sample" wherever it renders, and never claims model output;
 *   - it shows the evidence step, never a confidence number (ADR 0133);
 *   - every copy of its fix prompt tells the editor to change nothing;
 *   - its fix prompts are the console builder's output for this sample
 *     (generated and drift-checked by apps/admin/.../fixPrompt.sample.test.ts);
 *   - its "Open in Cursor" link is the console's Cursor deeplink.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import report from '../data/sample-report.json'
import prompts from '../data/sample-fix-prompt.json'
import { lovableFixPrompt } from './sample-lovable-prompt'

const DOCS = join(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = join(DOCS, '..', '..')
const read = (...rel: string[]) => readFileSync(join(...rel), 'utf8')

describe('sample diagnosis page', () => {
  it('is labelled a sample and never presented as a real report or model output', () => {
    expect(report.id).toMatch(/^sample-/)
    const component = read(DOCS, 'components', 'demo', 'SampleDiagnosis.tsx')
    expect(component).toContain('<span>Sample</span>')
    expect(component).toMatch(/A report and diagnosis we wrote/)
    const page = read(DOCS, 'content', 'demo', 'diagnosis.mdx')
    expect(page).toContain('<SampleDiagnosis />')
    expect(page).toMatch(/We wrote the sample above/)
  })

  it('shows the fix prompt the console builds for this report', () => {
    expect(prompts.fixPrompt).toContain(`Mushi report ${report.id}`)
    expect(prompts.fixPrompt).toContain(report.stage2_analysis.title)
    expect(prompts.fixPrompt).toContain(report.affected.file)
    for (const line of report.affected.lines) expect(prompts.fixPrompt).toContain(line.code)
    // The link copy is shorter and carries no code, as in the console.
    expect(prompts.urlFixPrompt.length).toBeLessThan(prompts.fixPrompt.length)
    expect(prompts.urlFixPrompt).not.toContain('## Relevant code')
  })

  it('shows the evidence step the console works out, and no confidence number', () => {
    expect(prompts.fixPrompt).toContain(`Evidence: ${report.evidence.label}\n`)
    const component = read(DOCS, 'components', 'demo', 'SampleDiagnosis.tsx')
    expect(component).toContain('{evidence.label}')
    for (const file of [component, read(DOCS, 'components', 'landing', 'RealDiagnosisCard.tsx')]) {
      expect(file).not.toMatch(/confidence <strong>|\.confidence\b/)
    }
  })

  it('says what was observed, and how to confirm or disprove the cause', () => {
    const taps = report.breadcrumbs.filter((b) => b.message.includes('Pay now'))
    expect(taps).toHaveLength(3)
    expect(report.network_logs.some((n) => n.url.includes('/api/checkout'))).toBe(false)
    expect(report.console_logs).toEqual([])
    expect(report.evidence.observed).toEqual(['Three taps on Pay now', 'No request to /api/checkout after them', 'No error in the console'])
    expect(report.evidence.check.steps).toContain(`${report.environment.viewport.width}px`)
    const component = read(DOCS, 'components', 'demo', 'SampleDiagnosis.tsx')
    for (const part of ['evidence.observed.map', 'evidence.check.steps', 'evidence.check.confirms', 'evidence.check.disproves']) expect(component).toContain(part)
  })

  it('tells every editor the bug is not in its project and to change nothing', () => {
    for (const prompt of [prompts.fixPrompt, prompts.urlFixPrompt, lovableFixPrompt(prompts.fixPrompt)]) {
      const firstLines = prompt.split('\n').slice(0, 5).join('\n')
      expect(firstLines).toMatch(/^# SAMPLE, do not fix/)
      expect(firstLines).toContain('not a report from your app')
      expect(firstLines).toContain('Do not change any code, and do not open a pull request.')
      expect(prompt).not.toMatch(/You are fixing a bug|then open a pull request/)
      expect(prompt.slice(prompt.indexOf('## When you are done'))).toContain('Nothing to do: this is a sample.')
    }
  })

  it('offers Lovable and Bolt the same prompt, minus the test', () => {
    const lovable = lovableFixPrompt(prompts.fixPrompt)
    expect(prompts.fixPrompt).toContain('Add a test that')
    expect(lovable).not.toContain('Add a test')
    // The diagnosis itself is all there: every line of the variant but its closing comes from the pinned prompt.
    const pinned = new Set(prompts.fixPrompt.split('\n'))
    const added = lovable.split('\n').filter((line) => line && !pinned.has(line))
    expect(added).toEqual([
      'In src/components/CheckoutForm.tsx, remove "hidden" from the postcode input so it shows at every width, and replace the silent return in handlePay with a visible error next to the field.',
      'Nothing to do: this is a sample. Do not change anything in this project.',
      'A real prompt ends by asking for the smallest fix, then for plain words about what changed, so you can check the preview before you publish.',
    ])
    for (const kept of ['## What is wrong', '## Why it broke', '## Suggested fix', '## How to reproduce', '## Relevant code', report.stage2_analysis.title, report.affected.file]) {
      expect(lovable).toContain(kept)
    }
    const actions = read(DOCS, 'components', 'demo', 'SampleFixActions.tsx')
    expect(actions).toContain('lovableFixPrompt(fixPrompt)')
    // Lovable or Bolt is the first button; the full prompt stays one click away.
    expect(actions.indexOf('Paste into Lovable or Bolt')).toBeGreaterThan(-1)
    expect(actions.indexOf("'Paste into Lovable or Bolt'")).toBeLessThan(actions.indexOf("'Copy fix prompt'"))
    const page = read(DOCS, 'content', 'demo', 'diagnosis.mdx')
    expect(page).not.toMatch(/install in three steps/)
    expect(page.indexOf('**Lovable or Bolt:**')).toBeLessThan(page.indexOf('**Claude Code or Cursor:**'))
  })

  it('opens Cursor with the same deeplink the console report page uses', () => {
    const DEEPLINK = 'cursor://anysphere.cursor-deeplink/prompt?prompt=${encodeURIComponent(prompt)}'
    expect(read(REPO, 'apps', 'admin', 'src', 'components', 'report-detail', 'FixWithAgentPanel.tsx')).toContain(DEEPLINK)
    expect(read(DOCS, 'components', 'demo', 'SampleFixActions.tsx')).toContain(DEEPLINK)
  })
})
