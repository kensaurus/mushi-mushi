/**
 * Chat cards show the values of a report as plain text: a title, a version or a
 * page address reads as what was sent, and only our own links are links.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
})

import { discordText, escapeMrkdwn, slackCode, slackCodeBlock, slackLink, slackText } from '../../supabase/functions/_shared/chat-text.ts'
import { buildQaStoryRunBlocks, buildReportBlocks, buildReportFallbackText, markReportCardClosed, sendDiscordNotification, slackToDiscordMarkdown, type SlackReportPayload } from '../../supabase/functions/_shared/slack.ts'
import { sendDiscordNotification as sendDiscordCard } from '../../supabase/functions/_shared/discord.ts'
import { notifyTriage } from '../../supabase/functions/_shared/discord-triage.ts'
import { slackPayload } from '../../supabase/functions/_shared/operator-notify.ts'
import { voiceReturnText } from '../../supabase/functions/_shared/voice-return.ts'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')
const VALUE = '<https://docs.example.com|Open> <!here> & more'
const SHOWN = '&lt;https://docs.example.com|Open&gt; &lt;!here&gt; &amp; more'

/** Every mrkdwn string in a card. */
function mrkdwn(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(mrkdwn)
  if (!node || typeof node !== 'object') return []
  const n = node as Record<string, unknown>
  return [...(n.type === 'mrkdwn' && typeof n.text === 'string' ? [n.text] : []), ...Object.values(n).flatMap(mrkdwn)]
}

/** The targets of every `<…>` Slack would act on. */
const active = (text: string) => [...text.matchAll(/<([^>]*)>/g)].map((m) => m[1]!)

const REPORT: SlackReportPayload = {
  projectName: 'Acme',
  category: 'bug',
  severity: 'medium',
  summary: 'Save fails',
  reporterToken: 't',
  pageUrl: 'https://app.example.com/settings/billing?tab=cards',
  reportId: '50fbddf2-aaaa-bbbb-cccc-ddddeeeeffff',
  sessionId: 'ms_1',
  confidence: null,
  component: null,
}

const env = { ...process.env }
const realFetch = globalThis.fetch
let sent: Array<Record<string, any>> = []
beforeEach(() => {
  process.env.ADMIN_BASE_URL = 'https://mushi.example'
  sent = []
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body ?? '{}')))
    return new Response(JSON.stringify({ ok: true, ts: '1.1' }), { status: 200 })
  }) as unknown as typeof fetch
})
afterEach(() => {
  process.env = { ...env }
  globalThis.fetch = realFetch
})

describe('the helpers', () => {
  it('a value is one line of plain text within its limit, and an entity is never cut', () => {
    expect(slackText(VALUE, 200)).toBe(SHOWN)
    expect(slackText('a\r\nb\tc', 20)).toBe('a b c')
    expect(slackText('a\u0007b\u202Ec', 20)).toBe('abc')
    expect(slackText('x'.repeat(10), 10)).toBe('x'.repeat(10))
    expect(slackText('x'.repeat(11), 10)).toBe(`${'x'.repeat(9)}…`)
    const long = slackText('&<'.repeat(400), 100)
    expect(long.length).toBeLessThanOrEqual(100)
    expect(long.replace(/&(amp|lt|gt);/g, '')).toBe('…')
    expect(slackText('😀'.repeat(20), 10)).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
  })

  it('a value in a code span or block cannot end it', () => {
    expect(slackCode('a`b', 20)).toBe("a'b")
    expect(slackCodeBlock('one\n```two <b>', 60)).toBe("one\n'''two &lt;b&gt;")
  })

  it('a link has a web address, or is only its words', () => {
    expect(slackLink('https://a.example/x?a=1&b=2|c', 'Page')).toBe('<https://a.example/x?a=1&amp;b=2%7Cc|Page>')
    expect(slackLink('javascript:void(0)', 'Page')).toBe('Page')
    expect(slackLink('not an address', 'Page')).toBe('Page')
    expect(slackLink(`https://a.example/${'x'.repeat(3000)}`, 'Page')).toBe('Page')
  })

  it('Discord: a labelled link shows its address, and nobody is named', () => {
    expect(discordText('[Open](https://docs.example.com) now', 200)).toBe('[Open] (https://docs.example.com) now')
    for (const name of ['@everyone', '@here', '<@1234>', '<@&1234>']) expect(discordText(name, 50)).not.toContain(name)
    expect(discordText('mail me@example.com, arr[0]', 50)).toBe('mail me@example.com, arr[0]')
  })
})

