/**
 * EU AI Act Art. 50 in the console: the strings match the server helper, and
 * every console file that fetches an AI answer marks it (a ratchet).
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AI_ANSWER_NOTICE, AI_INTERACTION_LINE, AI_MARK_PREFIX } from './aiTextMark'

const SRC = join(__dirname, '..')
const SERVER_MARK = join(
  __dirname,
  '../../../../packages/server/supabase/functions/_shared/ai-text-mark.ts',
)

describe('console AI marks match the server helper', () => {
  const server = readFileSync(SERVER_MARK, 'utf8')

  it('uses the same prefix and interaction line', () => {
    expect(server).toContain(`export const AI_MARK_PREFIX = '${AI_MARK_PREFIX}'`)
    expect(server).toContain(`export const AI_INTERACTION_LINE = "${AI_INTERACTION_LINE}"`)
  })

  it('words the answer line as aiNotice(AI_PART.answer) does', () => {
    const part = /\banswer: '([^']+)'/.exec(server)?.[1]
    expect(part).toBe('these answers')
    expect(server).toContain("Mushi Mushi's AI wrote ${part}.")
    expect(AI_ANSWER_NOTICE).toBe(`${AI_MARK_PREFIX} Mushi Mushi's AI wrote ${part}.`)
  })
})

// ── Ratchet ────────────────────────────────────────────────────────────────

/** Calls that return model-written text a person reads in the console. */
const AI_ANSWER_SOURCE =
  /'\/v1\/admin\/ask-mushi\/messages'|openAskMushiStream\(|sendPaletteAssist\(|'\/v1\/admin\/query'|openCodebaseChatStream\(/

/** A caller that hands the answer to another component, which marks it. */
const RENDERED_BY: Record<string, { file: string; tag: string }> = {
  // Cmd+K fetches the answer; PaletteAssistView shows it.
  'components/CommandPalette.tsx': { file: 'components/PaletteAssistView.tsx', tag: '<PaletteAssistView' },
}

const IMPORTS_MARK = /from '(?:\.\.?\/)+(?:lib\/)?aiTextMark'/

function tsxFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...tsxFiles(full))
    else if (name.endsWith('.tsx') && !/\.test\.tsx$/.test(name)) out.push(full)
  }
  return out
}

const rel = (f: string) => relative(SRC, f).split(sep).join('/')
const read = (r: string) => readFileSync(join(SRC, r), 'utf8')

describe('every console AI answer is marked (Art. 50 ratchet)', () => {
  const callers = tsxFiles(SRC)
    .map(rel)
    .filter((r) => AI_ANSWER_SOURCE.test(read(r)))

  it('finds the known AI answer panels', () => {
    expect(callers).toEqual(
      expect.arrayContaining([
        'components/AskMushiSidebar.tsx',
        'components/CommandPalette.tsx',
        'components/explore/ExploreChatPanel.tsx',
        'pages/QueryPage.tsx',
      ]),
    )
  })

  it.each(['components/AskMushiSidebar.tsx', 'components/explore/ExploreChatPanel.tsx', 'pages/QueryPage.tsx', 'components/PaletteAssistView.tsx'])(
    '%s shows the notice and marks its answers',
    (r) => {
      const src = read(r)
      expect(src).toMatch(IMPORTS_MARK)
      expect(src).toContain('<AiPanelNotice')
      expect(src).toContain('AI_ATTR')
    },
  )

  it('a file that fetches an AI answer marks it, or names the component that does', () => {
    const unmarked = callers.filter((r) => {
      const src = read(r)
      if (IMPORTS_MARK.test(src)) return false
      const by = RENDERED_BY[r]
      return !(by && src.includes(by.tag) && IMPORTS_MARK.test(read(by.file)))
    })
    expect(unmarked).toEqual([])
  })
})
