/**
 * The /skills help panel's "How" (lead 2026-12-06: the help said Catalog/Pipelines/Sources twice
 * and the modes block was wordy). At most five lines: three steps, the two modes on one line
 * each, and attaching a skill from a bug. The page's "What it is" is the help title's line.
 * cursor-skills owns this copy later: keep the shape (one list, one modes list) so it drops in.
 */

import { Link } from 'react-router-dom'
import { SKILL_MODE_DEFINITIONS } from '../../lib/skillsExplainer'

const LINK = 'text-accent-foreground hover:text-accent underline underline-offset-2'

export function SkillsPipelineGuide() {
  return (
    <section aria-labelledby="skills-guide-how" className="space-y-2 text-xs text-fg-secondary" data-testid="skills-guide">
      <h3 id="skills-guide-how" className="text-xs font-semibold text-fg">How to run a skill on a bug</h3>
      <ol className="list-decimal space-y-0.5 pl-4">
        <li>
          Press <strong>Run a skill on a bug</strong>, or pick one in{' '}
          <Link to="/skills?tab=catalog&skill=workflow-fix-and-ship" className={LINK}>Catalog</Link>.
        </li>
        <li>Find the bug by its title, choose a mode, and press <strong>Start pipeline</strong>.</li>
        <li>Follow each step in Pipeline Runs.</li>
      </ol>
      <ul className="space-y-0.5" aria-label="Modes">
        {SKILL_MODE_DEFINITIONS.map((mode) => (
          <li key={mode.id} title={`Best for: ${mode.bestFor} Needs: ${mode.requires}`}>
            <span className="font-medium text-fg">{mode.label}:</span> {mode.plain}
          </li>
        ))}
      </ul>
    </section>
  )
}
