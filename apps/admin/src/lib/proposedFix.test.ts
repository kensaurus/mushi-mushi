/**
 * FILE: apps/admin/src/lib/proposedFix.test.ts
 * PURPOSE: "Proposed fix" is at most three plain sentences from the stored
 *          attempt (ADR 0075 §4), never the raw agent log.
 */
import { describe, expect, it } from 'vitest'
import { plainText, proposedFixSentences, proposedFixText, startsWithCode } from './proposedFix'

describe('plainText keeps what the agent quoted (live 2026-12-05)', () => {
  it('a code span, a glob and snake_case survive; emphasis marks go', () => {
    // The Fixes row read "through Bash()" for this summary.
    expect(plainText('The project settings allow every Bash command without a prompt through `Bash(*)`.')).toBe(
      'The project settings allow every Bash command without a prompt through Bash(*).',
    )
    expect(plainText('Keep mcp__playwright__* and ETAX_PAY_STEPS / `ETAX_UNVERIFIED`, a **narrow** _one-line_ *change*.')).toBe(
      'Keep mcp__playwright__* and ETAX_PAY_STEPS / ETAX_UNVERIFIED, a narrow one-line change.',
    )
    expect(plainText('* one\n* two')).toBe('one two')
  })

  it('line marks, links and bold go only where Markdown reads them', () => {
    expect(plainText('# Title\n\n> quoted\n\n1. first\n2) second: - third')).toBe('Title quoted first second: third')
    // Not at the start of a line: kept, and the line after it still loses its own mark.
    expect(plainText('see # ##\n# next')).toBe('see # ## next')
    expect(plainText('a > b, 2 - 1')).toBe('a > b, 2 - 1')
    expect(plainText('[a [b](u) ![alt](v) [c] (d) [open](x')).toBe('a [b alt [c] (d) [open](x')
    expect(plainText('**one** **two** a**b** **no\nend** __x__')).toBe('one two ab no end x')
  })

  it('reads a text of 100,000 characters once (BL-294)', () => {
    for (const part of ['\n', '\n ', '[', '![', '[a](', '**a ', ' __a', ' *a', '`a', '- ']) {
      const text = part.repeat(100_000 / part.length)
      const start = performance.now()
      plainText(`x${text}y`)
      // It took 1 to 23 seconds; now 40 ms at most. The limit is wide for a busy machine.
      expect(performance.now() - start, JSON.stringify(part)).toBeLessThan(500)
    }
  })
})

describe('proposedFixSentences', () => {
  it('nothing stored, nothing said', () => {
    expect(proposedFixSentences(null)).toEqual([])
    expect(proposedFixSentences({ summary: '  ', files_changed: [], rationale: null })).toEqual([])
  })

  it('drops the conventional-commit prefix and ends with a full stop', () => {
    expect(proposedFixSentences({ summary: 'fix(auth)!: refresh the token before it expires' })).toEqual([
      'Refresh the token before it expires.',
    ])
  })

  it('names up to two files, then counts the rest', () => {
    const [, files] = proposedFixSentences({
      summary: 'Guard the empty cart',
      files_changed: ['a/one.ts', 'b/two.ts', 'c/three.ts', 'd/four.ts'],
      lines_changed: 1,
    })
    expect(files).toBe('Changes 4 files (one.ts, two.ts and 2 more), 1 line.')
  })

  it('says no line count when none is stored', () => {
    expect(proposedFixSentences({ files_changed: ['src/x.ts'] })).toEqual(['Changes 1 file (x.ts).'])
  })

  it('takes the first sentence of the rationale, without markdown, capped', () => {
    const out = proposedFixSentences({ rationale: '**Root cause:** the list re-sorted on every keystroke. Then more text.' })
    expect(out).toEqual(['Root cause: the list re-sorted on every keystroke.'])
    const long = proposedFixSentences({ rationale: 'x'.repeat(400) })[0]!
    expect(long.length).toBeLessThanOrEqual(201)
  })

  it('never more than three sentences', () => {
    expect(
      proposedFixSentences({ summary: 'Fix it', files_changed: ['a.ts'], lines_changed: 3, rationale: 'Because it broke. And more.' }),
    ).toHaveLength(3)
  })
})

