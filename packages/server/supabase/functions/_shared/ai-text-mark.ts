// SPDX-License-Identifier: MIT
/**
 * FILE: ai-text-mark.ts
 * PURPOSE: Mark text an AI model wrote when Mushi sends it to a person
 *          (EU AI Act Art. 50(2)): one visible line plus a machine-readable
 *          marker on every channel. And the line that tells a person who
 *          talks to Mushi's voice inbox that an AI answers (Art. 50(1)).
 *
 * Callers mark only messages that carry model-written text (a report summary,
 * a digest, a review, a quoted agent reason) and name that part, so a
 * templated message never claims to be AI-written. Source code and output
 * that only machines read are out of scope (Commission guidelines
 * C/2026/6005). Pull requests and commits use ai-disclosure.ts.
 *
 * The machine-readable marker on each channel:
 *   Slack        a context block with block_id `mushi-ai-generated` (incoming
 *                webhooks, chat.postMessage and chat.update keep it), plus
 *                message metadata `mushi_ai_generated` on chat.postMessage
 *   GitHub, docs the HTML comment `<!-- mushi-ai-generated v1 -->`
 *   Email        the `X-Mushi-AI-Generated` header, and `data-ai-generated`
 *                on the line in HTML mail
 *   SDK API      the same header, and `ai_generated` / `title_ai_generated`
 *                in the JSON the widget renders
 *   Discord      an embed field named `AI-generated`
 *   Teams        a card fact named `AI-generated`
 *   Push         `ai_generated: true` in the notification data
 *   Telegram, Sentry comments: the visible line only (no metadata field)
 *
 * Dependency-free and small on purpose: api imports it, and api sits near
 * the edge upload limit.
 */

/** The marker id on every channel. */
export const AI_MARK_ID = 'mushi-ai-generated'

/** Every visible line starts with this, so a person and a parser both find it. */
export const AI_MARK_PREFIX = 'AI-generated:'

/** The parts of a message an AI writes. A closed list, so every line reads the same. */
export const AI_PART = {
  summary: 'the report summary',
  title: 'the report title',
  titles: 'the report titles in quotes',
  digest: 'this digest',
  review: 'this review',
  reason: 'the reason quoted here',
  answer: 'these answers',
  release_notes: 'these release notes',
  fix_summary: 'the fix summary quoted here',
} as const
export type AiPart = (typeof AI_PART)[keyof typeof AI_PART]

/** `AI-generated: Mushi Mushi's AI wrote the report summary.` */
export function aiNotice(part: AiPart): string {
  return `${AI_MARK_PREFIX} Mushi Mushi's AI wrote ${part}.`
}

const NOTICE_HEAD = `${AI_MARK_PREFIX} Mushi Mushi's AI wrote`

/** True when `text` already carries the visible line. */
export function hasAiNotice(text: string | null | undefined): boolean {
  return typeof text === 'string' && text.includes(NOTICE_HEAD)
}
const hasNotice = hasAiNotice

/** `text` without the visible line(s), for a channel that shows the line in its own block. */
export function stripPlainAiNotice(text: string): string {
  return text
    .split('\n')
    .filter((l) => !l.startsWith(NOTICE_HEAD))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\s+$/, '')
}

// ── Art. 50(1): a person talking to the voice inbox ────────────────────────

/** First line of every voice inbox reply. */
export const AI_INTERACTION_LINE = "You're talking to Mushi Mushi's AI, not a person."

/** `message` with the interaction line first, once. */
export function withAiInteractionLine(message: string): string {
  return message.startsWith(AI_INTERACTION_LINE) ? message : `${AI_INTERACTION_LINE}\n\n${message}`
}

// ── Plain text (Telegram, Discord text, push, plain mail) ──────────────────

/** `text` with the line at the end, once. */
export function withPlainAiNotice(text: string, part: AiPart): string {
  if (hasNotice(text)) return text
  return text.trim() ? `${text.replace(/\s+$/, '')}\n\n${aiNotice(part)}` : aiNotice(part)
}

// ── Markdown (GitHub comments) ──────────────────────────────────────────────

export const AI_MARKDOWN_MARKER = `<!-- ${AI_MARK_ID} v1 -->`

/** `body` with the line and the hidden marker at the end, once. */
export function withMarkdownAiNotice(body: string, part: AiPart): string {
  if (body.includes(AI_MARKDOWN_MARKER)) return body
  return `${body.replace(/\s+$/, '')}\n\n<sub>${aiNotice(part)}</sub>\n${AI_MARKDOWN_MARKER}`
}

// ── Slack ───────────────────────────────────────────────────────────────────

/** The context block that carries the line; its block_id is the marker. */
export function slackAiBlock(part: AiPart): Record<string, unknown> {
  return { type: 'context', block_id: AI_MARK_ID, elements: [{ type: 'mrkdwn', text: `_${aiNotice(part)}_` }] }
}

export function hasSlackAiBlock(blocks: readonly unknown[] | null | undefined): boolean {
  return (blocks ?? []).some((b) => (b as { block_id?: unknown } | null)?.block_id === AI_MARK_ID)
}

/** `blocks` with the AI block last, once. */
export function withSlackAiBlock(blocks: readonly unknown[], part: AiPart): unknown[] {
  return hasSlackAiBlock(blocks) ? [...blocks] : [...blocks, slackAiBlock(part)]
}

/** Slack's limit on one section's text. */
const SLACK_SECTION_MAX = 3000

/**
 * A text message as blocks (sections of at most 3,000 characters) with the AI
 * block last. A plain line already in the text moves into that block.
 */
export function slackTextAiBlocks(text: string, part: AiPart): unknown[] {
  const body = stripPlainAiNotice(text)
  const sections: unknown[] = []
  for (let i = 0; i < body.length && sections.length < 40; i += SLACK_SECTION_MAX) {
    sections.push({ type: 'section', text: { type: 'mrkdwn', text: body.slice(i, i + SLACK_SECTION_MAX) } })
  }
  return [...sections, slackAiBlock(part)]
}

/** chat.postMessage `metadata`. Incoming webhooks drop it; the block stays. */
export function slackAiMetadata(part: AiPart): { event_type: string; event_payload: Record<string, string | number> } {
  return { event_type: 'mushi_ai_generated', event_payload: { generator: 'mushi-mushi', part, version: 1 } }
}

// ── Email and HTTP ──────────────────────────────────────────────────────────

/** Mail header and HTTP response header on AI-written content. */
export const AI_HEADER = 'X-Mushi-AI-Generated'

/** Header value: what the AI wrote. */
export function aiHeaderValue(part: AiPart): string {
  return `v1; part="${part}"`
}

/** HTML mail with the line before </body> (or at the end), once. */
export function withHtmlAiNotice(html: string, part: AiPart): string {
  if (html.includes('data-ai-generated')) return html
  const line = `<p data-ai-generated="${AI_MARK_ID}" style="font-size:12px;color:#6b7280;margin:16px 0 0">${aiNotice(part).replace(/'/g, '&#39;')}</p>`
  const at = html.toLowerCase().lastIndexOf('</body>')
  return at === -1 ? `${html}${line}` : `${html.slice(0, at)}${line}${html.slice(at)}`
}

// ── Discord and Teams ───────────────────────────────────────────────────────

/** A Discord embed field / a Teams fact: structured, so a parser can find it by name. */
export function aiNamedField(part: AiPart): { name: string; value: string } {
  return { name: 'AI-generated', value: `Mushi Mushi's AI wrote ${part}.` }
}
