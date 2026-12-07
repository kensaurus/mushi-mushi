/**
 * FILE: scripts/page-layout/fixture-tokens.mjs
 * PURPOSE: The page-layout fixtures may only say what the public code says, or synthetic text.
 *          Every word (3+ letters) of every value and key in a fixture must come from:
 *            - the console's code (code-literals.mjs: enum literals, property names, routes), or
 *            - the generator's synthetic vocabulary (lorem, Example, app, example.test), or
 *            - SCENARIO_VOCAB, the words of the two hand-written scenarios.
 *          A real project, person or org name is in none of them, so it fails (owner, 2026-12-07).
 *          No list derived from the recording is committed: hashes of short names can be guessed.
 */

import { codeLiterals } from './code-literals.mjs'

/** The generator's own words. */
export const SYNTH_VOCAB = new Set('lorem ipsum dolor sit amet consectetur adipiscing elit sed eiusmod tempor incididunt labore dolore magna aliqua example examples app user users test org page https http www fixture'.split(' '))

/** Words of the hand-written scenarios (security.json's drift migration, screens.json's Cheezu-like screens). */
export const SCENARIO_VOCAB = new Set(('notes photos albums profiles shares rule fn create replace function returns void language plpgsql security definer search path begin perform from limit end policy permissive select authenticated using owner auid uid note written live repo matches ' +
  'scenario route responses shot one drift finding objects line migration screens scored fell back with the your and ' +
  'policies functions made outside your migrations launch screen camera changelog circle new direct frame mushi reports onboarding open pair scanqr settings account notifications album share accept profile help tokushoho privacy terms upgrade welcome what are you doing today take photo partner shot png settled').split(' '))

export const tokensOf = (s) => String(s).replace(/\d{4}-\d\d-\d\d(T[\d:.]+Z?)?/g, ' ').toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3 && !/^\d+$/.test(t) && !/^(k|user|app|page)\d+$/.test(t))
/** A synthetic hex hash or a code-like hex value: allowed (the generator writes them). */
const HEX = /^[0-9a-f]{6,64}$/

let cached = null
/** Every allowed word: the code's literal values and keys, split into words, plus the two vocabularies. */
export function allowedTokens(root) {
  if (cached) return cached
  const { values, keys } = codeLiterals(root)
  const out = new Set([...SYNTH_VOCAB, ...SCENARIO_VOCAB])
  for (const s of [...values, ...keys]) for (const t of tokensOf(s)) out.add(t)
  // Identifiers in camelCase are words too: splitDiscussionThread → split, discussion, thread.
  for (const k of keys) for (const t of tokensOf(k.replace(/([a-z])([A-Z])/g, '$1 $2'))) out.add(t)
  cached = out
  return out
}

/** Words in a fixture that are neither code, synthetic nor scenario words: [{ token, where }]. */
export function unknownTokens(json, allowed, where = '$') {
  const out = []
  const visit = (v, at) => {
    if (Array.isArray(v)) v.forEach((x, i) => visit(x, `${at}[${i}]`))
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
      for (const t of tokensOf(k.replace(/([a-z])([A-Z])/g, '$1 $2'))) if (!allowed.has(t) && !HEX.test(t)) out.push({ token: t, where: `${at} key` })
      visit(x, `${at}.${k}`)
    }
    else if (typeof v === 'string') for (const t of tokensOf(v.replace(/([a-z])([A-Z])/g, '$1 $2'))) if (!allowed.has(t) && !HEX.test(t)) out.push({ token: t, where: at })
  }
  visit(json, where)
  return out
}
