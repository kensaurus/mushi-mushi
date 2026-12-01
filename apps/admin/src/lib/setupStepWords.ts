/**
 * FILE: apps/admin/src/lib/setupStepWords.ts
 * PURPOSE: The setup checklist in a builder's words (console audit
 *          2026-11-11, finding 9). The server's step list said "Install the
 *          SDK", "BYOK avoids platform quotas", "watch the LLM agent", "QA
 *          story" and "Seer root-cause", and one screen offered "Install SDK"
 *          three times and "Connect GitHub" three times.
 *
 *          The console rewords the steps it knows by id (an unknown step
 *          keeps the server's words), and a later step that leads to the same
 *          page as an earlier open one shows no second button.
 */

import type { SetupStep } from './useSetupStatus'

/**
 * THE names of the four steps that wire an app up, keyed by the server's step
 * id. Home's checklist (plainSetupSteps) and Set up's rail (setupRail.ts) both
 * read them. They used to differ: Home said "Name your app / Get your app key /
 * Put the report button in your app / Test report received" while Set up said
 * "App created / Key made / App connected / First bug received" (owner's live
 * walk, 2026-12-01). Each name is the thing to do; the line under it says when
 * it was done.
 */
export const SETUP_STEP_NAMES = {
  project_created: 'Name your app',
  api_key_generated: 'Make an app key',
  sdk_installed: 'Add the report button',
  first_report_received: 'Send a test report',
} as const

export type RequiredSetupStepId = keyof typeof SETUP_STEP_NAMES

const WORDS: Record<string, Partial<Pick<SetupStep, 'label' | 'description' | 'cta_label'>>> = {
  // "Create your first project" / "A project groups all bug reports from one
  // application": the console says "app" everywhere a builder reads (2026-11-24).
  project_created: {
    label: SETUP_STEP_NAMES.project_created,
    description: 'Each app keeps its own bug reports, key and fixes.',
  },
  api_key_generated: {
    label: SETUP_STEP_NAMES.api_key_generated,
    description: 'The key lets your app send bug reports to Mushi Mushi. It can only send reports.',
    cta_label: 'Make the key',
  },
  sdk_installed: {
    label: SETUP_STEP_NAMES.sdk_installed,
    description: 'Add the report button to your live app so your users can tell you what broke.',
    cta_label: 'Add the button',
  },
  first_report_received: {
    label: SETUP_STEP_NAMES.first_report_received,
    description: 'Report something from your app, or send a test report from Set up.',
  },
  github_connected: {
    label: 'Connect GitHub',
    description: 'Lets Mushi Mushi read your code to explain bugs better, and open fixes for you to review.',
  },
  sentry_connected: {
    label: 'Connect Sentry (optional)',
    description: 'Already use Sentry for crash alerts? Its crashes arrive here as bugs, each with an explanation.',
  },
  byok_anthropic: {
    label: 'Use your own AI key (optional)',
    description: 'Mushi Mushi pays for the AI on the free plan. Add your own Anthropic or OpenAI key to go past its limits; you pay the AI company directly.',
    cta_label: 'Add a key',
  },
  first_fix_dispatched: {
    label: 'Let Mushi Mushi fix a bug for you (optional)',
    description: 'Open a bug and send its fix to a coding agent. It writes the change and opens it for you to review.',
    cta_label: 'Open my bugs',
  },
  first_qa_story_passing: {
    label: 'Check a key page automatically (optional)',
    description: 'Describe in plain words what should work, such as "sign in and see the dashboard". Mushi Mushi tries it on a schedule and tells you when it breaks.',
    cta_label: 'Add a check',
  },
  slack_connected: {
    description: 'Get a Slack message when a new bug arrives or a check fails.',
    cta_label: 'Connect Slack',
  },
}

/** The steps in plain words, with no second button to a page an earlier open step already offers. */
export function plainSetupSteps(steps: readonly SetupStep[]): SetupStep[] {
  const offered = new Set<string>()
  // A test report from the console ticks step 4 before the button is in the
  // app (journey walk, 2026-11-28). The tick is true (a test report did
  // arrive) and the name already says "test"; the line under it says the
  // button is still to do, and the earlier open step stays "do this next".
  const buttonLive = steps.find((s) => s.id === 'sdk_installed')?.complete !== false
  return steps.map((step) => {
    const words = WORDS[step.id] ?? {}
    const next: SetupStep = { ...step, ...words }
    if (step.id === 'first_report_received' && step.complete && !buttonLive) {
      next.description = 'Your test report arrived. Add the report button so real users can send them too.'
    }
    if (!step.complete && step.cta_to) {
      const page = step.cta_to.split('#')[0]!.split('?')[0]!
      // A link to its own card (#anchor) is its own action: Slack and Sentry both live on
      // Integrations, and "Connect Slack" was the one open row with no button (round-3 review,
      // 2026-11-19). A plain page link is offered once.
      const key = step.cta_to.includes('#') ? step.cta_to : page
      if (offered.has(key)) next.cta_label = ''
      offered.add(key)
      offered.add(page)
    }
    return next
  })
}
