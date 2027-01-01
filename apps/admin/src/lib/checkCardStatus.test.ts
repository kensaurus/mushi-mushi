/**
 * FILE: apps/admin/src/lib/checkCardStatus.test.ts
 * PURPOSE: /checks card states. Pass requires a finished run. A zero count
 *          is not "All clear". Not set up carries a setup link. A platform
 *          cron error is not this app's failed health check.
 */

import { describe, expect, it } from 'vitest'
import { buildCheckCardViews, type CheckCardsInput, type ObservedElement } from './checkCardStatus'

const NOW = Date.parse('2026-10-26T00:00:00Z')
const RECENT = '2026-10-25T12:00:00Z'
const STALE = '2026-10-20T00:00:00Z'

function input(over: Partial<CheckCardsInput> = {}): CheckCardsInput {
  return {
    navReady: true,
    qa: null,
    health: null,
    audit: null,
    inventory: null,
    content: null,
    lessons: null,
    prompts: null,
    judge: null,
    recipePhase: 'loading',
    recipeElements: [],
    design: null,
    ci: null,
    ...over,
  }
}

function el(over: Partial<ObservedElement> = {}): ObservedElement {
  return { state: 'ok', lastCheckedAt: RECENT, findingsCount: 0, setupTo: '/recipe', ...over }
}

