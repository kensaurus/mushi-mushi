/**
 * FILE: packages/server/supabase/functions/_shared/chat-text.ts
 * PURPOSE: Values from a report, an app or a model inside a chat message.
 *          They read as text: only the links and mentions Mushi writes itself
 *          are links and mentions.
 *
 * Slack mrkdwn has three control characters (`&`, `<`, `>`); `plain_text`
 * objects have none, so never escape those. Discord has labelled links and
 * mentions. A limit counts the escaped length, because Slack refuses the whole
 * card when one text is over 3,000 characters.
 *
 * Dependency-free on purpose: `api` sits at Supabase's deploy size limit.
 */

/** Escape the three characters Slack mrkdwn treats as control characters. */
export function escapeMrkdwn(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Control characters except tab and newline, and the ones that turn the reading direction. */
const INVISIBLE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g

/** One line without invisible characters, not escaped: for a `plain_text` object. */
export const oneLine = (value: string): string => value.replace(/\s+/g, ' ').replace(INVISIBLE, '').trim()

/** Escaped, at most `max` characters, cut between characters and never inside `&amp;`. */
function escapeWithin(value: string, max: number): string {
  const whole = escapeMrkdwn(value)
  if (whole.length <= max) return whole
  let out = ''
  for (const ch of value) {
    const next = escapeMrkdwn(ch)
    if (out.length + next.length > max - 1) break
    out += next
  }
  return `${out}\u2026`
}

/** One line of text for Slack mrkdwn. */
export function slackText(value: string, max: number): string {
  return escapeWithin(oneLine(value), max)
}

/** One line inside a Slack code span: a backtick would end the span. */
export function slackCode(value: string, max: number): string {
  return slackText(value.replace(/`/g, "'"), max)
}

/** Text inside a Slack code block; its line breaks stay. */
export function slackCodeBlock(value: string, max: number): string {
  return escapeWithin(value.replace(/\r\n?/g, '\n').replace(INVISIBLE, '').replace(/`/g, "'"), max)
}

const MAX_LINK_CHARS = 1500

/** `<url|label>` for a web address, otherwise only the label. The label is already escaped. */
export function slackLink(url: string, label: string): string {
  let href: string
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return label
    href = escapeMrkdwn(parsed.href).replace(/\|/g, '%7C')
  } catch {
    return label
  }
  return href.length > MAX_LINK_CHARS ? label : `<${href}|${label}>`
}

/** One line of text for Discord: a labelled link shows its address, and a mention names nobody. */
export function discordText(value: string, max: number): string {
  const text = oneLine(value)
    .replace(/\](?=\()/g, '] ')
    .replace(/@(?=everyone\b|here\b)/gi, '@\u200B')
    .replace(/<@(?=[!&]?\d)/g, '<@\u200B')
  if (text.length <= max) return text
  // By character, so never half of an emoji.
  let out = ''
  for (const ch of text) {
    if (out.length + ch.length > max - 1) break
    out += ch
  }
  return `${out}\u2026`
}

/** Discord's `allowed_mentions` for a message that may name nobody. */
export const DISCORD_NO_MENTIONS = { parse: [] as string[] }
