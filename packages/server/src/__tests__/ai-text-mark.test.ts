/**
 * FILE: ai-text-mark.test.ts
 * PURPOSE: AI-written text Mushi sends to a person carries a visible line and
 *          a machine-readable marker on every channel (EU AI Act Art. 50(2)),
 *          templated messages carry neither, and the voice inbox says an AI
 *          answers (Art. 50(1)). A ratchet over the edge functions makes a new
 *          place that sends to a person either mark its AI text or say why it
 *          has none.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  AI_HEADER,
  AI_INTERACTION_LINE,
  AI_MARKDOWN_MARKER,
  AI_MARK_ID,
  AI_PART,
  aiNotice,
  hasAiNotice,
  slackAiMetadata,
  slackTextAiBlocks,
  stripPlainAiNotice,
  withAiInteractionLine,
  withHtmlAiNotice,
  withMarkdownAiNotice,
  withPlainAiNotice,
  withSlackAiBlock,
} from '../../supabase/functions/_shared/ai-text-mark.ts'

type Sent = { url: string; body: Record<string, unknown>; headers: Record<string, string> }
const realFetch = globalThis.fetch
const envBackup = { ...process.env }

/** Record every outbound request; answer like Slack / Resend / a webhook would. */
function captureFetch(reply: (b: Record<string, unknown>) => Record<string, unknown> = () => ({ ok: true, ts: '1.1' })): Sent[] {
  const sent: Sent[] = []
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    sent.push({ url: String(url), body, headers: (init?.headers ?? {}) as Record<string, string> })
    return new Response(JSON.stringify(reply(body)), { status: 200 })
  }) as unknown as typeof fetch
  return sent
}

beforeAll(() => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
})

afterEach(() => {
  globalThis.fetch = realFetch
  process.env = { ...envBackup }
})

const hasBlock = (blocks: unknown) => Array.isArray(blocks) && blocks.some((b) => (b as { block_id?: string }).block_id === AI_MARK_ID)

