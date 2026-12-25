/**
 * FILE: apps/admin/src/lib/doneWords.test.ts
 * PURPOSE: ADR 0139 guard: the console never says Fixed / 修正済み / 直りました about a report below
 *          E4. Report 156e1414 read "Fixed" in its headline and in "Why Mushi Mushi thinks this"
 *          with evidence at E2, and the Bugs tabs read "Fixed 296 / Verified 5" (owner review
 *          2026-12-09, P0-2).
 *
 *          1. Every status table, tab, chip and filter: a done status below E4 reads Live, the
 *             E4 status (`verified`) reads Confirmed, and no word claims "fixed".
 *          2. A source scan of apps/admin/src: no string or JSX text may lead with "Fixed" (or hold
 *             修正済み / 直りました) except the entries in ALLOWED, each with its reason. A new one
 *             fails here; say Live or Confirmed, or add it with a reason it is not a report's state.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CONFIRMED_WORD, DONE_STATUS_HINT, DONE_STATUS_WORDS, FIXED_CLAIM, LIVE_WORD } from './doneWords'
import { STATUS_LABELS, statusLabel } from './tokens'
import { STATUS_CHIPS, statusFilterLabel } from './reportsListFilters'
import { deployLiveLabel } from '../components/report-detail/deployLive'
import { TEMPLATE_LABEL } from './reporterChannels'
import { bugStateLabel } from './bugState'

/** Done statuses below E4, and the one that is E4. */
const BELOW_E4 = ['fixed', 'resolved', 'completed'] as const
const AT_E4 = 'verified'

describe('the words for a done bug (ADR 0139)', () => {
  it('a done status below E4 reads Live, never a word that claims fixed', () => {
    for (const s of BELOW_E4) {
      expect(DONE_STATUS_WORDS[s]).toBe(LIVE_WORD)
      expect(STATUS_LABELS[s]).toBe(LIVE_WORD)
      expect(statusLabel(s)).not.toMatch(FIXED_CLAIM)
    }
    expect(statusFilterLabel('fixed')).toBe(LIVE_WORD)
  })

  it('only verified (E4) reads Confirmed', () => {
    expect(STATUS_LABELS[AT_E4]).toBe(CONFIRMED_WORD)
    expect(statusFilterLabel(AT_E4)).toBe(CONFIRMED_WORD)
    const confirmed = Object.entries(STATUS_LABELS).filter(([, w]) => w === CONFIRMED_WORD).map(([s]) => s)
    expect(confirmed).toEqual([AT_E4])
  })

  it('the Bugs tabs read "Live N / Confirmed M", with a hover that says Live is not confirmed', () => {
    const fixed = STATUS_CHIPS.find((c) => c.value === 'fixed')!
    const verified = STATUS_CHIPS.find((c) => c.value === 'verified')!
    expect([fixed.label, verified.label]).toEqual([LIVE_WORD, CONFIRMED_WORD])
    expect(fixed.hint).toBe(DONE_STATUS_HINT.fixed)
    expect(fixed.hint).toMatch(/nobody has confirmed/i)
    for (const c of STATUS_CHIPS) expect(c.label).not.toMatch(FIXED_CLAIM)
  })

  it('no status label in the console claims fixed, in English or Japanese', () => {
    for (const w of Object.values(STATUS_LABELS)) expect(w).not.toMatch(FIXED_CLAIM)
    expect(FIXED_CLAIM.test('修正済み')).toBe(true)
    expect(FIXED_CLAIM.test('直りました')).toBe(true)
    expect(FIXED_CLAIM.test('Fixed')).toBe(true)
    expect(FIXED_CLAIM.test('Fixing')).toBe(false)
  })

  it('the deploy chip says Live or Merged, never Fixed', () => {
    const base = { reason: 'r', target_id: null, prod_commit: null, merge_commit: null } as never as Parameters<typeof deployLiveLabel>[0]
    for (const state of ['live', 'not_live', 'unknown'] as const) {
      expect(deployLiveLabel({ ...base, state })).not.toMatch(FIXED_CLAIM)
    }
    expect(deployLiveLabel({ ...base, state: 'live' })).toBe(LIVE_WORD)
  })

  it('the reporter notice is named for what it says (the fix is in the app), not "Fixed"', () => {
    expect(TEMPLATE_LABEL.fixed).not.toMatch(FIXED_CLAIM)
  })

  it('a Confirmed chip keeps its word; only a Live chip becomes "Live since"', () => {
    const at = '2026-12-01T10:00:00Z'
    expect(bugStateLabel({ state: 'live', label: 'Confirmed', live_since: at }, 'UTC')).toBe('Confirmed')
    expect(bugStateLabel({ state: 'live', label: 'Live', live_since: at }, 'UTC')).toBe('Live since 1 Dec')
  })
})