describe('buildCheckCardViews', () => {
  it('covers set up, not run, pass and findings, and never says All clear', () => {
    const views = buildCheckCardViews(input({
      qa: { totalStories: 0, failingStories: 0, topPriority: 'no_stories' },
      health: { topPriority: 'idle' },
      audit: { topPriority: 'healthy', errorCount: 0, warnCount: 0, failedGateCount: 0, lastRunAt: RECENT },
      content: { topPriority: 'healthy', needsAttentionCount: 4 },
    }), NOW)

    expect(views['/qa-coverage']).toMatchObject({ state: 'not_set_up', chip: 'Not set up', setupTo: '/qa-coverage' })
    expect(views['/health']).toMatchObject({ state: 'watching', chip: 'No AI calls in 24h' })
    expect(views['/fullstack-audit']).toMatchObject({ state: 'pass', chip: 'Pass', detail: 'Last run 12 hours ago' })
    expect(views['/content']).toMatchObject({ state: 'findings', chip: '4 findings', detail: null })

    const chips = Object.values(views).map((v) => v?.chip ?? '')
    expect(chips).not.toContain('All clear')
  })

  it('does not call a zero-finding audit a pass when it never ran', () => {
    const view = buildCheckCardViews(input({
      audit: { topPriority: 'healthy', errorCount: 0, warnCount: 0, failedGateCount: 0, lastRunAt: null },
    }), NOW)['/fullstack-audit']
    expect(view?.state).toBe('not_checked')
    expect(view?.chip).not.toBe('Pass')
    expect(view?.chip).not.toBe('All clear')
  })

  it('a missing slice is Status unavailable, not Failed', () => {
    const views = buildCheckCardViews(input(), NOW)
    for (const path of ['/qa-coverage', '/health', '/fullstack-audit', '/inventory', '/content', '/judge', '/lessons', '/prompt-lab']) {
      expect(views[path], path).toMatchObject({ state: 'unavailable', chip: 'Status unavailable', tone: 'neutral' })
      expect(views[path]?.chip, path).not.toBe('Failed')
    }
  })

  it('an audit that could not be read is Status unavailable, even with a timestamp', () => {
    const view = buildCheckCardViews(input({
      audit: { topPriority: 'unknown', errorCount: 0, warnCount: 0, failedGateCount: 0, lastRunAt: RECENT },
    }), NOW)['/fullstack-audit']
    expect(view).toMatchObject({ state: 'unavailable', chip: 'Status unavailable', tone: 'neutral', detail: null })
  })

  it('Failed is a failed gate or a failed content regen, not a platform cron error', () => {
    const gate = buildCheckCardViews(input({
      audit: { topPriority: 'failures', failedGateCount: 2, lastRunAt: RECENT },
    }), NOW)['/fullstack-audit']
    expect(gate).toMatchObject({ state: 'failed', chip: 'Failed', detail: 'Last run 12 hours ago' })

    const regen = buildCheckCardViews(input({
      content: { topPriority: 'regen_failed', failedRegenCount: 1 },
    }), NOW)['/content']
    expect(regen).toMatchObject({ state: 'failed', chip: 'Failed', detail: null })

    const cron = buildCheckCardViews(input({
      health: { topPriority: 'cron_error', cronErrorCount: 3, redCount: 3, lastLlmCallAt: RECENT },
    }), NOW)['/health']
    // Audit 2026-11-21: it said "Not run yet", which claimed nothing had run. It says what happened,
    // in the error tone, and is still neither Failed nor Pass.
    expect(cron).toMatchObject({ state: 'unavailable', chip: "Couldn't run: platform job error", tone: 'danger', detail: null })
    expect(cron?.chip).not.toBe('Failed')
    expect(cron?.chip).not.toBe('Pass')
  })

  it('hides slice cards until nav-meta has answered', () => {
    const view = buildCheckCardViews(input({ navReady: false, qa: { totalStories: 3, topPriority: 'healthy', lastRunAt: RECENT } }), NOW)['/qa-coverage']
    expect(view).toBeNull()
  })

  it('scheduled tests: failing stories are findings with the last run', () => {
    const view = buildCheckCardViews(input({
      qa: { totalStories: 4, failingStories: 2, pendingRuns: 0, lastRunAt: RECENT, topPriority: 'failing' },
    }), NOW)['/qa-coverage']
    expect(view).toMatchObject({ state: 'findings', chip: '2 findings', detail: 'Last run 12 hours ago' })
  })

  // Audit 2026-11-21: /checks said "Not run yet" while /qa-coverage showed 7 of 7
  // passing, because two runs were in progress.
  it('scheduled tests with runs in progress keep the last finished result', () => {
    const view = buildCheckCardViews(input({
      qa: { totalStories: 7, failingStories: 0, pendingRuns: 2, lastRunAt: RECENT, topPriority: 'pending' },
    }), NOW)['/qa-coverage']
    expect(view).toMatchObject({ state: 'pass', chip: 'Pass', detail: 'Last run 12 hours ago' })
  })

  it('scheduled tests that never ran say Not run yet with no run time', () => {
    const view = buildCheckCardViews(input({
      qa: { totalStories: 3, failingStories: 0, pendingRuns: 0, lastRunAt: null, topPriority: 'no_runs' },
    }), NOW)['/qa-coverage']
    expect(view).toMatchObject({ state: 'not_checked', chip: 'Not run yet', detail: null })
  })

  it('scheduled tests that are turned off are Not set up', () => {
    const view = buildCheckCardViews(input({
      qa: { totalStories: 3, topPriority: 'disabled_all', lastRunAt: RECENT },
    }), NOW)['/qa-coverage']
    expect(view?.state).toBe('not_set_up')
    expect(view?.setupTo).toBe('/qa-coverage')
  })

  it('a fresh judge run with no disagreements is Pass; a stale one is not', () => {
    const fresh = buildCheckCardViews(input({
      judge: { totalEvaluations: 10, disagreementCount: 0, lastEvalAt: RECENT, topPriority: 'healthy' },
    }), NOW)['/judge']
    expect(fresh).toMatchObject({ state: 'pass', chip: 'Pass' })

    const stale = buildCheckCardViews(input({
      judge: { totalEvaluations: 10, disagreementCount: 0, lastEvalAt: STALE, topPriority: 'stale' },
    }), NOW)['/judge']
    expect(stale?.state).not.toBe('pass')
    expect(stale?.chip).not.toBe('All clear')
    expect(stale?.detail).toBe('Last run 6 days ago')
  })

  it('uses the server staleHours when it is present', () => {
    const serverFresh = buildCheckCardViews(input({
      judge: { totalEvaluations: 10, disagreementCount: 0, lastEvalAt: STALE, staleHours: 12, topPriority: 'healthy' },
    }), NOW)['/judge']
    expect(serverFresh).toMatchObject({ state: 'pass', chip: 'Pass' })

    const serverStale = buildCheckCardViews(input({
      judge: { totalEvaluations: 10, disagreementCount: 0, lastEvalAt: RECENT, staleHours: 72, topPriority: 'healthy' },
    }), NOW)['/judge']
    expect(serverStale?.state).not.toBe('pass')
    expect(serverStale?.chip).not.toBe('All clear')
  })

  it('judge disagreements are findings, and no evaluations is Not set up', () => {
    const none = buildCheckCardViews(input({
      judge: { totalEvaluations: 0, disagreementCount: 0, lastEvalAt: null, topPriority: 'no_evals' },
    }), NOW)['/judge']
    expect(none).toMatchObject({ state: 'not_set_up', setupTo: '/judge' })

    const disagree = buildCheckCardViews(input({
      judge: { totalEvaluations: 8, disagreementCount: 3, lastEvalAt: RECENT, topPriority: 'disagreements' },
    }), NOW)['/judge']
    expect(disagree).toMatchObject({ chip: '3 findings' })
  })

  it('inventory without a snapshot is Not set up; a clear gate run is Pass', () => {
    const missing = buildCheckCardViews(input({
      inventory: { hasInventory: false, openFindings: 0, regressed: 0, topPriority: 'no_inventory' },
    }), NOW)['/inventory']
    expect(missing).toMatchObject({ state: 'not_set_up', setupTo: '/inventory' })

    // REGRESSION (2027-01-01): "Not set up" while two drafts waited to be read.
    const drafts = buildCheckCardViews(input({
      inventory: { hasInventory: false, draftProposals: 2, openFindings: 0, regressed: 0, topPriority: 'discovery_ready' },
    }), NOW)['/inventory']
    expect(drafts).toMatchObject({ state: 'findings', chip: '2 drafts to read', wrong: '2 drafts of this list wait for you to read', setupTo: null })

    const clear = buildCheckCardViews(input({
      inventory: { hasInventory: true, openFindings: 0, regressed: 0, lastGateRunAt: RECENT, topPriority: 'clear' },
    }), NOW)['/inventory']
    expect(clear).toMatchObject({ state: 'pass', detail: 'Last run 12 hours ago' })
  })

  it('prompt lab never says Pass, and a missing dataset links to the dataset tab', () => {
    const quiet = buildCheckCardViews(input({
      prompts: { topPriority: 'healthy', untestedAbCount: 0, promoteReadyCount: 0 },
    }), NOW)['/prompt-lab']
    expect(quiet?.state).toBe('not_checked')

    const missing = buildCheckCardViews(input({
      prompts: { topPriority: 'no_dataset' },
    }), NOW)['/prompt-lab']
    expect(missing).toMatchObject({ state: 'not_set_up', setupTo: '/prompt-lab?tab=dataset' })
  })

  it('CI, design and the blueprint use the recipe element, including Set up', () => {
    const views = buildCheckCardViews(input({
      recipePhase: 'ready',
      ci: el({ state: 'not_connected', lastCheckedAt: null, setupTo: '/integrations/config' }),
      design: el({ state: 'error', lastCheckedAt: RECENT, setupTo: '/design' }),
      recipeElements: [el({ state: 'drift', findingsCount: 2 })],
    }), NOW)
    expect(views['/ci']).toMatchObject({ state: 'not_set_up', chip: 'Not set up', setupTo: '/integrations/config' })
    expect(views['/design']).toMatchObject({ state: 'failed', chip: 'Failed', detail: 'Last run 12 hours ago' })
    expect(views['/recipe']).toMatchObject({ state: 'findings', chip: '2 findings' })
  })

  it('an ok recipe element with no check time is not a pass', () => {
    const view = buildCheckCardViews(input({
      recipePhase: 'ready',
      ci: el({ state: 'ok', lastCheckedAt: null }),
    }), NOW)['/ci']
    expect(view?.state).toBe('not_checked')
  })

  it('a recipe read error is Status unavailable and a load in flight draws nothing', () => {
    const unread = buildCheckCardViews(input({
      recipePhase: 'error',
      design: el({ state: 'error', lastCheckedAt: RECENT }),
    }), NOW)
    expect(unread['/ci']).toMatchObject({ state: 'unavailable', chip: 'Status unavailable', tone: 'neutral' })
    expect(unread['/design']?.chip).toBe('Status unavailable')
    expect(unread['/recipe']?.chip).toBe('Status unavailable')
    expect(buildCheckCardViews(input({ recipePhase: 'loading' }), NOW)['/recipe']).toBeNull()
  })

  it('content and lessons do not treat an edit or a reinforcement as a check run', () => {
    const quietContent = buildCheckCardViews(input({
      content: { topPriority: 'healthy', needsAttentionCount: 0, openCount: 0, failedRegenCount: 0 },
    }), NOW)['/content']
    // Watching, not "Not run yet": nothing to run by hand (owner, 2026-10-30), and never a Pass.
    expect(quietContent).toMatchObject({ state: 'watching', chip: 'No issues', detail: 'Waits for what your app sends' })
    expect(quietContent?.chip).not.toBe('Pass')

    const openContent = buildCheckCardViews(input({
      content: { topPriority: 'open_issues', needsAttentionCount: 4 },
    }), NOW)['/content']
    expect(openContent).toMatchObject({ state: 'findings', chip: '4 findings', detail: null })
    expect(openContent?.detail ?? '').not.toMatch(/Last run/)

    const quietLessons = buildCheckCardViews(input({
      lessons: { topPriority: 'healthy', criticalLessons: 0, readyToPromote: 0 },
    }), NOW)['/lessons']
    expect(quietLessons).toMatchObject({ state: 'watching', chip: 'Learning', detail: 'Applied to every new diagnosis' })
    expect(quietLessons?.chip).not.toBe('Pass')

    const criticalLessons = buildCheckCardViews(input({
      lessons: { topPriority: 'critical_lessons', criticalLessons: 2, readyToPromote: 1 },
    }), NOW)['/lessons']
    expect(criticalLessons).toMatchObject({ state: 'findings', chip: '3 findings', detail: null })
    expect(criticalLessons?.detail ?? '').not.toMatch(/Last run/)
  })

  it('an audit counts errors and warnings together, and a failed gate still wins', () => {
    const both = buildCheckCardViews(input({
      audit: { errorCount: 2, warnCount: 3, failedGateCount: 0, lastRunAt: RECENT, topPriority: 'warnings' },
    }), NOW)['/fullstack-audit']
    expect(both).toMatchObject({ state: 'findings', chip: '5 findings', detail: 'Last run 12 hours ago' })

    const failed = buildCheckCardViews(input({
      audit: { errorCount: 2, warnCount: 3, failedGateCount: 1, lastRunAt: RECENT, topPriority: 'failures' },
    }), NOW)['/fullstack-audit']
    expect(failed).toMatchObject({ state: 'failed', chip: 'Failed' })
  })

  it('a late platform job says so instead of "Not run yet" (nothing claims nothing ran), and this app passes only from its own AI calls', () => {
    const stale = buildCheckCardViews(input({
      health: { topPriority: 'cron_stale', amberCount: 2, lastLlmCallAt: STALE },
    }), NOW)['/health']
    expect(stale).toMatchObject({ state: 'unavailable', chip: 'Platform job is late', tone: 'warn', detail: null })
    expect(stale?.chip).not.toMatch(/finding/)
    expect(stale?.chip).not.toBe('Failed')

    const platformOnly = buildCheckCardViews(input({
      health: { topPriority: 'healthy', lastLlmCallAt: null, amberCount: 0, cronErrorCount: 0 },
    }), NOW)['/health']
    expect(platformOnly).toMatchObject({ state: 'not_checked', chip: 'Not run yet', detail: null })
    expect(platformOnly?.chip).not.toBe('Pass')

    const projectCall = buildCheckCardViews(input({
      health: { topPriority: 'healthy', lastLlmCallAt: RECENT, cronErrorCount: 0 },
    }), NOW)['/health']
    expect(projectCall).toMatchObject({ state: 'pass', chip: 'Pass', detail: 'Last run 12 hours ago' })

    const llm = buildCheckCardViews(input({
      health: { topPriority: 'llm_errors', lastLlmCallAt: RECENT, cronErrorCount: 0 },
    }), NOW)['/health']
    expect(llm).toMatchObject({ state: 'findings', chip: '1 finding', detail: 'Last run 12 hours ago' })
  })

  // Report 407c3ef4: /checks said "Not run yet" while /health showed its live readings.
  it('an app with no AI calls in 24h is watched, never "Not run yet", and names its last call', () => {
    const quiet = buildCheckCardViews(input({
      health: { topPriority: 'idle', lastLlmCallAt: STALE },
    }), NOW)['/health']
    expect(quiet).toMatchObject({ state: 'watching', chip: 'No AI calls in 24h', detail: 'Last AI call 6 days ago', tone: 'neutral' })

    const never = buildCheckCardViews(input({ health: { topPriority: 'idle', lastLlmCallAt: null } }), NOW)['/health']
    expect(never).toMatchObject({ state: 'watching', chip: 'No AI calls in 24h', detail: 'Waiting for the first AI call' })
    expect(never?.chip).not.toBe('Not run yet')
    expect(never?.chip).not.toBe('Pass')
  })

  it('no selected app leaves CI, design and the blueprint as Not set up', () => {
    const views = buildCheckCardViews(input({ recipePhase: 'no_project' }), NOW)
    for (const path of ['/ci', '/design', '/recipe']) {
      expect(views[path], path).toMatchObject({ state: 'not_set_up', chip: 'Not set up', setupTo: '/projects' })
    }
  })
})

