// SPDX-License-Identifier: MIT
/**
 * The second load of a page in a compared capture. One load of a page is not
 * the page: on 2026-12-23, two captures of the same commit differed on up to
 * 47% of one app's pages (a list still loading, a request that failed once).
 * So a fix's or a pull request's pages are opened twice on each side, and a
 * difference counts only when both loads show it (the server's screen-pair.ts).
 *
 * It travels in the first load's facts as `second`: what is compared, without
 * the picture and the long texts.
 */

import type { UxPageFacts } from './scorecard-rubric.js'

/** What the second load said, or why there is none: 'failed' = it did not open, 'time' = the capture's time was used up. */
export type SecondLoad =
  | (Pick<UxPageFacts, 'title' | 'headings' | 'text' | 'controls' | 'settleMs' | 'axe' | 'overflowX' | 'consoleErrors'> & Partial<Pick<UxPageFacts, 'links' | 'errorTexts' | 'httpStatus' | 'stillLoading'>>)
  | { missing: 'failed' | 'time' }

/** Facts of a compared capture: the first load's, the second load, and the commit the app was served from. */
export type ComparedFacts = UxPageFacts & { second?: SecondLoad; commit?: string }

/** Enough to tell an app page from an error page or a blank one; the first load keeps the whole text. */
const SECOND_TEXT = 300

/** Pure: the part of a load's facts the comparison reads. */
export function secondLoad(f: UxPageFacts): SecondLoad {
  return {
    title: f.title,
    headings: f.headings.slice(0, 3),
    text: f.text.slice(0, SECOND_TEXT),
    controls: f.controls,
    settleMs: f.settleMs,
    ...(f.stillLoading ? { stillLoading: true } : {}),
    axe: f.axe ? { critical: f.axe.critical, serious: f.axe.serious, rules: f.axe.rules } : null,
    overflowX: f.overflowX,
    consoleErrors: f.consoleErrors,
    ...(f.links ? { links: f.links } : {}),
    ...(f.errorTexts ? { errorTexts: f.errorTexts } : {}),
    ...(f.httpStatus ? { httpStatus: f.httpStatus } : {}),
  }
}