describe('the line and the markers', () => {
  it('names what the AI wrote, in one fixed form', () => {
    expect(aiNotice(AI_PART.summary)).toBe("AI-generated: Mushi Mushi's AI wrote the report summary.")
    expect(hasAiNotice(aiNotice(AI_PART.digest))).toBe(true)
    expect(hasAiNotice('Fix merged.')).toBe(false)
  })

  it('adds each mark once', () => {
    const plain = withPlainAiNotice('Weekly digest', AI_PART.digest)
    expect(plain).toBe(`Weekly digest\n\n${aiNotice(AI_PART.digest)}`)
    expect(withPlainAiNotice(plain, AI_PART.digest)).toBe(plain)

    const md = withMarkdownAiNotice('### Review', AI_PART.review)
    expect(md.endsWith(AI_MARKDOWN_MARKER)).toBe(true)
    expect(md).toContain(`<sub>${aiNotice(AI_PART.review)}</sub>`)
    expect(withMarkdownAiNotice(md, AI_PART.review)).toBe(md)

    const html = withHtmlAiNotice('<html><body><p>Hi</p></body></html>', AI_PART.title)
    expect(html).toMatch(/<p data-ai-generated="mushi-ai-generated"[^>]*>AI-generated: Mushi Mushi&#39;s AI wrote the report title\.<\/p><\/body>/)
    expect(withHtmlAiNotice(html, AI_PART.title)).toBe(html)

    const once = withAiInteractionLine('Filed report.')
    expect(once.startsWith(`${AI_INTERACTION_LINE}\n\n`)).toBe(true)
    expect(withAiInteractionLine(once)).toBe(once)

    const blocks = withSlackAiBlock([{ type: 'section' }], AI_PART.summary)
    expect(blocks).toHaveLength(2)
    expect(withSlackAiBlock(blocks, AI_PART.summary)).toHaveLength(2)
  })

  it('turns Slack text into sections of at most 3,000 characters plus the marked block, moving a plain line into it', () => {
    const text = `${'x'.repeat(3100)}\n\n${aiNotice(AI_PART.digest)}`
    const blocks = slackTextAiBlocks(text, AI_PART.digest) as Array<{ type: string; block_id?: string; text?: { text: string } }>
    expect(blocks.map((b) => b.type)).toEqual(['section', 'section', 'context'])
    expect(blocks[0].text!.text).toHaveLength(3000)
    expect(JSON.stringify(blocks.slice(0, 2))).not.toContain('AI-generated:')
    expect(blocks[2].block_id).toBe(AI_MARK_ID)
    expect(stripPlainAiNotice(`a\n\n${aiNotice(AI_PART.summary)}`)).toBe('a')
    expect(slackAiMetadata(AI_PART.summary)).toEqual({ event_type: 'mushi_ai_generated', event_payload: { generator: 'mushi-mushi', part: 'the report summary', version: 1 } })
  })
})

describe('Slack', () => {
  const card = {
    projectName: 'demo',
    category: 'bug',
    severity: 'high',
    summary: 'Checkout button does nothing',
    reporterToken: 'reporter-hash',
    pageUrl: 'https://example.test/checkout',
    reportId: '00000000-0000-4000-8000-000000000001',
  }

  it('marks the report card, and only when a model wrote its summary', async () => {
    const slack = await import('../../supabase/functions/_shared/slack.ts')
    expect(hasBlock(slack.buildReportBlocks(card))).toBe(true)
    expect(hasBlock(slack.buildReportBlocks({ ...card, aiWritten: false }))).toBe(false)
  })

  it('the bot path sends the block and message metadata; a workspace that refuses metadata still gets the message', async () => {
    process.env.SLACK_BOT_TOKEN = 'xoxb-test' // check-no-secrets: ignore-line — fixture
    const slack = await import('../../supabase/functions/_shared/slack.ts')
    let sent = captureFetch()
    await slack.sendReportNotification(card, { channelId: 'C1' })
    expect(sent).toHaveLength(1)
    expect(hasBlock(sent[0].body.blocks)).toBe(true)
    expect(sent[0].body.metadata).toEqual(slackAiMetadata(AI_PART.summary))

    let calls = 0
    sent = captureFetch(() => (++calls === 1 ? { ok: false, error: 'invalid_metadata_format' } : { ok: true, ts: '2.2' }))
    const res = await slack.sendBotMessage({ channel: 'C2', text: 'Weekly digest', ai: AI_PART.digest })
    expect(res).toEqual({ ok: true, ts: '2.2' })
    expect(sent).toHaveLength(2)
    expect(sent[1].body).not.toHaveProperty('metadata')
    expect(hasBlock(sent[1].body.blocks)).toBe(true)
  })

  it('a templated bot or webhook message carries no mark', async () => {
    process.env.SLACK_BOT_TOKEN = 'xoxb-test' // check-no-secrets: ignore-line — fixture
    const slack = await import('../../supabase/functions/_shared/slack.ts')
    const sent = captureFetch()
    await slack.sendBotMessage({ channel: 'C1', text: 'PDCA run finished' })
    await slack.sendSlackText('https://hooks.slack.com/services/T/B/x', 'Classification drift alert')
    expect(sent.map((s) => s.body.blocks)).toEqual([undefined, undefined])
    expect(sent.map((s) => s.body.metadata)).toEqual([undefined, undefined])
  })

  it('a webhook message with AI text carries the marked block', async () => {
    const slack = await import('../../supabase/functions/_shared/slack.ts')
    const sent = captureFetch()
    await slack.sendSlackNotification('https://hooks.slack.com/services/T/B/x', { text: 'Weekly Bug Intelligence', ai: AI_PART.digest })
    await slack.sendSlackText('https://hooks.slack.com/services/T/B/x', 'Fix merged for "Checkout button does nothing"', AI_PART.summary)
    expect(sent.every((s) => hasBlock(s.body.blocks))).toBe(true)
  })
})

describe('Discord and Teams', () => {
  it('add a structured AI-generated field only when asked', async () => {
    const { sendDiscordNotification } = await import('../../supabase/functions/_shared/discord.ts')
    const { sendTeamsNotification, sendTeamsText } = await import('../../supabase/functions/_shared/teams.ts')
    const sent = captureFetch(() => ({}))
    const base = { projectName: 'demo', category: 'bug', summary: 'Checkout button does nothing', reportId: 'r1' }
    await sendDiscordNotification('https://discord.com/api/webhooks/1/x', { ...base, ai: AI_PART.summary })
    await sendDiscordNotification('https://discord.com/api/webhooks/1/x', base)
    await sendTeamsNotification('https://example.webhook.office.com/x', { ...base, ai: AI_PART.summary })
    await sendTeamsText('https://example.webhook.office.com/x', 'Digest', 'body', AI_PART.digest)
    await sendTeamsText('https://example.webhook.office.com/x', 'Digest', 'body')
    const json = sent.map((s) => JSON.stringify(s.body))
    expect(json[0]).toContain('"name":"AI-generated"')
    expect(json[1]).not.toContain('AI-generated')
    expect(json[2]).toContain('"name":"AI-generated"')
    expect(json[3]).toContain('"name":"AI-generated"')
    expect(json[4]).not.toContain('AI-generated')
  })

  it('the second Discord helper (slack.ts) marks an embed with a field and plain text with the line', async () => {
    const slack = await import('../../supabase/functions/_shared/slack.ts')
    const sent = captureFetch(() => ({}))
    await slack.sendDiscordNotification('https://discord.com/api/webhooks/1/x', 'body', { title: 't', ai: AI_PART.summary })
    await slack.sendDiscordNotification('https://discord.com/api/webhooks/1/x', 'body', { ai: AI_PART.summary })
    expect(JSON.stringify(sent[0].body)).toContain('"name":"AI-generated"')
    expect(sent[1].body.content).toBe(`body\n\n${aiNotice(AI_PART.summary)}`)
  })
})

describe('email', () => {
  it('adds the header and the line for AI text, and nothing to a templated mail', async () => {
    process.env.RESEND_API_KEY = 're_test' // check-no-secrets: ignore-line — fixture
    process.env.RESEND_FROM_EMAIL = 'Mushi <noreply@example.test>'
    const { sendTransactionalEmail } = await import('../../supabase/functions/_shared/email.ts')
    const sent = captureFetch(() => ({ id: 'e1' }))
    await sendTransactionalEmail({ to: 'a@example.test', subject: 's', text: 'Your report: "x"', html: '<body>x</body>', ai: AI_PART.title, headers: { 'List-Unsubscribe': '<u>' } })
    await sendTransactionalEmail({ to: 'a@example.test', subject: 'Invite', text: 'Join the team' })
    const [ai, plain] = sent.map((s) => s.body as { text: string; html?: string; headers?: Record<string, string> })
    expect(ai.headers).toEqual({ 'List-Unsubscribe': '<u>', [AI_HEADER]: 'v1; part="the report title"' })
    expect(ai.text.endsWith(aiNotice(AI_PART.title))).toBe(true)
    expect(ai.html).toContain('data-ai-generated')
    expect(plain.headers).toBeUndefined()
    expect(plain.text).toBe('Join the team')
  })

  it('reporter mails put the line under a title the classifier wrote, and not under the reporter\'s own words', async () => {
    const { buildReporterUpdateEmail, buildReporterDigestEmail } = await import('../../supabase/functions/_shared/reporter-email.ts')
    const links = { unsubscribeUrl: 'https://u', unsubscribePageUrl: 'https://p' }
    const ai = buildReporterUpdateEmail({ type: 'fixed', appName: 'Demo', reportTitle: 'Checkout button does nothing', reportTitleByAi: true, message: 'Fixed.', ...links })
    expect(ai.text).toContain(`Your report: "Checkout button does nothing"\n${aiNotice(AI_PART.title)}\n`)
    const own = buildReporterUpdateEmail({ type: 'fixed', appName: 'Demo', reportTitle: 'the button is broken', reportTitleByAi: false, message: 'Fixed.', ...links })
    expect(hasAiNotice(own.text)).toBe(false)
    const digest = buildReporterDigestEmail({ appName: 'Demo', items: [{ reportTitle: 'a', reportTitleByAi: true, message: 'm' }], ...links })
    expect(digest.text).toContain(aiNotice(AI_PART.titles))
    expect(hasAiNotice(buildReporterDigestEmail({ appName: 'Demo', items: [{ reportTitle: 'a', message: 'm' }], ...links }).text)).toBe(false)
  })

  it('a reporter title counts as AI-written only when it came from the summary or the title', async () => {
    const { reporterTitleByAi } = await import('../../supabase/functions/_shared/reporter-copy.ts')
    expect(reporterTitleByAi({ summary: 'Login fails', title: null })).toBe(true)
    expect(reporterTitleByAi({ summary: '  ', title: null })).toBe(false)
  })

  it('a reporter sees their own words, not the technical summary', async () => {
    const { reporterTitle, reporterTitleByAi } = await import('../../supabase/functions/_shared/reporter-copy.ts')
    const diagnosis = { title: 'Slow restore', summary: 'Query-cache restoration takes 11.2 seconds' }
    const own = { ...diagnosis, description: '\nเปิดแอปแล้วรอนานมาก\nทุกเช้าเลย' }
    expect(reporterTitle(own)).toBe('เปิดแอปแล้วรอนานมาก')
    expect(reporterTitleByAi(own)).toBe(false)
    expect(reporterTitle({ ...diagnosis, description: 'x'.repeat(200) })).toHaveLength(120)
    // Filed by code, or nothing written: the summary, marked as AI-written.
    for (const description of ['ReferenceError: x is not defined', 'Cloud API failure: 500', '[feedback-pulse] vote: down', '  ', null]) {
      expect(reporterTitle({ ...diagnosis, description })).toBe(diagnosis.summary)
      expect(reporterTitleByAi({ ...diagnosis, description })).toBe(true)
    }
  })

  it("a Sentry-filed report: the classifier summary is AI-written, Sentry's own line is not", async () => {
    const { reporterTitle, reporterTitleByAi } = await import('../../supabase/functions/_shared/reporter-copy.ts')
    // As sentry-ingest files it: no title or summary, Sentry's issue title in the description.
    const filed = { title: null, summary: null, description: 'TypeError: x is undefined in app/main (captured by Sentry — no user description)' }
    expect(reporterTitle(filed)).toBe('TypeError: x is undefined in app/main (captured by Sentry — no user description)')
    expect(reporterTitleByAi(filed)).toBe(false)
    // After Stage 1/2 the title shown is the classifier's, so it is marked.
    const classified = { ...filed, summary: 'Main view crashes on an undefined value', title: 'App crashes on load' }
    expect(reporterTitle(classified)).toBe('Main view crashes on an undefined value')
    expect(reporterTitleByAi(classified)).toBe(true)
  })
})

describe('GitHub review comment', () => {
  it('carries the line and the marker, with the upsert marker still last', async () => {
    const { formatReviewComment, normalizeReview, REVIEW_COMMENT_MARKER } = await import('../../supabase/functions/_shared/fix-review.ts')
    const review = normalizeReview(
      { findings: [], removes_behavior: [], scope_creep: false, needs_human_decision: null, fixes_report: true, risk: 'low', summary: 'Guards the null user.', verdict: 'merge' },
      { ciFailed: false, diffTruncated: false },
    )
    const body = formatReviewComment(review, { model: 'm', headSha: null, diff: { shownFiles: 1, totalFiles: 1, truncated: false }, reportUrl: null })
    expect(body).toContain(`<sub>${aiNotice(AI_PART.review)}</sub>\n${AI_MARKDOWN_MARKER}\n${REVIEW_COMMENT_MARKER}`)
    expect(body.endsWith(REVIEW_COMMENT_MARKER)).toBe(true)
  })
})

/**
 * Files that send to a person (Slack, Discord, Teams, email, Telegram, push,
 * Sentry or GitHub comments) without importing ai-text-mark.ts. Each needs a
 * reason: the text is a template with no model-written part, or another
 * module already marked it. Every other such file must import ai-text-mark.ts.
 */
const NO_AI_TEXT: Record<string, string> = {
  // R4-2: the new-passkey alert email is a fixed template (the factor's kind and name, the confirm link).
  'api/routes/person-proof.ts': 'template; the new-passkey alert has no AI text',
  // Transports: callers pass the mark.
  '_shared/github-pr.ts': 'transport; callers pass the body',
  '_shared/ops-slack.ts': 'transport; ops events are templates',
  '_shared/sentry-api.ts': 'transport; callers pass the comment',
  '_shared/telegram.ts': 'transport; callers pass the text',
  '_shared/web-push.ts': 'transport; payload.aiGenerated carries the marker',
  // Templates: no model-written text.
  '_shared/fix-close.ts': 'Close PR (opt-in) posts "Closed from Mushi Mushi without merging. Reason: ..." with the reason a person typed (closeCommentBody)',
  '_shared/fix-supersede.ts': 'a fixed "superseded by #n" comment',
  '_shared/legal-hold-finish.ts': 'a fixed notice that a legal hold ended: a count, a date and a link (holdEndedText)',
  '_shared/operator-digest-delivery.ts': 'the operator digest is counts and links, no model text',
  '_shared/ops-events.ts': 'ops events (payments, releases, alerts) are templates',
  '_shared/reporter-optin.ts': 'the double opt-in mail is a template',
  '_shared/reporter-reply-signals.ts': "a push quoting the reporter's own reply",
  '_shared/safety-notify.ts': 'safety stop and drift notices are templates (safety-sweep.ts; stop messages are built in SQL from counts)',
  '_shared/sentry-import.ts': 'a fixed "archived: platform outage" comment',
  '_shared/sentry-resolve-back.ts': 'fixed "resolved / archived by Mushi" comments',
  'api/helpers.ts': 'the "classification paused" notice is a template',
  'api/routes/fix-together.ts': 'Ask for changes leaves a fixed "closed to redo with your changes" comment (REDO_PR_COMMENT)',
  'api/routes/ops.ts': 'the "Mushi can post here" test message',
  'api/routes/organizations.ts': 'the team invite mail is a template',
  'api/routes/account-close.ts': 'the account-closed confirmation is a template',
  'api/routes/push.ts': 'the test notification is a template',
  'api/routes/settings-research.ts': 'integration test messages are templates',
  'fix-worker/index.ts': 'the cross-repo coordination comment is a template (its PRs use ai-disclosure.ts)',
  'judge-batch/index.ts': 'the drift alert is numbers in a template',
  'lifecycle-emails/index.ts': 'lifecycle mails are templates',
  'merge-queue/index.ts': 'train and "Decide for me" comments are templates (its PRs use ai-disclosure.ts)',
  'pdca-runner/index.ts': 'the run-finished notice is numbers in a template',
  'qa-story-runner/index.ts': 'QA run summaries are written by the runner, not a model',
  'slack-interactions/index.ts': 'button outcomes are templates; the card keeps its marked block through chat.update',
  'usage-alerts/index.ts': 'usage and budget alerts are templates',
  // Marked elsewhere.
  'agent-pr-review/index.ts': "posts fix-review.ts formatReviewComment's body, which carries the mark",
  'telegram-webhook/index.ts': 'sends the replies telegram-webhook/handler.ts builds, which carry the marks',
}

const FUNCTIONS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'supabase', 'functions')

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) {
      if (name !== 'node_modules' && name !== '__tests__') out.push(...sourceFiles(p))
    } else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) out.push(p)
  }
  return out
}