describe('first-time user test card', () => {
  const run = (over: Partial<NonNullable<CheckCardsInput['firstUserTest']>['runs'][number]> = {}) => ({
    status: 'done' as const,
    finished_at: RECENT,
    started_at: RECENT,
    findings: [] as unknown[],
    stalled_at: null,
    ...over,
  })
  const view = (firstUserTest: CheckCardsInput['firstUserTest']) => buildCheckCardViews(input({ firstUserTest }), NOW)['/first-user-test']

  it('stays blank while loading and says why when it cannot read', () => {
    expect(view(undefined)).toBeNull()
    expect(view({ phase: 'loading', runs: [] })).toBeNull()
    expect(view({ phase: 'error', runs: [] })?.state).toBe('unavailable')
    expect(view({ phase: 'no_project', runs: [] })).toMatchObject({ state: 'not_set_up', setupTo: '/projects' })
  })

  it('is not a pass until a test finished; a queued, running or stopped test is not a result', () => {
    expect(view({ phase: 'ready', runs: [] })?.state).toBe('not_checked')
    expect(view({ phase: 'ready', runs: [run({ status: 'queued', finished_at: null }), run({ status: 'stopped' })] })?.state).toBe('not_checked')
  })

  it('reads the newest finished test: clean is Pass, findings or a stall count, a failure says why', () => {
    expect(view({ phase: 'ready', runs: [run()] })).toMatchObject({ state: 'pass', chip: 'Pass' })
    expect(view({ phase: 'ready', runs: [run({ findings: [{}, {}] })] })).toMatchObject({ state: 'findings', chip: '2 findings' })
    expect(view({ phase: 'ready', runs: [run({ stalled_at: { screen: 'Sign up' } })] })).toMatchObject({ state: 'findings', chip: '1 finding' })
    expect(view({ phase: 'ready', runs: [run({ status: 'running', finished_at: null }), run({ status: 'failed', detail: 'The sign-up page did not load.' }), run()] })).toMatchObject({
      state: 'failed',
      detail: 'The sign-up page did not load.',
    })
  })
})

