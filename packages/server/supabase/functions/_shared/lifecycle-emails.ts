/**
 * FILE: packages/server/supabase/functions/_shared/lifecycle-emails.ts
 * PURPOSE: Pure policy + copy for the four lifecycle emails
 *          (docs/plan-gtm.md → Workstream B §3). No Deno / DB imports so the
 *          windows, exits and templates are unit-testable with plain
 *          `deno test` (api/routes/lifecycle-emails.test.ts).
 *
 * | key            | window after email_confirmed_at | condition                          | exit                 |
 * |----------------|----------------------------------|------------------------------------|----------------------|
 * | day0_welcome   | ≤ 2 h                            | —                                  | —                    |
 * | day2_nudge     | 44–72 h                          | 0 real reports                     | any real report      |
 * | day7_stalled   | 7–8 d                            | 0 real reports                     | any real report      |
 * | day7_activated | 7–8 d                            | ≥ 1 real report, no mcp_setup_done | mcp_setup_done       |
 *
 * "Real report" excludes metadata.source admin_test_report /
 * mushi-marketing-seed — the same predicate as first_report_received.
 * Opted-out users, operators, synthetic test accounts and tester-only accounts
 * are excluded before this policy runs.
 *
 * Voice: docs/marketing/VOICE.md, sober register. Plain text first; the HTML
 * is the same words with links. No mascot in subject lines, no pixels.
 *
 * Layout: the KENSAURUS email kit (`renderMail`, yen-yen ADR 0100), vendored
 * at ./kensaurus-spine/mail.ts, as kind `marketing`: the signed one-click
 * unsubscribe URL becomes the visible opt-out link and the RFC 8058 header
 * pair, the legal sender footer is fixed, and a "More from KENSAURUS" row
 * links the other apps. The only images are those apps' own kensaur.us PNG
 * icons; nothing is a tracking pixel.
 */
import { isActivationCandidate, type ActivationCandidateRow } from './activation.ts'
import { renderMail, type MailBlock } from './kensaurus-spine/mail.ts'

export const LIFECYCLE_EMAIL_KEYS = ['day0_welcome', 'day2_nudge', 'day7_stalled', 'day7_activated'] as const
export type LifecycleEmailKey = (typeof LIFECYCLE_EMAIL_KEYS)[number]

const HOUR_MS = 60 * 60 * 1000

/** A report row as the lifecycle tick reads it: the funnel's candidate fields plus its project. */
export interface LifecycleReportRow extends ActivationCandidateRow {
  project_id: string
}

/**
 * Real reports per project owner, by the funnel's own rule (activation.ts
 * isActivationCandidate): an end-user source, not a fixture or hand-filed
 * report, not from a local dev URL or a tool (`cli://wizard`). Before
 * 2026-12-06 this only dropped fixture sources, so a localhost test bug or
 * the CLI wizard's test report sent "day7_activated" to people who never
 * activated.
 */
export function realReportsByOwner(
  rows: readonly LifecycleReportRow[],
  ownerByProject: ReadonlyMap<string, string>,
): Map<string, number> {
  const out = new Map<string, number>()
  for (const r of rows) {
    const owner = ownerByProject.get(r.project_id)
    if (!owner || !isActivationCandidate(r)) continue
    out.set(owner, (out.get(owner) ?? 0) + 1)
  }
  return out
}

export interface LifecycleCandidate {
  /** auth.users.email_confirmed_at */
  confirmedAt: Date
  now: Date
  /** Reports on the user's owned projects that count as real (realReportsByOwner). */
  realReports: number
  /** setup_funnel_events mcp_setup_done exists for this user. */
  mcpSetupDone: boolean
  /** Keys already in lifecycle_email_sends for this user. */
  sent: ReadonlySet<string>
}

/**
 * Which email (if any) this user should get on this tick. At most one per
 * tick; the windows do not overlap so the order below is only a tie-break
 * for the two day-7 variants.
 */
export function decideLifecycleEmail(c: LifecycleCandidate): LifecycleEmailKey | null {
  const ageH = (c.now.getTime() - c.confirmedAt.getTime()) / HOUR_MS
  if (!Number.isFinite(ageH) || ageH < 0) return null

  if (ageH <= 2 && !c.sent.has('day0_welcome')) return 'day0_welcome'
  if (ageH >= 44 && ageH < 72 && c.realReports === 0 && !c.sent.has('day2_nudge')) return 'day2_nudge'
  if (ageH >= 168 && ageH < 192) {
    if (c.realReports === 0 && !c.sent.has('day7_stalled')) return 'day7_stalled'
    if (c.realReports >= 1 && !c.mcpSetupDone && !c.sent.has('day7_activated')) return 'day7_activated'
  }
  return null
}

