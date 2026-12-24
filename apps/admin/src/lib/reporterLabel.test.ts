/**
 * FILE: apps/admin/src/lib/reporterLabel.test.ts
 * PURPOSE: What the console calls whoever filed a report, and (review 2026-12-14 M4, North Star T5)
 *          that those words are made in one place: the Reporter row and the Felt strip of one bug
 *          can no longer name the same person two ways, and a source scan fails on the words
 *          written anywhere else.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { feltHeading, reportedBy, reporterLabel } from './reporterLabel'

describe('reporterLabel', () => {
  it('never shows the host app user id as the name (glot.it 2026-10-04)', () => {
    const id = 'a076d7d9-9eea-41db-9ab5-40bc874f9a5d'
    expect(reporterLabel({ reporter_display_name: id, reporter_identity: null }, 'tok123', { showIds: true })).toEqual({
      text: 'Signed-in user',
      shortId: 'a076d7d9',
      title: `App user id ${id}`,
    })
  })

  it('uses a real display name', () => {
    expect(reporterLabel({ reporter_display_name: 'Mika', reporter_identity: null }, 'tok123').text).toBe('Mika')
  })

  it('falls back to an anonymous label with the short token', () => {
    expect(reporterLabel({}, 'tok123', { showIds: true })).toEqual({ text: 'Anonymous reporter', shortId: 'tok123', title: null })
  })

  it('outside operator accounts a nameless reporter is "A user", with no piece of an id', () => {
    const id = 'a076d7d9-9eea-41db-9ab5-40bc874f9a5d'
    expect(reporterLabel({}, 'tok123')).toEqual({ text: 'A user', shortId: null, title: null })
    expect(reporterLabel({ reporter_display_name: id, reporter_identity: null }, 'tok123')).toEqual({
      text: 'A signed-in user',
      shortId: null,
      title: `App user id ${id}`,
    })
  })
})

// Review 2026-12-14 M4: the Reporter row read "A signed-in user" while the Felt strip read
// "Felt — by your team" for the same report: a team member signed in to the app's own widget.
describe('one set of words for who filed it', () => {
  const id = 'b850e61a-1111-4222-8333-944455556666'
  const teamReport = { reporter_display_name: id, reporter_identity: null, reporter_kind: 'operator' }

  it('names a nameless team, agent or monitor report by its kind, the same words as its Felt heading', () => {
    expect(reporterLabel(teamReport, 'tok').text).toBe('Someone on your team')
    expect(feltHeading('operator')).toEqual({ label: 'Felt', by: 'by your team' })
    expect(reporterLabel({ reporter_kind: 'agent' }, 'tok').text).toBe('An agent')
    expect(feltHeading('agent')).toEqual({ label: 'Observed', by: 'by an agent' })
    expect(reporterLabel({ reporter_kind: 'machine' }, 'tok').text).toBe('A monitor or check')
    expect(feltHeading('machine')).toEqual({ label: 'Observed', by: 'by a monitor or check' })
    expect(reporterLabel({ reporter_kind: 'end_user' }, 'tok').text).toBe('A user')
    expect(feltHeading('end_user')).toEqual({ label: 'Felt', by: 'by a user' })
  })

  it('keeps the id in the tooltip, and the short id for operator accounts', () => {
    expect(reporterLabel(teamReport, 'tok')).toEqual({ text: 'Someone on your team', shortId: null, title: `App user id ${id}` })
    expect(reporterLabel(teamReport, 'tok', { showIds: true }).shortId).toBe('b850e61a')
    expect(reporterLabel({ reporter_kind: 'agent' }, 'tok', { showIds: true }).shortId).toBe('tok')
  })

  it('a real name still wins, and an unknown or older kind reads as before', () => {
    expect(reporterLabel({ reporter_display_name: 'Mika', reporter_kind: 'operator' }, 'tok').text).toBe('Mika')
    expect(reporterLabel({ reporter_kind: 'something_new' }, 'tok').text).toBe('A user')
    expect(feltHeading(null)).toEqual({ label: 'Felt', by: null })
    expect(feltHeading('something_new')).toEqual({ label: 'Felt', by: null })
  })

  it('the diagnosis map says the same: "Reported by your team", or the name', () => {
    expect(reportedBy(null, 'operator')).toBe('Reported by your team')
    expect(reportedBy(null, null)).toBe('Reported by a user')
    expect(reportedBy('Mika', 'operator')).toBe('Reported by Mika')
  })
})

// ---- The source scan (T5) ---------------------------------------------------------------------

const SRC = resolve(__dirname, '..')

/** The words that name who filed a report. Only reporterLabel.ts may write them. */
const REPORTER_WORDS = /A signed-in user|Signed-in user|Someone on your team|by your team|A monitor or check|(?:Felt|Observed) — by|Reported by (?:a user|an agent|a monitor)/

/**
 * The group headings (REPORTER_GROUP: Home's voice bar, the Your users switch), as a whole string or
 * JSX text: inside a longer sentence they are ordinary words. "Agents" alone is left out: the
 * console names other things that way (the audit log's actor filter).
 */
const GROUP_WORDS = /^(?:'|"|`|>)\s*(?:Your users|Your team|Machines and checks)\s*(?:'|"|`|<)$/

/** Strings that hold one of the words and are not about who filed a report, each with why. */
const ALLOWED: ReadonlyArray<{ file: string; text: string; why: string }> = [
  { file: 'components/report-detail/RepairTrail.tsx', text: 'Closed by your team', why: 'who repaired the bug (repair path owner_fix), not who reported it' },
  { file: 'components/report-detail/RepairTrail.tsx', text: 'Your team', why: 'who noticed the bug was repaired (NOTICED_BY owner), not who reported it' },
]

/** Code with comments removed: block comments, and `//` comments that start a line or follow a space. */
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
}

/** String literals ('…', "…", `…`) and JSX text (>…<), the places a person can read. */
const LITERALS = /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`|>[^<>{}]+</g

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p))
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

describe('the words for who filed a report live only in reporterLabel.ts (T5)', () => {
  it('finds none of them written anywhere else in the console', () => {
    const found: string[] = []
    for (const file of sourceFiles(SRC)) {
      const rel = relative(SRC, file).replace(/\\/g, '/')
      if (rel === 'lib/reporterLabel.ts') continue
      for (const m of code(readFileSync(file, 'utf8')).matchAll(LITERALS)) {
        const lit = m[0]
        if (!REPORTER_WORDS.test(lit) && !GROUP_WORDS.test(lit)) continue
        if (ALLOWED.some((a) => a.file === rel && lit.includes(a.text))) continue
        found.push(`${rel}: ${lit.trim()}`)
      }
    }
    expect(found).toEqual([])
  })

  it('every allowlist entry still matches something (stale entries are removed)', () => {
    for (const a of ALLOWED) expect(readFileSync(join(SRC, a.file), 'utf8')).toContain(a.text)
  })

  it('the scan would catch the labels this replaced', () => {
    for (const old of ["'Felt — by your team'", "'Reported by a user'", "'A signed-in user'"]) expect(REPORTER_WORDS.test(old)).toBe(true)
    expect(REPORTER_WORDS.test("'Signed in as Mika'")).toBe(false)
    // Home's voice bar wrote its own group names (reporterVoice.ts, review T5).
    for (const old of ["'Your users'", "'Your team'", "'Machines and checks'", '>Your users<']) expect(GROUP_WORDS.test(old)).toBe(true)
    expect(GROUP_WORDS.test("'Your users said it broke'")).toBe(false)
  })
})
