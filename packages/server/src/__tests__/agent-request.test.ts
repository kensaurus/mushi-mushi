/**
 * Report 818d37be: the console said "The coding agent needs your decision" above a line that only
 * repeated the symptom. A repeated symptom is never a question; a real request always is.
 */
import { describe, expect, it } from 'vitest'

import { agentAnswerText, askIn, requestOf, splitAgentAnswer } from '../../supabase/functions/_shared/agent-request.ts'
import { bugStateReportInput, deriveBugState } from '../../supabase/functions/_shared/bug-state.ts'
import { classifyNoPrSummary, noPrErrorText, parseDeclaredVerdict } from '../../supabase/functions/_shared/cloud-agent-no-pr.ts'
import { fixSchema } from '../../supabase/functions/_shared/fix-schema.ts'
import { deriveReportFixTruth, type TruthAttempt } from '../../supabase/functions/_shared/fix-report-truth.ts'
import { humanizeFixError } from '../../supabase/functions/_shared/humanize-error.ts'

const ASKED_NOTHING = 'The coding agent asked you for nothing. Read its notes, then try again or close the bug.'

function stateFor(error: string, row: Record<string, unknown> = {}, category = 'needs_human') {
  const attempts = [{ id: 'a1', status: 'failed', failure_category: category, error, created_at: '2026-12-01T00:00:00Z' } as TruthAttempt]
  const report = bugStateReportInput({ status: 'classified', source: 'widget', ...row })
  return deriveBugState({ report, truth: deriveReportFixTruth({ reportId: 'r1', report: { id: 'r1', status: report.status }, attempts }), attempts })
}
const stored = (request: string | null | undefined, reason = 'The handler has no error branch.') => noPrErrorText({ category: 'needs_human', reason, request })

describe('a request on its own line', () => {
  it.each([
    'The endpoint returns 500 when the handler throws.',
    'Add to cart returns 500.',
    'The export button does nothing.',
    'The list of members is empty after a refresh.',
    'Create account returns 500.',
    'The page is blank; the console shows an error.',
  ])('a symptom is not a question: %s', (symptom) => {
    const s = stateFor(stored(symptom))
    expect(s.line).toBe(ASKED_NOTHING)
    expect(s.agent_reason).toBe('The handler has no error branch.')
  })

  it.each([
    'Send the server log for this request.',
    'Which plan should get the new limit?',
    'The approved version number.',
    'The log from when the upload fails.',
    'Rotate the webhook key; checkout fails without it.',
    'Can you confirm whether the export still fails?',
    'Add GITHUB_TOKEN to the repo secrets, it is missing.',
    'Enable the issue_comment event on the webhook; it is not enabled.',
    'Rotate GOOGLE_MAPS_KEY because the current key fails.',
    'The GitHub App is not installed on this repo; install it.',
    'A new Cursor key: the saved one was not accepted.',
    'No action is possible without the Stripe key.',
    'Nothing works without a test account; send one.',
    'エラーが出た画面の画像を送ってください。',
  ])('a request is a question: %s', (request) => {
    const s = stateFor(stored(request))
    expect(s.line).toBe(`The coding agent needs your decision: "${request}"`)
    expect(s.agent_reason).toBe(request)
  })

  it('a request that repeats the report is refused, unless the report itself is the decision', () => {
    const report = { summary: 'Invoice totals look different on the export page' }
    expect(stateFor(stored('Invoice totals look different on the export page.'), report).line).toBe(ASKED_NOTHING)
    expect(stateFor(stored('Invoice totals look different on the export page.'), { description: `${report.summary} since Monday` }).line).toBe(ASKED_NOTHING)
    expect(stateFor(stored('Decide which plan gets the limit.'), { summary: 'Decide which plan gets the limit' }).agent_reason).toBe('Decide which plan gets the limit.')
  })

  it('"nothing" is taken at its word; the same notes without the line are searched', () => {
    const notes = 'Which plan gets the limit is a pricing call.'
    expect(stateFor(stored(null, notes)).line).toBe(ASKED_NOTHING)
    expect(stateFor(stored('', notes)).line).toBe(ASKED_NOTHING)
    expect(stateFor(stored(undefined, notes)).line).toContain('needs your decision')
  })

  it.each(['Nothing from you.', 'Nothing is needed.', 'Nothing at this time.', 'None needed.', 'No action needed.', 'No.', 'なし', 'n/a'])('"%s" asks for nothing', (nothing) => {
    expect(stateFor(stored(nothing)).line).toBe(ASKED_NOTHING)
    expect(splitAgentAnswer(`Needs from you: ${nothing}\nNotes: x`).declared).toBe('nothing')
  })

  it('the line `mushi work` stores keeps the request apart from the notes', () => {
    expect(splitAgentAnswer('Needs from you: nothing Notes: I checked the handler and found no cause.')).toEqual({ declared: 'nothing', request: null, notes: 'I checked the handler and found no cause.' })
    expect(splitAgentAnswer('Needs from you: A Stripe test key Notes: Checkout returns 500.')).toEqual({ declared: 'asked', request: 'A Stripe test key', notes: 'Checkout returns 500.' })
  })

  it('a question about the fix being live is not evidence that it is, and offers no close', () => {
    const s = stateFor(stored('Can you confirm whether the fix is already live?', 'I could not reach the site.'))
    expect(s.line).toContain('needs your decision')
    expect(s.close_offered).toBeUndefined()
    // With no request, notes that say so still offer it.
    expect(stateFor(stored(null, 'The rule is already live on main.')).close_offered).toBe(true)
  })

  it('leads over notes that match another line, and keeps what it quotes as written', () => {
    const s = stateFor(stored('Approve the `Bash(*)` rule in ETAX_PAY_STEPS and mcp__a__*.', 'The rule is already in place. No concrete defect.'))
    expect(s.agent_reason).toBe('Approve the Bash(*) rule in ETAX_PAY_STEPS and mcp__a__*.')
    expect(s.line).toContain('needs your decision')
  })

  it('survives the cuts a stored answer goes through', () => {
    expect(stateFor(stored('Send the server log.', 'x '.repeat(900)).slice(0, 300)).agent_reason).toBe('Send the server log.')
  })
})