/**
 * Every lifecycle email carries List-Unsubscribe and a visible link, the
 * day-0 welcome included (owner's GTM plan, 2026-10-28): it is a product
 * nudge, not a receipt. Kept as a function so a future account-service email
 * has one place to opt out.
 */
export function needsUnsubscribeLink(_key: LifecycleEmailKey): boolean {
  return true
}

/** Resend `Idempotency-Key` for one lifecycle email to one user (Resend keeps keys 24 h). */
export function lifecycleIdempotencyKey(userId: string, key: LifecycleEmailKey): string {
  return `lifecycle/${userId.toLowerCase()}/${key}`
}

/** The failure half of _shared/email.ts SendEmailResult. */
export interface LifecycleSendFailure {
  ok: false
  reason: string
  error: string
}

/**
 * Whether a failed send may give its lifecycle_email_sends claim back so a
 * later tick retries it. Not on Resend's 409: the same Idempotency-Key was
 * used while the first request was still running (or with another body), so
 * the email may already be out. A timeout is retried: the retry carries the
 * same Idempotency-Key, and Resend answers it with the first send's result
 * instead of sending again.
 */
export function shouldReleaseClaim(result: LifecycleSendFailure): boolean {
  return !(result.reason === 'http_error' && /^Resend 409\b/.test(result.error))
}

/**
 * A Mushi Bounties tester who builds nothing gets no builder emails: the
 * copy is about installing the SDK in their app. Same rule as the company
 * funnel's people set (signup_track 'tester', the older signup_intent
 * stamp, or a mushi_testers row, and no project owned).
 */
export function isTesterOnlyAccount(
  meta: Record<string, unknown> | null | undefined,
  ownsProject: boolean,
  isMarketplaceTester: boolean,
): boolean {
  if (ownsProject) return false
  return isMarketplaceTester || meta?.signup_track === 'tester' || meta?.signup_intent === 'tester'
}

export interface LifecycleEmailInput {
  key: LifecycleEmailKey
  /** Console base, e.g. https://mushi.kensaur.us (no trailing slash). */
  adminUrl: string
  /** Signed one-click link; required for every key. */
  unsubscribeUrl?: string | null
  /** Account creation date shown in the footer (YYYY-MM-DD). */
  signedUpOn?: string | null
}

export interface LifecycleEmailContent {
  subject: string
  text: string
  html: string
  headers: Record<string, string>
}

const INSTALL = 'npx mushi-mushi'
const CURSOR_SETUP = 'npx mushi-mushi setup --ide cursor'
const SNIPPET = [
  'npm install mushi-mushi',
  '',
  "import { Mushi } from 'mushi-mushi'",
  "Mushi.init({ projectId: '<your project id>', apiKey: '<your api key>' })",
].join('\n')

type Block =
  | { p: string }
  | { link: string; label?: string }
  | { pre: string }

/**
 * The kit's blocks: the first link is the button, any later one a line of
 * text with its URL. A command or snippet (`pre`) is the kit's monospace
 * code block, line breaks kept.
 */
function blocksToMail(blocks: Block[]): MailBlock[] {
  let buttoned = false
  return blocks.map((b, i): MailBlock => {
    if ('p' in b) return { type: 'paragraph', text: b.p }
    if ('pre' in b) return { type: 'code', mono: true, value: b.pre, id: `snippet-${i + 1}` }
    if (!buttoned) {
      buttoned = true
      return { type: 'button', label: b.label ?? b.link, url: b.link }
    }
    return { type: 'paragraph', text: `${b.label ?? b.link}: ${b.link}` }
  })
}

