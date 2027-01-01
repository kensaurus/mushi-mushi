/**
 * The menu's height (ADR 0176), measured in the page at 1440 × 900: with the step you are in open and five things
 * in "Needs you", the five steps and Settings are in view without scrolling. Runs in the browser; nothing from
 * outside the function.
 */

/**
 * @returns {{ step: string | null, needs: number, room: number, out: string[] } | null} `room`: px left under Settings.
 */
export function menuInView() {
  const nav = document.querySelector('nav[aria-label="Main navigation"]')
  const rows = [...(nav?.querySelectorAll('[data-place-row]') ?? [])].filter((r) => r.dataset.placeRow !== 'operator')
  if (!nav || rows.length === 0) return null
  nav.scrollTop = 0
  // A row's own line: the pages under an open Settings may be longer than the screen.
  const lineEnd = (row) => row.firstElementChild.getBoundingClientRect().bottom
  const end = nav.getBoundingClientRect().bottom
  return {
    step: nav.querySelector('[data-here]')?.dataset.placeRow ?? null,
    needs: nav.querySelectorAll('[data-need]').length,
    room: Math.round(end - Math.max(...rows.map(lineEnd))),
    out: rows.filter((r) => lineEnd(r) > end + 1).map((r) => r.dataset.placeRow),
  }
}

/** What is wrong with a reading, in words; null when it is fine. */
export function menuProblem(m) {
  if (!m) return 'the menu was not on the page'
  if (m.needs < 3) return `"Needs you" has ${m.needs} rows: the shell fixture must carry five things, or the height is not the worst one`
  return m.out.length ? `${m.out.join(', ')} below the fold of the menu, ${-m.room} px too low` : null
}