const SENDS_TO_A_PERSON =
  /\b(?:sendBotMessage|sendSlackText|sendSlackNotification|sendReportNotification|postSlackWebhook|sendDiscordNotification|sendTeamsNotification|sendTeamsText|sendTransactionalEmail|sendTelegramMessage|sendWebPushToUser|sendWebPushToSubscription|commentOnSentryIssue|commentOnPullRequest|postTriageNotice)\(|\/issues\/\$\{[^}]+\}\/comments[`'"]/
const IMPORTS_MARK = /from '(?:\.\.\/)*(?:_shared\/|\.\/)ai-text-mark\.ts'/

describe('every place that sends AI text to a person marks it', () => {
  const files = sourceFiles(FUNCTIONS).map((p) => ({ rel: relative(FUNCTIONS, p).split('\\').join('/'), text: readFileSync(p, 'utf8') }))
  const senders = files.filter((f) => SENDS_TO_A_PERSON.test(f.text.replace(/^\s*(?:\/\/|\*).*$/gm, '')))

  it('finds the senders it knows', () => {
    const names = senders.map((f) => f.rel)
    for (const known of ['classify-report/index.ts', 'fast-filter/index.ts', '_shared/team-notify.ts', 'intelligence-report/index.ts', '_shared/voice-return.ts', '_shared/notifications.ts', 'agent-pr-review/index.ts']) {
      expect(names).toContain(known)
    }
  })

  it('each one imports ai-text-mark.ts or is listed with a reason', () => {
    const missing = senders.filter((f) => !NO_AI_TEXT[f.rel] && !IMPORTS_MARK.test(f.text)).map((f) => f.rel)
    expect(missing).toEqual([])
  })

  it('the list names only files that still exist, still send, and still do not mark', () => {
    for (const rel of Object.keys(NO_AI_TEXT)) {
      const f = files.find((x) => x.rel === rel)
      expect(f, rel).toBeTruthy()
      expect(SENDS_TO_A_PERSON.test(f!.text), rel).toBe(true)
      expect(IMPORTS_MARK.test(f!.text), `${rel} marks now; drop it from the list`).toBe(false)
    }
  })

  it('each AI-text call site passes the part it marks', () => {
    const text = (rel: string) => files.find((f) => f.rel === rel)!.text
    // Reporter mail: the title line and header only when the classifier wrote the title.
    expect(text('_shared/notifications.ts')).toContain('ai: titleByAi ? AI_PART.title : undefined,')
    expect(text('_shared/notifications.ts')).toContain('reportTitleByAi: titleByAi')
    expect(text('_shared/reporter-digest.ts')).toContain('ai: mine.some((r) => titlesByAi.has(r.report_id)) ? AI_PART.titles : undefined,')
    expect(text('intelligence-report/index.ts')).toContain('ai: AI_PART.digest,')
    // Team notifications carry the summary, so every channel gets the part.
    const team = text('_shared/team-notify.ts')
    expect(team).toContain('const ai = r?.summary?.trim() ? AI_PART.summary : undefined')
    expect(team.match(/sendSlackText\([^)]*, ai\)/g)?.length).toBe(2)
    expect(team.match(/^\s+ai,$/gm)?.length).toBe(3)
    // Voice follow-ups: Slack block, Telegram line, push line and data flag.
    const voice = text('_shared/voice-return.ts')
    expect(voice).toContain('const ai = session.summary ? AI_PART.summary : undefined')
    expect(voice).toContain('body: opening(ai ? withPlainAiNotice(summary, ai) : summary),')
    expect(voice).toContain('aiGenerated: Boolean(ai),')
    expect(voice).toMatch(/sendTelegramMessage\([^\n]*ai \? withPlainAiNotice\(/)
    // The SDK assistant answer: header and field.
    const assistant = text('api/routes/sdk-assistant.ts')
    expect(assistant).toContain('c.header(AI_HEADER, aiHeaderValue(AI_PART.answer))')
    expect(assistant).toContain('data: { ...reply, threadId, ai_generated: true, model: usedModel }')
    expect(text('api/routes/reporter-inbox.ts')).toContain('title_ai_generated: reporterTitleByAi(own)')
  })

  it('the report notifications pass the mark to Discord and Teams', () => {
    for (const rel of ['classify-report/index.ts', 'fast-filter/index.ts']) {
      const text = files.find((f) => f.rel === rel)!.text
      expect(text.match(/ai: (?:usedHeuristic \? undefined : )?AI_PART\.summary/g)?.length, rel).toBe(2)
    }
  })
})