export function buildLifecycleEmail(input: LifecycleEmailInput): LifecycleEmailContent {
  // The Verify tab sends the test report; the console reads ?tab=, not ?action=
  // (OnboardingPage resolveTabParam), so the old link opened the wrong tab.
  const testReportUrl = `${input.adminUrl}/onboarding?tab=verify`
  const unsub = input.unsubscribeUrl ?? null
  if (needsUnsubscribeLink(input.key) && !unsub) {
    throw new Error(`buildLifecycleEmail: ${input.key} requires unsubscribeUrl`)
  }

  let subject: string
  let blocks: Block[]

  switch (input.key) {
    case 'day0_welcome':
      subject = 'Start with a test report'
      blocks = [
        { p: 'Hi,' },
        {
          p: 'I’m Kenji, and I make Mushi Mushi. Thanks for signing up. If you want to see what an answer looks like before you touch your app, send a test report:',
        },
        { link: testReportUrl, label: 'Send a test report' },
        {
          p: 'It is a made-up bug: a login button that does nothing in Safari on an iPad. The answer is written in advance too, so it is there in a few seconds. Reports from your own app get a real one.',
        },
        { p: 'When you want the button in your own app, run this in its folder. It signs you in and sets things up:' },
        { pre: INSTALL },
        { p: 'Would you rather do it by hand? This is the code:' },
        { pre: SNIPPET },
        { p: 'Both values are on the setup page, under Configure & install the SDK.' },
        { p: 'If you use Cursor, this lets it read the reports itself:' },
        { pre: CURSOR_SETUP },
        { p: 'If you get stuck, reply to this email. I read every reply.' },
        { p: 'Kenji, Mushi Mushi' },
      ]
      break
    case 'day2_nudge':
      subject = 'Did something get in the way?'
      blocks = [
        { p: 'Hi,' },
        {
          p: 'You signed up for Mushi Mushi two days ago, and no report from your app has come in yet. That’s fine. There is no hurry.',
        },
        { p: 'If you’d like to see an answer first, you can send a test report. Its answer is written in advance, so it takes a few seconds:' },
        { link: testReportUrl, label: 'Send a test report' },
        {
          p: 'If something got in the way, please tell me. Maybe there was a build error, or a step made no sense, or you’re not sure it fits your app. Reply to this email. I read every reply.',
        },
        { p: 'Kenji, Mushi Mushi' },
      ]
      break
    case 'day7_stalled':
      subject = 'One question about Mushi Mushi'
      blocks = [
        { p: 'Hi,' },
        {
          p: 'You signed up for Mushi Mushi a week ago, and no report from your app has come in since. No hard feelings. I’d just like to know why.',
        },
        { p: 'What got in the way?' },
        {
          p: 'One line is enough. “I didn’t get to it” helps me, and so does “I didn’t understand the install step”. If it’s something I can fix, I will.',
        },
        { p: 'Kenji, Mushi Mushi' },
      ]
      break
    case 'day7_activated':
      subject = 'Let Cursor read your bug reports'
      blocks = [
        { p: 'Hi,' },
        {
          p: 'Your app has sent its first report. You can read it in the console, and you can also let your editor read it.',
        },
        { p: 'This connects Cursor to Mushi Mushi. For Claude Code, write claude instead of cursor:' },
        { pre: CURSOR_SETUP },
        {
          p: 'Then ask your editor: “Get the latest Mushi Mushi report and fix it.” It reads what your user wrote and what probably broke, and suggests a change. Look at the change before you publish it.',
        },
        { p: 'If the command doesn’t work on your computer, reply and tell me what it said.' },
        { p: 'Kenji, Mushi Mushi' },
      ]
      break
  }

  if (!unsub) throw new Error(`buildLifecycleEmail: ${input.key} requires unsubscribeUrl`)
  const first = blocks.find((b): b is { p: string } => 'p' in b && b.p !== 'Hi,')
  const mail = renderMail({
    app: 'mushi-mushi',
    lang: 'en',
    kind: 'marketing',
    campaign: `lifecycle-${input.key}`,
    subject,
    preheader: first ? first.p : subject,
    unsubscribeUrl: unsub,
    blocks: [
      { type: 'heading', text: subject },
      ...blocksToMail(blocks),
      { type: 'divider' },
      {
        type: 'note',
        text: `You get these few setup emails because you created a Mushi Mushi account${input.signedUpOn ? ` on ${input.signedUpOn}` : ''}.`,
      },
    ],
  })
  // RFC 8058 one-click only: the signed https endpoint and List-Unsubscribe-Post.
  // No mailto: nobody processes unsubscribe-by-mail requests (lead, 2026-11-20).
  // _shared/email.ts passes these to Resend as headers.
  return {
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': mail.headers['List-Unsubscribe-Post'] },
  }
}