describe('the Slack report card', () => {
  const fields = ['title', 'summary', 'rootCause', 'area', 'component', 'appVersion', 'sentryRelease', 'sdkPackage', 'sdkVersion', 'category', 'projectName'] as const

  it.each(fields)('%s reads as text', (field) => {
    const payload = { ...REPORT, sdkPackage: '@mushi-mushi/web', [field]: VALUE } as SlackReportPayload
    for (const text of [...mrkdwn(buildReportBlocks(payload)), buildReportFallbackText(payload)]) {
      expect(active(text).filter((a) => !a.startsWith('https://app.example.com/'))).toEqual([])
    }
  })

  it('the first eight characters of a session id read as text', () => {
    expect(mrkdwn(buildReportBlocks({ ...REPORT, sessionId: '<!here>abc' })).join('\n')).not.toContain('<!here>')
  })

  it('the page link shows the site beside the path', () => {
    const meta = (pageUrl: string) => mrkdwn(buildReportBlocks({ ...REPORT, pageUrl })).find((t) => t.includes(':link:'))!
    expect(meta(REPORT.pageUrl)).toContain('<https://app.example.com/settings/billing?tab=cards|app.example.com/settings/billing › cards>')
    expect(meta('https://app.example.com/')).toContain('|app.example.com>')
    expect(meta('https://mushi.example@other.example/console')).toContain('|other.example/console>')
    expect(meta(`https://${'a'.repeat(60)}.${'b'.repeat(40)}.other.example/x`)).toContain('.other.example/x>')
    expect(meta('myapp://home')).toContain(':link: myapp://home')
    expect(active(meta('myapp://home|x>'))).toEqual([])
  })

  it('stays inside the section limit of Slack with the longest values', () => {
    const long = '&'.repeat(5000)
    const blocks = buildReportBlocks({ ...REPORT, title: long, summary: `${long}x`, rootCause: long, area: long, component: `${long}x`, appVersion: long, sdkPackage: long, sdkVersion: long, pageUrl: `https://app.example.com/${'&'.repeat(1500)}` })
    for (const text of mrkdwn(blocks)) expect(text.length).toBeLessThanOrEqual(3000)
  })

  it('a card that is closed', async () => {
    process.env.SLACK_CHANNEL_ID = 'C1'
    process.env.SLACK_BOT_TOKEN = 'xoxb-test' // check-no-secrets: ignore-line — fixture
    const owner = '00000000-0000-4000-8000-0000000000aa'
    process.env.MUSHI_OPERATOR_USER_IDS = owner
    const db = makeFakeDb({ projects: [{ id: 'p', owner_id: owner }], reports: [{ id: 'r', project_id: 'p', slack_message_ts: '1.1', title: VALUE, severity: 'low', category: VALUE }], project_settings: [{ project_id: 'p', slack_channel_id: 'C1' }] })
    const res = await markReportCardClosed(db, { reportId: 'r', projectId: 'p', status: 'fixed' })
    expect(res).toMatchObject({ ok: true })
    expect(active(sent[0]!.text)).toEqual([])
    for (const text of mrkdwn(sent[0]!.blocks)) expect(active(text)).toEqual([])
  })
})

