/**
 * FILE: outbound-text-senders.test.ts
 * PURPOSE: What Mushi writes on GitHub, Linear, Sentry, Teams, Slack and
 *          Discord: the parts from a report or a model read as words, the
 *          template around them stays, and chat messages show no link preview.
 *          Each case runs the real builder or sender.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Some of these modules read Deno.env while they load.
vi.hoisted(() => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
})

import { fixPrBody } from '../../supabase/functions/_shared/fix-agent-contract.ts'
import { revertPrBody } from '../../supabase/functions/_shared/fix-verify.ts'
import { trainPullRequest } from '../../supabase/functions/_shared/merge-train.ts'
import { closeComment } from '../../supabase/functions/_shared/auto-decide.ts'
import { checkRunOutput, waitingOutput } from '../../supabase/functions/_shared/pr-check.ts'
import { expectationMarkdown } from '../../supabase/functions/_shared/expectation-contract.ts'
import { costFixPrBody } from '../../supabase/functions/_shared/ci-cost-fix-runner.ts'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const ADDRESS = 'https://pictures.example.com/p.png?d=1'
const TEXT = `Save fails ![a chart](${ADDRESS}) <img src="${ADDRESS}" alt="b"> on [this page](https://acme.example/save)`

const hasPicture = (text: string) => /!\[|<img[\s/]/.test(text)
/** The words are there and the link stays. */
function expectWords(text: string) {
  expect(hasPicture(text)).toBe(false)
  expect(text).toContain('Save fails [Picture not shown: a chart] [Picture not shown: b] on [this page](https://acme.example/save)')
}

type Sent = { url: string; body: Record<string, unknown> }
const realFetch = globalThis.fetch
const envBackup = { ...process.env }
function captureFetch(answer: Record<string, unknown> = { ok: true, ts: '1.1' }): Sent[] {
  const sent: Sent[] = []
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> })
    return new Response(JSON.stringify(answer), { status: 200 })
  }) as unknown as typeof fetch
  return sent
}

afterEach(() => {
  globalThis.fetch = realFetch
  process.env = { ...envBackup }
})

describe('GitHub text', () => {
  it('a fix pull request: every part from the report and the agent', () => {
    const body = fixPrBody({
      reportId: 'r1',
      whatBroke: TEXT,
      whatChanged: TEXT,
      files: [{ path: `src/a\`![p](${ADDRESS})`, reason: TEXT }],
      evidence: { test: `a\`${TEXT}`, noTest: TEXT, checks: [{ command: `npm\`${TEXT}`, result: `ok ![x](${ADDRESS})` }] },
      checkedBy: [TEXT],
      needsReview: TEXT,
      alsoReports: [],
    } as never)
    expectWords(body)
    expect(body.startsWith('Mushi report: r1')).toBe(true)
    expect(body).toContain('## How it was checked')
  })

  it('a masked email address stays text', () => {
    expect(hasPicture(fixPrBody({ reportId: 'r1', whatBroke: `Hi!a@b.co(${ADDRESS})`, whatChanged: null, files: [], evidence: null }))).toBe(false)
  })

  it('a revert, a release train and a closing comment', () => {
    expectWords(revertPrBody({ signal: 'person_asked', detail: TEXT, prUrl: null, mergeSha: 'abcdef1234', fixTitle: TEXT }))
    const train = trainPullRequest({ members: [{ prNumber: 7, title: `Fix <img src="${ADDRESS}">`, reportId: null }], attempt: 1, skipped: 0, now: new Date('2026-12-22T00:00:00Z') })
    expect(hasPicture(train.body)).toBe(false)
    expect(train.body).toContain('- #7 Fix')
    expectWords(closeComment({ do: 'close_redo', reason: TEXT } as never, 'https://github.com/o/r/pull/1#issuecomment-9'))
  })

  it('the check run: its table, its list and its waiting text', () => {
    const out = checkRunOutput(
      { outcome: 'hold', reasons: ['x'], checks: [{ id: 'rules', label: 'Rules', status: 'fail', detail: TEXT, hits: [{ rule: 'r', file: 'a.ts', line: 1, text: 't', message: TEXT }], facts: [{ file: 'a.md', line: 2, before: TEXT, after: TEXT }] }] } as never,
      { mode: 'block', override: { by: 'Kim', reason: TEXT }, detailsUrl: 'https://mushi.example/x' },
    )
    expectWords(out.summary)
    expectWords(out.text)
    expect(out.summary).toContain('| Check | Result | Why |')
    expectWords(waitingOutput(TEXT).summary)
  })

  it('what a pull request asks of a reader', () => {
    const md = expectationMarkdown({ version: 1, changeType: 'logic', files: 1, lines: 2, risk: 'low', riskAreas: [], bucket: 'le2', notChecked: [`a !<[x](${ADDRESS})`], held: [`![y](${ADDRESS})`], checked: [] } as never)
    expect(hasPicture(md)).toBe(false)
    expect(md).toContain('[Picture not shown: y]')
  })

  it('a CI cost fix', () => {
    expectWords(costFixPrBody({ kind: 'cache_deps' as never, workflowPath: '.github/workflows/ci.yml', summary: TEXT, evidence: TEXT, monthSavingUsd: null, baseline: null }))
  })
})

