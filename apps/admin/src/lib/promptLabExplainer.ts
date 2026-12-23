/**
 * Plain-language Prompt Lab workflow guide.
 */

export interface PromptLabWorkflowStep {
  id: string
  label: string
  plain: string
}

export const PROMPT_LAB_WORKFLOW: PromptLabWorkflowStep[] = [
  {
    id: 'judge',
    label: '1. Build eval dataset',
    plain: 'Run the Judge on classified reports — scored examples become your A/B benchmark.',
  },
  {
    id: 'clone',
    label: '2. Clone a baseline',
    plain: 'Copy the active global prompt into a project candidate — never edit production defaults in place.',
  },
  {
    id: 'ab',
    label: '3. Check, then test on a few reports',
    plain: 'Run the golden-set check. When it passes, an owner or admin approves 5–10% of reports for the copy.',
  },
  {
    id: 'promote',
    label: '4. Approve the switch',
    plain: 'When the copy grades better than the one in use, an owner or admin approves the switch. Nothing switches on its own.',
  },
]

export const PROMPT_LAB_EXPLAINER_SUMMARY =
  'Tune the AI instructions that sort bugs and write fixes. A version never changes: an edit saves a new one at 0%. Each new version passes a golden-set check and an owner or admin approves it before it gets reports.'

export const PROMPT_STAGE_PLAIN: Record<string, string> = {
  stage1: 'Fast filter — cheap first read; reports it is sure about stop here',
  stage2: 'Classifier — severity, category, and routing for each report',
  judge: 'Judge grading rubric — how triage quality is scored',
  fix: 'Fix-agent system prompt — how draft PRs are written',
  intelligence: 'Weekly intelligence digest narrative',
  synthetic: 'Synthetic report generation for prompt testing',
}
