/**
 * FILE: apps/admin/src/components/recipe/recipeState.test.ts
 * PURPOSE: The Recipe page must never render "not checked" as green
 *          (Plan 019 success criterion 2). Every state maps explicitly, and
 *          anything unrecognised falls to `unknown`, never `ok`.
 */

import { describe, expect, it } from 'vitest'
import { RECIPE_ELEMENT_KEYS, type RecipeElementSummary } from '../../lib/recipeTypes'
import {
  cardReason,
  cardStatusLines,
  classifyLinkTarget,
  describeLastChecked,
  elementStateMeta,
  elementsBehindWorst,
  factLabel,
  orderedRecipeElements,
  problemCountText,
  reasonAfterState,
  uncheckedFact,
  partStatus,
  worstFirst,
  worstState,
} from './recipeState'

describe('elementStateMeta', () => {
  it('maps each of the five states to its own plain-English label, glyph and tone', () => {
    expect(elementStateMeta('ok')).toMatchObject({ state: 'ok', label: 'OK', glyph: 'check', tone: 'ok' })
    expect(elementStateMeta('drift')).toMatchObject({ state: 'drift', label: 'Needs you', glyph: 'triangle', tone: 'warn' })
    expect(elementStateMeta('unknown')).toMatchObject({ state: 'unknown', label: 'Not checked', glyph: 'question', tone: 'neutral' })
    expect(elementStateMeta('not_connected')).toMatchObject({
      state: 'not_connected',
      label: 'Not checked',
      glyph: 'ring',
      tone: 'neutral',
    })
    expect(elementStateMeta('error')).toMatchObject({ state: 'error', label: 'Not checked', glyph: 'cross', tone: 'danger' })
  })

  it('an unknown element that WAS checked reads "Not checked" with its own description (old or undecided)', () => {
    expect(elementStateMeta('unknown', '2026-10-01T00:00:00Z')).toMatchObject({ state: 'unknown', label: 'Not checked', tone: 'neutral', description: 'Checked, but the result is out of date or could not decide. Not a pass.' })
    expect(elementStateMeta('unknown', null).label).toBe('Not checked')
    // Only unknown changes: a check time never turns another state's label.
    expect(elementStateMeta('drift', '2026-10-01T00:00:00Z').label).toBe('Needs you')
    expect(elementStateMeta('ok', '2026-10-01T00:00:00Z').label).toBe('OK')
  })

  it('no label is a bare jargon word', () => {
    for (const s of ['ok', 'drift', 'unknown', 'not_connected', 'error']) {
      expect(elementStateMeta(s).label).not.toMatch(/^(Drift|Unknown|Error|Deviance)$/)
    }
  })

  it('gives every state a distinct glyph so colour is never the only signal', () => {
    const glyphs = ['ok', 'drift', 'unknown', 'not_connected', 'error'].map((s) => elementStateMeta(s).glyph)
    expect(new Set(glyphs).size).toBe(5)
  })

  it.each([['green'], ['OK'], ['passed'], [''], [null], [undefined], [0], [true], ['constructor'], ['toString'], ['__proto__']])(
    'renders the unrecognised value %j as unknown, never ok',
    (raw) => {
      const meta = elementStateMeta(raw)
      expect(meta.state).toBe('unknown')
      expect(meta.label).toBe('Not checked')
      expect(meta.tone).not.toMatch(/^ok/)
    },
  )

  it('only the ok state uses a green tone', () => {
    for (const s of ['drift', 'unknown', 'not_connected', 'error', 'mystery']) {
      expect(elementStateMeta(s).tone).not.toMatch(/^ok/)
    }
  })
})

describe('worstState', () => {
  it('ranks error > drift > unknown > not_connected > ok', () => {
    expect(worstState(['ok', 'not_connected'])).toBe('not_connected')
    expect(worstState(['ok', 'unknown', 'not_connected'])).toBe('unknown')
    expect(worstState(['unknown', 'drift'])).toBe('drift')
    expect(worstState(['drift', 'error', 'ok'])).toBe('error')
  })
  it('never reports ok when a card is unrecognised or the list is empty', () => {
    expect(worstState(['ok', 'mystery'])).toBe('unknown')
    expect(worstState([])).toBe('unknown')
  })
})