describe('trackers and Teams', () => {
  it('a GitHub issue made from a report', async () => {
    const { createExternalIssue } = await import('../../supabase/functions/_shared/integrations.ts')
    const sent = captureFetch({ number: 5, html_url: 'https://github.com/o/r/issues/5' })
    const db = makeFakeDb({ project_integrations: [{ id: 'i', project_id: 'p', integration_type: 'github', is_active: true, config: { owner: 'o', repo: 'r', token: 't' } }], project_settings: [] })
    await createExternalIssue(db as never, 'p', { id: 'r1', summary: 'Save fails', description: TEXT, category: 'bug', severity: 'high', component: `Form ![z](${ADDRESS})` } as never)
    const issue = sent.find((s) => s.url.endsWith('/repos/o/r/issues'))!
    expectWords(String(issue.body.body))
    expect(issue.body.body).toContain('**Component**: Form [Picture not shown: z]')
  })

  it("a Sentry comment that quotes the agent's reason", async () => {
    const { verdictCommentText } = await import('../../supabase/functions/_shared/agent-verdict.ts')
    expectWords(verdictCommentText('needs_human', TEXT, 'https://mushi.example/reports/1', false))
  })

  it('a Teams card and a Teams summary', async () => {
    const { sendTeamsNotification, sendTeamsText } = await import('../../supabase/functions/_shared/teams.ts')
    const sent = captureFetch()
    await sendTeamsNotification('https://acme.webhook.office.com/x', { projectName: 'App', category: 'bug', summary: TEXT, reportId: 'r1' })
    await sendTeamsText('https://acme.webhook.office.com/x', 'Week', TEXT)
    const section = (i: number) => (sent[i]!.body.sections as Array<Record<string, string>>)[0]!
    expectWords(section(0).activityText!)
    expectWords(section(1).text!)
  })
})

describe('chat messages show no link preview', () => {
  const OFF = { unfurl_links: false, unfurl_media: false }

  it('Slack: the bot and the webhook', async () => {
    const { sendBotMessage, sendSlackText, updateReportMessage } = await import('../../supabase/functions/_shared/slack.ts')
    const sent = captureFetch()
    await sendBotMessage({ token: 'xoxb-1', channel: 'C1', text: TEXT })
    await sendSlackText('https://hooks.slack.com/services/x', TEXT)
    await updateReportMessage({ token: 'xoxb-1', channel: 'C1', ts: '1.1', text: TEXT })
    expect(sent[0]!.body).toMatchObject({ channel: 'C1', ...OFF })
    expect(sent[1]!.body).toMatchObject(OFF)
    // chat.update has no such switch.
    expect(sent[2]!.url).toContain('chat.update')
    expect(sent[2]!.body).not.toHaveProperty('unfurl_links')
  })

  it('Slack: the Ops channel, new messages only', async () => {
    const { postSlackWebhook, slackApi } = await import('../../supabase/functions/_shared/ops-slack.ts')
    const sent = captureFetch()
    await slackApi('xoxb-1', 'chat.postMessage', { channel: 'C1', text: TEXT })
    await slackApi('xoxb-1', 'chat.update', { channel: 'C1', ts: '1.1', text: TEXT })
    await postSlackWebhook('https://hooks.slack.com/services/x', { text: TEXT })
    expect(sent[0]!.body).toMatchObject(OFF)
    expect(sent[1]!.body).toEqual({ channel: 'C1', ts: '1.1', text: TEXT })
    expect(sent[2]!.body).toMatchObject(OFF)
  })

  it('Slack: the operator notice', async () => {
    const { slackPayload } = await import('../../supabase/functions/_shared/operator-notify.ts')
    expect(slackPayload({ title: 'T', body: TEXT, level: 'info' } as never)).toMatchObject(OFF)
  })

  it('Discord: plain text only, since the switch would hide a card', async () => {
    const { sendDiscordNotification } = await import('../../supabase/functions/_shared/slack.ts')
    const sent = captureFetch()
    await sendDiscordNotification('https://discord.com/api/webhooks/1/x', TEXT)
    await sendDiscordNotification('https://discord.com/api/webhooks/1/x', TEXT, { title: 'Card' })
    expect(sent[0]!.body.flags).toBe(4)
    expect(sent[1]!.body).not.toHaveProperty('flags')
    expect(sent[1]!.body.embeds).toHaveLength(1)
  })

  it('Discord: the triage channel, by webhook and by relay', async () => {
    const { postTriageNotice } = await import('../../supabase/functions/_shared/discord-triage.ts')
    const sent = captureFetch()
    process.env.MUSHI_DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/1/x'
    await postTriageNotice(`See ${ADDRESS}`)
    delete process.env.MUSHI_DISCORD_WEBHOOK_URL
    process.env.MUSHI_TRIAGE_RELAY_URL = 'https://relay.example/x'
    process.env.MUSHI_TRIAGE_RELAY_TOKEN = 't'
    await postTriageNotice(`See ${ADDRESS} and <https://a.example/b>`)
    expect(sent[0]!.body.flags).toBe(4)
    expect(sent[1]!.body.content).toBe(`See <${ADDRESS}> and <https://a.example/b>`)
    await postTriageNotice('See <https://a.example/open now, HTTPS://A.EXAMPLE/B')
    expect(sent[2]!.body.content).toBe('See <https://a.example/open> now, <HTTPS://A.EXAMPLE/B>')
    await postTriageNotice(`${'x'.repeat(1_880)} ${ADDRESS} ${'https://a.example/b '.repeat(20)}`)
    const long = String(sent[3]!.body.content)
    expect(long.length).toBeLessThanOrEqual(2_000)
    expect(long.split(/<https?:\/\/[^\s<>]+>/).join('')).not.toContain('http')
  })
})

