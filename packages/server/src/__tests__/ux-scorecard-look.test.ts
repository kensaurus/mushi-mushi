/**
 * FILE: ux-scorecard-look.test.ts
 * PURPOSE: ADR 0067 amendment 2026-12-22: a public, signed-out page is asked
 *          whether it looks plain. A signed-in page's prompt and cache key are
 *          compared with a copy frozen from the code before the question
 *          existed (fixtures/ux-scorecard-signed-in-prompt.json), so a change
 *          to either fails here.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import frozen from './fixtures/ux-scorecard-signed-in-prompt.json'
import { reuseScore, scoreCacheInput, scoreCacheKey } from '../../supabase/functions/_shared/ux-score-cache.ts'
import {
  groupCauses,
  groupingPrompt,
  lookQuestion,
  pageSystemPrompt,
  pageUserPrompt,
  parseLook,
  parsePageAnswer,
  scorecardMarkdown,
  scorecardRows,
  UX_DIMENSIONS,
  UX_LOOK_SIGNS,
  UX_LOOK_VERSION,
  type UxPageFacts,
  type UxPageScore,
} from '../../supabase/functions/_shared/ux-scorecard.ts'
import { UxScorecardFacts, scoredPageFromRow, withPublicPage } from '../../supabase/functions/_shared/ux-scorecard-io.ts'

const signedIn = frozen.facts as UxPageFacts
const pub: UxPageFacts = { ...signedIn, key: '/pricing', path: '/pricing', label: 'Pricing', publicPage: true }

const PLAIN = {
  page: 'public',
  plain: 'yes',
  signs: [
    { sign: 'no_picture', where: 'around the title and the paragraph under it' },
    { sign: 'same_boxes', where: 'the three plan cards under the title' },
  ],
  change: 'Put a real screen of the app beside the title.',
}
const answer = (look?: unknown, score = 8) =>
  JSON.stringify({ page: 'Plans and prices', scores: Object.fromEntries(UX_DIMENSIONS.map((d) => [d, { score, why: 'w' }])), issues: [], claims: [], ...(look === undefined ? {} : { look }) })
const parsed = (look: unknown, facts = pub): UxPageScore => {
  const r = parsePageAnswer(answer(look), facts)
  if (!r.ok) throw new Error(r.error)
  return r.value
}

describe('a signed-in page is scored exactly as before', () => {
  it('its system and user prompts are the frozen ones, word for word', () => {
    expect(pageSystemPrompt()).toBe(frozen.system)
    expect(pageSystemPrompt(signedIn)).toBe(frozen.system)
    expect(pageUserPrompt(signedIn, frozen.ctx)).toBe(frozen.user)
  })

  it('its cache key is the frozen one, so its cached score is still found', async () => {
    expect(scoreCacheInput(signedIn, frozen.shotHash)).toBe(frozen.cacheInput)
    expect(await scoreCacheKey(signedIn, frozen.shotHash)).toBe(frozen.cacheSha256)
  })

  it('a look answer nobody asked for is not kept', () => {
    expect(parsed(PLAIN, signedIn).look).toBeUndefined()
  })
})

describe('a public page is asked the question', () => {
  it('after the unchanged rubric, with every sign and its place in the answer', () => {
    const sys = pageSystemPrompt(pub)
    expect(sys).toBe(`${frozen.system}\n\n${lookQuestion()}`)
    for (const [id, s] of Object.entries(UX_LOOK_SIGNS)) expect(sys).toContain(`${id}: ${s.asks}`)
    expect(sys).toContain('It changes no score')
    expect(sys).toContain('first screen only')
    const user = pageUserPrompt(pub, frozen.ctx)
    expect(user).toContain(',"look":{"page":"public|other","plain":"yes|no"')
    expect(user.indexOf('"look"')).toBeGreaterThan(user.indexOf('"claims"'))
  })

  it('names no app and no page of one', () => {
    expect(lookQuestion()).not.toMatch(/yen|kakeibo|mushi|receipt|budget/i)
  })

  it('has its own cache key: a score from before the question is not reused', async () => {
    const { publicPage: _p, ...before } = pub
    expect(await scoreCacheKey(pub, frozen.shotHash)).not.toBe(await scoreCacheKey(before, frozen.shotHash))
    expect(scoreCacheInput(pub, frozen.shotHash)).toContain(UX_LOOK_VERSION)
  })
})

describe('reading the answer', () => {
  it('plain with located signs is kept, with the change', () => {
    expect(parsed(PLAIN).look).toEqual({ plain: true, signs: PLAIN.signs, change: PLAIN.change, version: UX_LOOK_VERSION })
  })

  it('plain with fewer than two located signs is no answer', () => {
    const [a, b] = PLAIN.signs
    for (const signs of [[], undefined, [a], [a, { ...a, where: 'the plan cards' }], [a, { ...b, where: '' }], [a, { ...b, where: 'the whole page' }], [a, { sign: 'looks_dated', where: 'the top bar' }], [a, null], [a, { ...b, sign: 'constructor' }]]) {
      expect(parseLook({ ...PLAIN, signs }), JSON.stringify(signs)).toBeUndefined()
    }
  })

  it('not plain keeps no signs', () => {
    expect(parsed({ ...PLAIN, plain: 'no' }).look).toEqual({ plain: false, signs: [], change: '', version: UX_LOOK_VERSION })
  })

  it('a help article gets no answer: the question calls it "other", and its signs are dropped with the score kept', () => {
    const pageLine = lookQuestion().split('\n').find((l) => l.startsWith('- `page`'))!
    const [asked, leftOut] = pageLine.split('"other" for')
    expect(leftOut).toContain('a help article or a how-to guide')
    expect(asked).not.toMatch(/article|guide|explains/)
    const article = parsed({ ...PLAIN, page: 'other' }, { ...pub, key: '/help/connect', path: '/help/connect', label: 'Connect an account' })
    expect(article.look).toBeUndefined()
    expect(article.overall).toBe(8)
  })

  it('a missing or unclear answer, or a page that is a tool or a form, is no answer and never fails the page', () => {
    for (const look of [undefined, null, 'yes', [], {}, { ...PLAIN, plain: 'maybe' }, { ...PLAIN, page: 'other' }, { ...PLAIN, page: undefined }]) {
      const v = parsed(look)
      expect(v.look, JSON.stringify(look)).toBeUndefined()
      expect(v.overall).toBe(8)
    }
  })
})

describe('it stays beside the score', () => {
  it('changes no number, and raises no issue, cause or grouping text', () => {
    const { look, ...withLook } = parsed(PLAIN)
    const { look: none, ...without } = parsed(undefined)
    expect(look?.plain).toBe(true)
    expect(none).toBeUndefined()
    expect(withLook).toEqual(without)
    const page = { key: '/pricing', label: 'Pricing', score: parsed(PLAIN), facts: pub }
    expect(groupCauses([page])).toEqual([])
    expect(groupingPrompt([page]).user).toBe(groupingPrompt([{ ...page, score: parsed(undefined) }]).user)
  })

  it('a reused score keeps its look, and only on a public page', () => {
    const stored = parsed(PLAIN)
    expect(reuseScore(stored, pub)?.look).toEqual(stored.look)
    expect(reuseScore(stored, signedIn)?.look).toBeUndefined()
    expect(reuseScore({ ...stored, look: { ...stored.look, version: 'ux-look-older' } }, pub)?.look).toBeUndefined()
  })

  it('a stored score reads back with it, and a look of an unknown shape never loses the score', () => {
    const row = (scorecard: unknown) => scoredPageFromRow({ path: '/pricing', label: 'Pricing', scorecard, facts: pub })
    const stored = parsed(PLAIN)
    expect(row(stored)?.score.look).toEqual(stored.look)
    const odd = row({ ...stored, look: { plain: 'very' } })
    expect(odd?.score.overall).toBe(8)
    expect(odd?.score.look).toBeUndefined()
    expect(UxScorecardFacts.parse(pub).publicPage).toBe(true)
  })

  it('goes on the page row and in scorecard.md, marked as outside the score', () => {
    const rows = scorecardRows([{ key: '/pricing', label: 'Pricing', score: parsed(PLAIN) }, { key: '/queue', label: 'Queue', score: parsed(undefined) }])
    expect(rows.find((r) => r.key === '/pricing')?.look?.plain).toBe(true)
    expect(rows.find((r) => r.key === '/queue')).not.toHaveProperty('look')
    const md = scorecardMarkdown({ app: 'A', url: 'https://a.example', at: 'now', viewport: { width: 1440, height: 900 }, rows, causes: [] })
    expect(md.match(/Looks plain \(not in the score\)/g)).toHaveLength(1)
    expect(md).toContain('same box repeated (the three plan cards under the title)')
  })
})

describe('which pages are public (withPublicPage)', () => {
  const { publicPage: _p, ...page } = pub
  const is = (run: Parameters<typeof withPublicPage>[1], over: Partial<UxPageFacts> = {}) => withPublicPage({ ...page, ...over }, run).publicPage === true
  it('a web page opened with no account: a worker check without one, a website check, a CLI run without a profile', () => {
    expect(is({ platform: 'web', hasAccount: false })).toBe(true)
    expect(is({ platform: 'web', hasAccount: null, siteCheck: true })).toBe(true)
    expect(is({ platform: null, hasAccount: null }, { publicPage: true })).toBe(true)
  })
  it('never a signed-in run, whatever was sent, nor one that does not say', () => {
    expect(is({ platform: 'web', hasAccount: true }, { publicPage: true })).toBe(false)
    expect(is({ platform: 'web', hasAccount: null })).toBe(false)
    expect(is({})).toBe(false)
  })
  it('never a sign-in page, a phone app or a branch capture', () => {
    for (const path of ['/login', '/app/sign-in?next=/x', '/auth/start', '/register']) expect(is({ platform: 'web', hasAccount: false }, { path }), path).toBe(false)
    expect(is({ platform: 'web', hasAccount: false }, { path: '/blog/login-tips' })).toBe(true)
    expect(is({ platform: 'android', hasAccount: false })).toBe(false)
    expect(is({ platform: 'web', hasAccount: false, branchCapture: true })).toBe(false)
  })
})

describe('one text everywhere', () => {
  it('the CLI rubric is the server module, byte for byte, and the rubric doc carries the question', () => {
    const read = (p: string) => readFileSync(resolve(__dirname, p), 'utf8')
    expect(read('../../../ux/src/scorecard-rubric.ts')).toBe(read('../../supabase/functions/_shared/ux-scorecard.ts'))
    const doc = read('../../../../docs/ux-scorecard-rubric.md')
    expect(doc).toContain(`Version: \`${UX_LOOK_VERSION}\``)
    expect(doc).toContain(lookQuestion())
  })
})