describe('orderedRecipeElements', () => {
  it('returns all 8 elements in lane order and fills a missing one as unknown', () => {
    const out = orderedRecipeElements({})
    expect(out.map((e) => e.key)).toEqual([...RECIPE_ELEMENT_KEYS])
    for (const el of out) {
      expect(el.state).toBe('unknown')
      expect(el.lastCheckedAt).toBeNull()
    }
  })

  const el = (state: string, lastCheckedAt: string | null) => ({
    key: 'env' as const, label: 'Environment variables', lane: 'runtime' as const, state: state as 'ok', reason: 'All 2 required variables are set in GitHub.', lastCheckedAt, facts: {}, findingsCount: 0, links: [],
  })

  it('never passes "OK" through without a check time: it becomes "Not checked" (the "Env names OK · Never checked" bug)', () => {
    const [env] = orderedRecipeElements({ env: el('ok', null) }).filter((e) => e.key === 'env')
    expect(env.state).toBe('unknown')
    expect(env.reason).toBe('It never ran, so this is not a pass.')
    expect(elementStateMeta(env.state, env.lastCheckedAt).label).toBe('Not checked')
    expect(describeLastChecked(env.lastCheckedAt, () => 'x').text).toBe('Never ran')
  })

  it('keeps a checked OK, and the worst state never reads OK above an unchecked card', () => {
    const out = orderedRecipeElements({ env: el('ok', '2026-10-03T00:00:00Z') })
    expect(out.find((e) => e.key === 'env')?.state).toBe('ok')
    const unchecked = orderedRecipeElements({ env: el('ok', null) })
    expect(worstState(unchecked.map((e) => e.state))).not.toBe('ok')
  })
})

describe('header and card wording', () => {
  const e = (key: 'env' | 'gates' | 'ci', state: string) => ({ key, label: key, lane: 'build' as const, state: state as 'ok', reason: 'r', lastCheckedAt: null, facts: {}, findingsCount: 0, links: [] })
  it('the header names exactly the elements in the worst state, and none when the worst is OK or not set up', () => {
    expect(elementsBehindWorst([e('env', 'drift'), e('gates', 'drift'), e('ci', 'unknown')]).map((x) => x.key)).toEqual(['env', 'gates'])
    expect(elementsBehindWorst([e('env', 'ok'), e('gates', 'not_connected')])).toEqual([])
  })
  it('zero problems only reads "Nothing open to fix" for a judged element', () => {
    expect(problemCountText('drift', 3)).toBe('3 problems to fix')
    expect(problemCountText('ok', 0)).toBe('Nothing open to fix')
    expect(problemCountText('unknown', 0)).toBe('Not checked for problems')
    expect(problemCountText('not_connected', 0)).toBe('Not checked for problems')
  })
})

describe('say the state once (2026-11-18)', () => {
  it('hides the check line and problem count a never-judged card would only restate', () => {
    expect(cardStatusLines('not_connected', null, 0)).toEqual({ checked: false, problems: false })
    expect(cardStatusLines('unknown', null, 0)).toEqual({ checked: false, problems: false })
    expect(cardStatusLines('not_connected', '2026-11-18T00:00:00Z', 0)).toEqual({ checked: true, problems: false })
    expect(cardStatusLines('error', null, 0)).toEqual({ checked: true, problems: true })
    expect(cardStatusLines('ok', '2026-11-18T00:00:00Z', 0)).toEqual({ checked: true, problems: true })
    expect(cardStatusLines('unknown', null, 2).problems).toBe(true)
  })

  it('drops a leading restatement of the chip from the reason, keeping the rest', () => {
    expect(reasonAfterState('Not set up. Add deploy targets to mushi.recipe.json.', 'Not set up')).toBe('Add deploy targets to mushi.recipe.json.')
    expect(reasonAfterState('CI passed on your latest commit.', 'OK')).toBe('CI passed on your latest commit.')
    expect(reasonAfterState('Not set up.', 'Not set up')).toBe('Not set up.')
    expect(reasonAfterState('Not checked yet. The schema scan runs once a day.', 'Not checked')).toBe('The schema scan runs once a day.')
  })

  it('reads a zero or empty fact on a never-judged card as "not checked", never 0', () => {
    expect(uncheckedFact('not_connected', 0)).toBe('not checked')
    expect(uncheckedFact('unknown', null)).toBe('not checked')
    expect(uncheckedFact('not_connected', 3)).toBeNull()
    expect(uncheckedFact('ok', 0)).toBeNull()
  })
})

describe('factLabel', () => {
  it('turns the server fact keys into plain labels and keeps unknown keys readable', () => {
    expect(factLabel('deviance')).toBe('Off-system score')
    expect(factLabel('manifest')).toBe('Recipe file')
    expect(factLabel('someNewFact')).toBe('Some new fact')
    expect(factLabel('constructor')).toBe('Constructor')
  })
})