// Live walk 2026-12-01 (N2): "Npm run check:backlog passes", "Npx vitest run".
describe('a sentence that starts with a command keeps it as written', () => {
  it('commands, paths and identifiers stay as typed; plain words are capitalised', () => {
    expect(proposedFixSentences({ summary: 'npm run check:backlog passes' })).toEqual(['npm run check:backlog passes.'])
    expect(proposedFixSentences({ rationale: '`npx vitest run` passes on the changed files.' })).toEqual(['npx vitest run passes on the changed files.'])
    expect(proposedFixSentences({ summary: 'src/lib/pay.ts now guards the double submit' })).toEqual(['src/lib/pay.ts now guards the double submit.'])
    expect(proposedFixSentences({ summary: 'useEffect no longer runs twice' })).toEqual(['useEffect no longer runs twice.'])
    expect(proposedFixSentences({ summary: 'guard the empty cart' })).toEqual(['Guard the empty cart.'])
  })

  it('startsWithCode reads only the first word', () => {
    expect(startsWithCode('pnpm test')).toBe(true)
    expect(startsWithCode('check:backlog fails')).toBe(true)
    expect(startsWithCode('the npm script')).toBe(false)
  })
})

describe('live walk 2026-12-01: raw markdown cut mid-word', () => {
  // The summary column keeps 500 characters: these are the stored texts of glot.it PRs #1361 and #1362.
  const CUT =
    "I fixed this by formally accepting the advisory stamp (Option B) instead of adding a server-side stamp. The earlier attempt added a trigger on Supabase's own `auth.users` table, and the reviewer held it as a change the report didn't ask for. The diagnosis is right, but part of Option B was already in place: gtm §8.10 (in `docs/growth/gtm-plan-2026-q4.md`) already says the stamp is user-editable and not a trust boundary, and that older CI rows aren't stamped. Two things were missing: 1. **`script"
  const LIST =
    '- `npm run check:backlog` passes. - `npx eslint` on both specs: clean. - `npx tsc --noEmit`: no errors. - No unit tests ran, because none cover these spec files: they only run under Playwright. - I didn\'t run the e2e specs themselves, as instructed.'

  const words = (t: string) => t.split(/\s+/)

  it('shows no markdown marks, backticks or list markers', () => {
    for (const summary of [CUT, LIST]) {
      const all = [...proposedFixText({ summary }).sentences, ...(proposedFixText({ summary }).more ?? [])].join(' ')
      expect(all).not.toMatch(/\*\*|`/)
      expect(all).not.toMatch(/(^|[.:] )- /)
      expect(all).not.toMatch(/: 1\. /)
    }
    expect(plainText(LIST)).toMatch(/^npm run check:backlog passes\. npx eslint on both specs: clean\./)
  })

  it('a summary the store cut mid-word ends at its last full sentence, never on "script"', () => {
    const { more } = proposedFixText({ summary: CUT })
    const full = more![0]!
    expect(full).toMatch(/older CI rows aren't stamped\.$/)
    expect(full).not.toMatch(/script|Two things were missing/)
  })

  it('the short form is cut at a sentence and offers the rest behind Show more', () => {
    const { sentences, more } = proposedFixText({ summary: CUT, files_changed: ['BACKLOG.md', 'metrics-dashboard.sql'], lines_changed: 16 })
    expect(sentences[0]).toMatch(/^I fixed this by formally accepting the advisory stamp \(Option B\)/)
    expect(sentences[0]).toMatch(/didn't ask for\.$/)
    expect(sentences[0]!.length).toBeLessThanOrEqual(240)
    expect(sentences[1]).toBe('Changes 2 files (BACKLOG.md and metrics-dashboard.sql), 16 lines.')
    expect(more![0]!.length).toBeGreaterThan(sentences[0]!.length)
    expect(more![1]).toBe(sentences[1])
  })

  it('a short summary has nothing more to show', () => {
    expect(proposedFixText({ summary: 'Guard the empty cart.' }).more).toBeNull()
  })

  it('a long text without sentence ends is cut at a word, with an ellipsis', () => {
    const one = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ')
    const [short] = proposedFixSentences({ summary: one })
    expect(short!.endsWith('…')).toBe(true)
    const last = words(short!.slice(0, -1)).at(-1)!
    expect(one.split(' ')).toContain(last)
  })
})
