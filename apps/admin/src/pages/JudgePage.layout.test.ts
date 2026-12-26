/**
 * Triage grading layout rules from the round-2 review (2026-11-18). The page needs five data
 * hooks and the setup status to render, so these are pinned in source; the logic behind them
 * is tested in components/judge/judgePrompts.test.ts.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = readFileSync(join(__dirname, 'JudgePage.tsx'), 'utf8')

describe('Triage grading layout', () => {
  it('draws the weekly chart and history only from two weeks of grades', () => {
    expect(src).toContain('const drawTrend = canDrawTrend(weeks.length)')
    expect(src).toMatch(/\{drawTrend \? \(\s*<div className="relative">\s*<LineSparkline/)
    expect(src).toMatch(/\{drawTrend && \(\s*<Section title="Weekly history">/)
    expect(src).toContain('data-testid="judge-trend-single"')
  })

  it('says the Lessons sentence on Overview only, not under every tab', () => {
    // Since 2026-12-24 one line at the end of Overview, no longer behind an (i).
    const said = 'A bug pattern that keeps coming back across reports becomes a rule under'
    expect(src.split(said)).toHaveLength(2)
    const overview = src.lastIndexOf("{activeTab === 'overview' && !emptyHere && (", src.indexOf(said))
    expect(src.slice(overview, src.indexOf(said))).not.toMatch(/^ {6}\)\}/m)
  })

  it('writes the grade dimensions out and puts Score before the report metadata', () => {
    const head = src.slice(src.indexOf('<th>Report</th>'))
    expect(head.indexOf('short="Score"')).toBeLessThan(head.indexOf('>When</th>'))
    expect(src).not.toContain('<HeaderTip short="Acc" />')
    expect(src).toContain('<HeaderTip short="Repro steps"')
  })

  it('keeps a report severity out of the warning colour unless it is high or critical', () => {
    expect(src).toContain('tone={severityChipTone(e.report_severity)}')
    expect(src).not.toMatch(/<SignalChip tone="warn" className="ml-1 normal-case font-sans">\s*\{e\.report_severity\}/)
  })

  it('keeps the dimension rows as grid rows: the tooltip wraps the name, not the row (2026-11-19)', () => {
    // Tooltip renders an inline-flex span; around the row it set "Overall 67%Accuracy 95%…" side by side.
    expect(src).toContain('{description ? <Tooltip content={description}>{name}</Tooltip> : name}')
    expect(src).not.toContain('return <Tooltip content={description}>{row}</Tooltip>')
    // 67% was said three times on Trend: the Overall row is gone.
    expect(src).not.toContain('<ScoreBar label="Overall"')
  })

  it('uses one grade scale on the distribution and a neutral grader note', () => {
    expect(src).toContain('xAxisCaption="Grade (%)"')
    expect(src).not.toContain('Score (0–10)')
    expect(src).not.toContain('0–100 scale, deciles')
    expect(src).not.toContain('⚠ {disagreementReason}')
  })

  it('shows the verdict sentence on Overview only and stacks grades on a phone', () => {
    // The other tabs open with their own list or chart (2026-12-25), so the line is drawn on Overview alone.
    expect(src).toMatch(/activeTab === 'overview' \? \(\s*<JudgeSnapshotStrip/)
    expect(src).toContain('<JudgeGradeRows evals={evals} />')
  })

  it('prints grades in the sans font', () => {
    expect(src).not.toContain('`font-mono tabular-nums ${tone}`')
  })
})