// ---- The source scan --------------------------------------------------------------------------

const SRC = resolve(__dirname, '..')

/**
 * Strings that lead with "Fixed" and are not a report's state, each with why. Keyed by the path
 * under apps/admin/src and the text the scan finds.
 */
const ALLOWED: ReadonlyArray<{ file: string; text: string; why: string }> = [
  { file: 'components/fixes/FixSupervisionStrip.tsx', text: 'Fixed by hand', why: 'who wrote the fix (an engineering record, ADR 0119), not whether it works' },
  { file: 'lib/promiseHealth.ts', text: '“Fixed” only once it’s live for them.', why: 'the public promise about when the word may be used, word for word from the website (promiseLines.test.ts)' },
  { file: 'components/screens/ScreensCauses.tsx', text: 'Fixed since this check', why: 'a screen finding, not a report; the line says "check again to confirm"' },
  { file: 'components/screens/ScreensFindingActions.tsx', text: '`Fixed in PR #', why: 'a screen finding, not a report; the line says "check again to confirm"' },
]

/** Code with comments removed: block comments, and `//` comments that start a line or follow a space. */
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
}

/** String literals ('…', "…", `…`) and JSX text (>…<), the places a person can read. */
const LITERALS = /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`|>[^<>{}]+</g
/**
 * A word that claims a fix, anywhere inside one: a capital "Fixed" (a label, "Status: Fixed",
 * `${n} Fixed`) or the Japanese. Lowercase "fixed" is also the status value and a column name
 * (`fixed_at`), so the label tests above and the server's bug-state tests pin sentences instead.
 */
const CLAIM = /\bFixed\b|修正済み|直りました/
/** The literals in some code that claim a fix. */
function claims(text: string): string[] {
  return [...text.matchAll(LITERALS)].map((m) => m[0]).filter((lit) => CLAIM.test(lit))
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p))
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

describe('no console string claims Fixed (ADR 0139 source scan)', () => {
  it('finds no Fixed / 修正済み / 直りました outside the allowlist', () => {
    const found: string[] = []
    for (const file of sourceFiles(SRC)) {
      const rel = relative(SRC, file).replace(/\\/g, '/')
      // The module that defines the forbidden words holds them on purpose.
      if (rel === 'lib/doneWords.ts') continue
      const text = code(readFileSync(file, 'utf8'))
      for (const hit of claims(text)) {
        if (ALLOWED.some((a) => a.file === rel && hit.includes(a.text.replace(/^['`]/, '').replace(/'$/, '')))) continue
        found.push(`${rel}: ${hit.trim()}`)
      }
    }
    expect(found).toEqual([])
  })

  it('every allowlist entry still matches something (stale entries are removed)', () => {
    for (const a of ALLOWED) {
      const text = code(readFileSync(join(SRC, a.file), 'utf8'))
      expect(text.includes(a.text.replace(/^['`]/, '').replace(/'$/, '')), `${a.file}: ${a.text}`).toBe(true)
      expect(a.why.length).toBeGreaterThan(10)
    }
  })

  it('the scan catches Fixed anywhere in a string or JSX text, and ignores comments and status values', () => {
    const sample = code([
      "const a = { fixed: 'Fixed' }",
      "// 'Fixed' in a comment",
      '/* "Fixed" */',
      'const b = <h3>Fixed</h3>',
      "const c = 'Status: Fixed'",
      'const d = `${n} Fixed`',
      "const e = '修正済み'",
      "const f = status === 'fixed' || row.fixed_at",
    ].join('\n'))
    expect(claims(sample)).toEqual(["'Fixed'", '>Fixed<', "'Status: Fixed'", '`${n} Fixed`', "'修正済み'"])
  })
})
