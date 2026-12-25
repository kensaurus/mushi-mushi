/**
 * FILE: packages/server/supabase/functions/_shared/slack-rich.ts
 * PURPOSE: The Block Kit pieces the Ops cards are drawn with (ADR 0120, amended
 *          2026-12-24): lists, a code box, a table, a collapsed part, and the
 *          plain version of each for a workspace whose Slack refuses one.
 *
 * Text in a rich_text or raw_text object is never parsed, so it goes in as it
 * is (oneLine, not escapeMrkdwn): an escaped "&amp;" would show as typed.
 * Dependency-free on purpose: `api` sits at Supabase's deploy size limit.
 */
import { escapeMrkdwn, oneLine, slackLink } from './chat-text.ts'

type Block = Record<string, unknown>
type Inline = { type: string; text?: string; url?: string; style?: Record<string, boolean>; timestamp?: number; format?: string; fallback?: string }

/**
 * A mrkdwn object that links only what we link. Without `verbatim` Slack turns
 * an app's name into a web link when it looks like a domain (glot.it, kensaur.us).
 */
export const mrkdwn = (text: string): Block => ({ type: 'mrkdwn', text, verbatim: true })

export const contextLine = (text: string): Block => ({ type: 'context', elements: [mrkdwn(text)] })

export const plain = (text: string, style?: Record<string, boolean>): Inline => ({ type: 'text', text, ...(style ? { style } : {}) })

/** The text as a link when there is an address for it. */
export const linked = (text: string, url: string | null | undefined): Inline => (url && /^https?:\/\//.test(url) ? { type: 'link', url, text: oneLine(text) } : plain(oneLine(text)))

/** The reader's own clock time. */
export const clock = (iso: string, fallback: string): Inline => ({ type: 'date', timestamp: Math.floor(Date.parse(iso) / 1000), format: '{time}', fallback })

const line = (elements: Inline[]): Block => ({ type: 'rich_text_section', elements })

/** A bold heading, if any, with one bullet per item. */
export function richList(heading: string | null, items: Inline[][]): Block {
  return {
    type: 'rich_text',
    elements: [...(heading ? [line([plain(heading, { bold: true })])] : []), { type: 'rich_text_list', style: 'bullet', indent: 0, elements: items.map(line) }],
  }
}

/** Text a machine wrote (an error, a stack line) in a box of its own. */
export const codeBox = (text: string): Block => ({ type: 'rich_text', elements: [{ type: 'rich_text_preformatted', elements: [plain(text)] }] })

/** A part the reader opens. Its title is text only: Slack shows an emoji there as ":broom:". */
export const collapsed = (title: string, blocks: Block[]): Block => ({
  type: 'container',
  title: { type: 'plain_text', text: title.slice(0, 150) },
  width: 'full',
  is_collapsible: true,
  default_collapsed: true,
  child_blocks: blocks.slice(0, 10),
})

const NUMBER = /^(?:[–-]|[<~−-]?[$¥€£]?\d[\d.,]*(?:[%×]|\s?[a-z]{1,3})?)$/i

/** A table whose number columns line up on the right. The first row is the header. */
export function tableBlock(columns: string[], rows: Array<Array<string | Inline>>): Block {
  const cell = (c: string | Inline): Block => (typeof c === 'string' ? { type: 'raw_text', text: oneLine(c) || '–' } : { type: 'rich_text', elements: [line([c])] })
  return {
    type: 'table',
    column_settings: columns.map((_, i) => (i > 0 && rows.every((r) => typeof r[i] === 'string' && NUMBER.test((r[i] as string).trim())) ? { align: 'right' } : { is_wrapped: i === 0 })),
    rows: [columns, ...rows].map((r) => r.map(cell)),
  }
}

/** Rich text inside one table cell, as mrkdwn. */
function cellText(cell: { text?: string; elements?: Array<{ elements?: Inline[] }> }): string {
  if (typeof cell.text === 'string') return escapeMrkdwn(cell.text)
  return (cell.elements ?? []).flatMap((e) => e.elements ?? []).map((i) => (i.url ? slackLink(i.url, escapeMrkdwn(i.text ?? '')) : escapeMrkdwn(i.text ?? ''))).join('')
}

/** Lines as sections of what Slack takes in one (3,000 characters), never cut inside a link. */
function sections(lines: string[]): Block[] {
  const texts = ['']
  for (const l of lines) {
    const last = texts.length - 1
    if (texts[last] && texts[last].length + l.length + 1 > 2900) texts.push(l)
    else texts[last] += `${texts[last] ? '\n' : ''}${l}`
  }
  return texts.map((t) => ({ type: 'section', text: mrkdwn(t) }))
}

/**
 * The same news in the blocks every Slack knows, or null when it is already in
 * them: a table becomes lines, a collapsed part is opened, a chart is left out.
 */
export function simplerBlocks(blocks: unknown[]): unknown[] | null {
  let changed = false
  const out = blocks.flatMap((raw): unknown[] => {
    const b = raw as { type?: string; title?: { text?: string }; child_blocks?: unknown[]; rows?: Array<Array<{ text?: string }>> } | null
    if (b?.type === 'data_visualization') return (changed = true), []
    if (b?.type === 'table') {
      changed = true
      const [head = [], ...rows] = b.rows ?? []
      return sections([`*${head.map(cellText).join('  ·  ')}*`, ...rows.map((r) => r.map(cellText).join('  ·  '))])
    }
    if (b?.type === 'container') {
      changed = true
      const inside = b.child_blocks ?? []
      return [...sections([`*${escapeMrkdwn(b.title?.text ?? '')}*`]), ...(simplerBlocks(inside) ?? inside)]
    }
    return [raw]
  })
  return changed ? out : null
}