describe('describeLastChecked', () => {
  const fmt = () => 'some time ago'
  it('says "Never ran" for null instead of formatting the epoch', () => {
    expect(describeLastChecked(null, fmt).text).toBe('Never ran')
  })
  it('with no stamp, follows the state: a failed or problem element never reads "Not checked yet"', () => {
    expect(describeLastChecked(null, fmt, 'error').text).toBe('Last check did not finish')
    expect(describeLastChecked(null, fmt, 'drift').text).toBe('Check time not recorded')
    expect(describeLastChecked(null, fmt, 'not_connected').text).toBe('Nothing to check until it is set up')
    expect(describeLastChecked(null, fmt, 'unknown').text).toBe('Never ran')
    expect(describeLastChecked(null, fmt, 'mystery').text).toBe('Never ran')
  })
  it('does not format an unparseable stamp', () => {
    expect(describeLastChecked('not-a-date', fmt).text).toBe('Check time unknown')
  })
  it('formats a real stamp', () => {
    expect(describeLastChecked('2026-10-01T00:00:00Z', fmt).text).toBe('Checked some time ago')
  })
})

describe('classifyLinkTarget', () => {
  it('only treats /paths as internal and https URLs as external', () => {
    expect(classifyLinkTarget('/code-health')).toBe('internal')
    expect(classifyLinkTarget('https://github.com/acme/shop')).toBe('external')
    expect(classifyLinkTarget('//evil.example')).toBe('text')
    expect(classifyLinkTarget('javascript:alert(1)')).toBe('text')
    expect(classifyLinkTarget('http://plain.example')).toBe('text')
  })
})

describe('worstFirst and partStatus', () => {
  it('puts errors, then what needs the person, then the unjudged, then OK; only OK is green', () => {
    const el = (key: string, state: string) => ({ key, state }) as unknown as RecipeElementSummary
    expect(worstFirst([el('a', 'ok'), el('b', 'unknown'), el('c', 'drift'), el('d', 'error'), el('e', 'not_connected'), el('f', 'drift')]).map((e) => e.key)).toEqual(['d', 'c', 'f', 'b', 'e', 'a'])
    expect((['ok', 'drift', 'error', 'unknown', 'not_connected'] as const).map(partStatus)).toEqual(['passed', 'waiting', 'failed', 'idle', 'idle'])
  })

  it('a diagram card reads red, amber or green at a glance, and not checked is never green', () => {
    expect(elementStateMeta('error').cardEdge).toContain('border-danger')
    expect(elementStateMeta('drift').cardEdge).toContain('border-warn')
    expect(elementStateMeta('ok').cardEdge).toContain('border-ok')
    expect(elementStateMeta('unknown').cardEdge).not.toContain('border-ok')
  })
})

describe('the next step said once (2026-11-18)', () => {
  it("the reason points at this page, and has the product's whole name", async () => {
    const { recipeReasonText } = await import('./recipeState')
    const reason = '2 problems to fix: Mushi setup check (2). They and their fixes are on the page "What it is built from", under Risk checks.'
    expect(recipeReasonText(reason)).toContain('They and their fixes are on this page, under Risk checks.')
    expect(recipeReasonText('Setup checks are under Risk checks at the end of the page "What it is built from"; the rest are in Front to back check.')).toBe('Setup checks are under Risk checks on this page; the rest are in Front to back check.')
    expect(recipeReasonText('They are under Risk checks at the end of the App blueprint page.')).toBe('They are under Risk checks on this page.')
    expect(recipeReasonText('Link Supabase so Mushi can read the schema. Mushi Mushi knows it.')).toBe('Link Supabase so Mushi Mushi can read the schema. Mushi Mushi knows it.')
  })
})

// Round 3 (2026-11-19): the count sentence lives in the header; the card shows a mark and the number.
describe('cardReason', () => {
  it('drops a reason that only counts the problems, keeps any other', () => {
    expect(cardReason('2 problems to fix: Mushi Mushi setup check (2). They are under Risk checks.', 2)).toBe('')
    expect(cardReason('1 problem to fix.', 1)).toBe('')
    expect(cardReason('CI passed on your latest commit.', 0)).toBe('CI passed on your latest commit.')
    // With no counted problems the sentence is the only place that says it.
    expect(cardReason('2 problems to fix.', 0)).toBe('2 problems to fix.')
  })
})