describe('an answer without the line', () => {
  it('findings are notes, not a question', () => {
    const s = stateFor(stored(undefined, 'The probe found no saved session.'))
    expect(s.line).toBe('The coding agent left notes and no question. Read them, then try again or close the bug.')
    expect(s.agent_reason).toBe('The probe found no saved session.')
  })

  it('needs a sentence that asks', () => {
    expect(askIn('Returns 500 when the handler throws. Send the server log.')).toBe('Send the server log.')
    expect(askIn('The page makes a call to getUser. Replace the header.')).toBeNull()
    expect(askIn('Add to cart returns 500.')).toBeNull()
  })
})

describe('where answers come in', () => {
  it('a cloud agent\'s later request is kept whole', () => {
    const v = classifyNoPrSummary('Mushi verdict: needs_human\n\nReturns 500 when the handler throws. Send the server log.')
    expect(v).toEqual({ category: 'needs_human', reason: 'Returns 500 when the handler throws.', request: 'Send the server log.' })
    expect(stateFor(noPrErrorText(v)).agent_reason).toBe('Send the server log.')
  })

  it('reads the line the contract asks for, with markdown, and "nothing"', () => {
    expect(classifyNoPrSummary('Mushi verdict: needs_human\n**Needs from you:** Share the `app.log` file.\n\nThe page stays blank.')).toEqual({
      category: 'needs_human', reason: 'The page stays blank.', request: 'Share the `app.log` file.',
    })
    expect(classifyNoPrSummary('Mushi verdict: not_actionable\nNeeds from you: nothing\n\nWhich build it was is unknown to me?')).toMatchObject({ request: null })
    expect(classifyNoPrSummary('Mushi verdict: already_fixed\n\nFixed in abc1234.')).toEqual({ category: 'already_fixed', reason: 'Fixed in abc1234.' })
  })

  it('submit_fix_result and the one-line answer `mushi work` sends', () => {
    expect(parseDeclaredVerdict({ verdict: 'needs_human', verdict_reason: 'The upload fails. Send the server log.' })).toMatchObject({ request: 'Send the server log.' })
    const oneLine = 'Agent says this needs a person: Mushi verdict: needs_human Needs from you: Send the server log. The upload fails on large files. [cut]'
    expect(stateFor(oneLine).agent_reason).toBe('Send the server log.')
    expect(stateFor(oneLine.replace('Send the server log.', 'nothing.')).line).toBe(ASKED_NOTHING)
  })

  it('the fix model\'s answer: null is "nothing", a missing field is "did not say"', () => {
    const fix = { summary: 'fix(export): no cause found', rationale: 'The export code was not in the files shown.', files: [], needsHumanReview: true }
    expect(fixSchema.parse({ ...fix, request: null }).request).toBeNull()
    expect(fixSchema.parse(fix).request).toBe('')
    expect(fixSchema.parse({ ...fix, request: 'Send the log.' }).request).toBe('Send the log.')
  })

  it('the attempt\'s error card does not promise a decision either', () => {
    expect(humanizeFixError(stored(null), 'needs_human')?.title).toBe('The agent stopped and asked you for nothing.')
    expect(humanizeFixError(stored('Send the server log.'), 'needs_human')?.title).toBe('The agent needs a decision from you.')
  })

  it('splits what it wrote', () => {
    expect(splitAgentAnswer(agentAnswerText('Send the log', 'It fails.'))).toEqual({ declared: 'asked', request: 'Send the log.', notes: 'It fails.' })
    expect(requestOf(splitAgentAnswer(agentAnswerText(null, 'Send the log.')))).toBeNull()
  })
})