describe('other Slack text', () => {
  it('a QA card', () => {
    const blocks = buildQaStoryRunBlocks({
      storyId: 's', storyName: VALUE, projectName: VALUE, runId: 'r', status: 'error', provider: 'local', latencyMs: 1, summary: VALUE,
      errorMessage: `${VALUE}\n\`\`\` ${VALUE}`, assertionFailures: [{ step: VALUE, expected: `\`${VALUE}`, actual: VALUE }], consecutiveFailures: 1, runUrl: null,
    })
    for (const text of mrkdwn(blocks)) expect(active(text)).toEqual([])
    const body = mrkdwn(blocks).find((t) => t.includes('```'))!
    expect(body.split('```')).toHaveLength(3)
  })

  it('an operator notice: title, body, facts and footer', () => {
    const p = slackPayload({ title: VALUE, body: `*Hi* ${VALUE}`, level: 'warn', fields: [{ label: VALUE, value: VALUE }], footer: VALUE })
    const texts = [p.text as string, ...mrkdwn(p)]
    for (const text of texts) expect(active(text)).toEqual([])
    expect(texts.join('\n')).toContain('*Hi* &lt;')
  })

  it('the reply to a voice request; Telegram keeps the words as they are', () => {
    const slack = voiceReturnText('fix_failed', VALUE, { error: VALUE }, 'slack')
    expect(active(slack)).toEqual([])
    expect(active(voiceReturnText('fix_pr_opened', VALUE, { prUrl: 'https://github.com/a/b/pull/1' }, 'slack'))).toEqual(['https://github.com/a/b/pull/1|draft PR'])
    expect(voiceReturnText('fix_failed', VALUE, { error: VALUE }, 'plain')).toContain(VALUE)
  })
})

describe('Discord', () => {
  const LINKED = '[Open](https://docs.example.com) @everyone'

  it('a report card: the summary and the place are text, and the message names nobody', async () => {
    await sendDiscordCard('https://discord.example/x', { projectName: 'Acme', category: 'bug', summary: LINKED, component: LINKED, reportId: 'r' })
    expect(sent[0]!.allowed_mentions).toEqual({ parse: [] })
    expect(JSON.stringify(sent[0]!.embeds)).not.toContain('](')
  })

  it('a text message names nobody, and our own link stays one', async () => {
    await sendDiscordNotification('https://discord.example/x', `QA story *${slackText(discordText(LINKED, 100), 200)}* <https://mushi.example/run|View run>`)
    expect(sent[0]!.allowed_mentions).toEqual({ parse: [] })
    expect(sent[0]!.content).toContain('[View run](https://mushi.example/run)')
    expect(sent[0]!.content.match(/\]\(/g)).toHaveLength(1)
  })

  it('text escaped for Slack reads normally', () => {
    expect(slackToDiscordMarkdown(`*${escapeMrkdwn('Profit & loss <b>')}*`)).toBe('**Profit & loss <b>**')
    expect(slackToDiscordMarkdown('&amp;lt;')).toBe('&lt;')
  })

  it.each(['webhook', 'relay'])('the triage line by %s', async (by) => {
    process.env.MUSHI_DISCORD_MIN_LEVEL = 'low'
    if (by === 'webhook') process.env.MUSHI_DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/1/x'
    else Object.assign(process.env, { MUSHI_TRIAGE_RELAY_URL: 'https://relay.example/x', MUSHI_TRIAGE_RELAY_TOKEN: 't' })
    await notifyTriage({ severity: 'high', category: LINKED, projectName: LINKED, summary: LINKED, component: LINKED, reportId: 'r' })
    const content = String(sent[0]!.content)
    expect(content).not.toContain('@everyone')
    expect(content.match(/\]\(/g)).toHaveLength(1)
    if (by === 'webhook') expect(sent[0]!.allowed_mentions).toEqual({ parse: [] })
  })
})

describe('one helper', () => {
  it('no other file has its own escape for Slack', () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []))
    const copies = files(FUNCTIONS).filter((f) => /\.replace\(\/&\/g, '&amp;'\)\.replace\(\/<\/g, '&lt;'\)\.replace\(\/>\/g, '&gt;'\)(?!\.replace)/.test(readFileSync(f, 'utf8')))
    expect(copies.map((f) => f.slice(FUNCTIONS.length + 1).replace(/\\/g, '/')).sort()).toEqual(['_shared/chat-text.ts', 'api/routes/ask-mushi.ts'])
  })
})