describe('Telegram messages show no link preview', () => {
  it('a new message and an edited one, not the other methods', async () => {
    const { telegramApi } = await import('../../supabase/functions/_shared/telegram.ts')
    const sent = captureFetch()
    await telegramApi('t', 'sendMessage', { chat_id: 1, text: TEXT })
    await telegramApi('t', 'editMessageText', { chat_id: 1, message_id: 2, text: TEXT })
    await telegramApi('t', 'getMe')
    expect(sent[0]!.body.link_preview_options).toEqual({ is_disabled: true })
    expect(sent[1]!.body.link_preview_options).toEqual({ is_disabled: true })
    expect(sent[2]!.body).toEqual({})
  })
})

/** Places whose text is built inside a request handler: the call is checked in the source. */
describe('text built inside a handler', () => {
  const read = (rel: string) => readFileSync(resolve(__dirname, '../../supabase/functions', rel), 'utf8')

  it.each([
    ['fix-worker/index.ts', /append: `### Added by a Mushi Mushi retry[^`]*\$\{textOnly\(fix\.summary\)\}/],
    ['test-gen-from-report/index.ts', /const body = reportTestPrBody\(\{ reportId, rationale: out\.rationale/],
    ['test-gen-from-story/index.ts', /body: storyTestPrBody\(\{ storyId, summary \}\)/],
    ['api/routes/recipe.ts', /textOnly\(x\.ch\.reason\)/],
    ['_shared/recipe-change.ts', /textOnly\(f\.reason\)/],
    ['api/routes/pipeline.ts', /Reason: \$\{textOnly\(/],
    ['_shared/ci-cost-fix-bundle.ts', /\*\* \$\{textOnly\(i\.summary\)\}/],
    ['_shared/integrations.ts', /description: withNotice\([^\n]* textOnly\(report\.description\)/],
    ['webhooks-linear-agent/index.ts', /textOnly\(sessionCtx\.issue\.title\)/],
  ])('%s', (rel, call) => {
    expect(read(rel)).toMatch(call)
  })

  it('every answer to a Slack button or command turns previews off', () => {
    const answers = ['slack-interactions/index.ts', 'api/routes/slack-events-core.ts', 'api/routes/ops.ts'].flatMap((rel) =>
      [...read(rel).matchAll(/body: JSON\.stringify\((?=[^\n]*(?:replace_original|\.\.\.body|body\)))[^\n]*/g)].map((m) => m[0]),
    )
    expect(answers.length).toBeGreaterThanOrEqual(8)
    for (const a of answers) expect(a).toContain('NO_LINK_PREVIEWS')
  })
})