describe('Providers & AI routes card', () => {
  const base = { down: 0, warn: 0, critIncidents: 0, generatedAt: RECENT }
  const view = (p: CheckCardsInput['providers']) => buildCheckCardViews(input({ providers: p }), NOW)['/providers']

  it('is absent for a viewer without the read, blank while it loads', () => {
    expect(view(undefined)).toBeNull()
    expect(view({ ...base, phase: 'loading' })).toBeNull()
  })

  it('reads down as Failed, a warning or crit incident as findings, else Pass', () => {
    expect(view({ ...base, phase: 'ready', down: 1 })?.state).toBe('failed')
    expect(view({ ...base, phase: 'ready', warn: 1, critIncidents: 1 })).toMatchObject({ state: 'findings', chip: '2 findings' })
    expect(view({ ...base, phase: 'ready' })?.state).toBe('pass')
  })

  it('reads an unconfigured install as Not set up and a failed read as unavailable, never a pass', () => {
    expect(view({ ...base, phase: 'not_set_up' })).toMatchObject({ state: 'not_set_up', setupTo: '/providers' })
    expect(view({ ...base, phase: 'error' })?.state).toBe('unavailable')
  })
})

describe('what is wrong, in one line', () => {
  const wrong = (over: Partial<CheckCardsInput>, path: string) => buildCheckCardViews(input({ recipePhase: 'ready', ...over }), NOW)[path]?.wrong

  it('comes from the numbers the page has already read', () => {
    expect(wrong({ qa: { totalStories: 14, failingStories: 2, lastRunAt: RECENT } }, '/qa-coverage')).toBe('2 of 14 tests failed too often in the last 24 hours')
    expect(wrong({ prompts: { topPriority: 'untested_ab', untestedAbCount: 2, promoteReadyCount: 1 } }, '/prompt-lab')).toBe('2 prompt versions not graded yet and 1 version that beats the one in use, to check and approve')
    expect(wrong({ audit: { errorCount: 0, warnCount: 1, failedGateCount: 0, lastRunAt: RECENT } }, '/fullstack-audit')).toBe('The last run left 1 warning')
    expect(wrong({ audit: { errorCount: 0, warnCount: 0, failedGateCount: 1, lastRunAt: RECENT } }, '/fullstack-audit')).toBe('1 part of the audit failed')
    expect(wrong({ inventory: { hasInventory: true, regressed: 1, openFindings: 3 } }, '/inventory')).toBe('1 action stopped working, and the code checks left 3 findings')
    expect(wrong({ inventory: { hasInventory: true, regressed: 0, openFindings: 1 } }, '/inventory')).toBe('The code checks left 1 finding')
    expect(wrong({ content: { needsAttentionCount: 1 } }, '/content')).toBe('1 piece of content needs a look')
    expect(wrong({ content: { failedRegenCount: 2 } }, '/content')).toBe('2 rewrites failed')
    expect(wrong({ lessons: { criticalLessons: 1, readyToPromote: 2 } }, '/lessons')).toBe('1 critical rule to read and 2 recurring bugs ready to become rules')
    expect(wrong({ judge: { totalEvaluations: 9, disagreementCount: 1 } }, '/judge')).toBe('The grader disagrees with the first reading of 1 bug')
    expect(wrong({ health: { topPriority: 'llm_errors', lastLlmCallAt: RECENT } }, '/health')).toBe('AI calls failed in the last 24 hours')
  })

  it('names the worst part of the app blueprint and counts the others; the Design system gives only its reason', () => {
    const design = el({ state: 'drift', findingsCount: 41, label: 'Design system', reason: '41 hard-coded styles to swap.' })
    const env = el({ state: 'drift', findingsCount: 2, label: 'Env', reason: '2 names are missing.' })
    const both = { recipeElements: [env, el({ label: 'Deploy', reason: 'Fine.' }), design], design }
    expect(wrong(both, '/recipe')).toBe('Design system: 41 hard-coded styles to swap, and 1 more part')
    expect(wrong(both, '/design')).toBe('41 hard-coded styles to swap')
  })

  it('takes the worst finding of the first-time user test', () => {
    const run = { status: 'done' as const, finished_at: RECENT, started_at: RECENT, stalled_at: null }
    const test = (findings: unknown[], stalled_at: unknown = null) => ({ firstUserTest: { phase: 'ready' as const, runs: [{ ...run, findings, stalled_at }] } })
    expect(wrong(test([{ severity: 'low', summary: 'Small text.' }, { severity: 'high', summary: 'The sign-up button is below the fold.' }]), '/first-user-test')).toBe('The sign-up button is below the fold')
    expect(wrong(test([], { step: 3 }), '/first-user-test')).toBe('The test person got stuck')
  })

  it('says nothing for a check that is not failed or found', () => {
    expect(wrong({ qa: { totalStories: 14, failingStories: 0, lastRunAt: RECENT, topPriority: 'healthy' } }, '/qa-coverage')).toBeUndefined()
    expect(wrong({ qa: null }, '/qa-coverage')).toBeUndefined()
  })
})
