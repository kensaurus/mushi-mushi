/**
 * FILE: apps/admin/src/lib/actionBudget.ts
 * PURPOSE: The button hierarchy, checked on a rendered page (owner 2026-12-06: "all the buttons are
 *          same color? … users need less verbosity and more intuitive user design").
 *
 *   - a row shows at most 2 visible actions: its one recommended action and the ⋯ menu (Primer
 *     DataTable: "Do not pull out more than 1 action");
 *   - a row, a card or a dialog has at most ONE filled primary button (Material 3 emphasis scale).
 *
 * A row is an element marked `data-action-row`, or a <tr> / [role="row"]. A card is a <section> or
 * [data-layout="section"]; a dialog is [role="dialog"] / [role="alertdialog"]. Items inside a closed
 * menu are not on screen; hidden and aria-hidden nodes do not count.
 */

/**
 * A filled button: the main strength of a kind that does something (ADR 0130; `open` and `quiet` are
 * outlines at any strength), or a button with no kind in the primary variant.
 */
function filled(el: Element): boolean {
  const kind = el.getAttribute('data-button-kind')
  return el.getAttribute('data-button-strength') === 'main' && kind !== 'open' && kind !== 'quiet'
}

function visible(el: Element): boolean {
  for (let n: Element | null = el; n; n = n.parentElement) {
    if (n.hasAttribute('hidden') || n.getAttribute('aria-hidden') === 'true' || n.classList.contains('sr-only')) return false
  }
  return true
}

/** Buttons and links a person can press, outside open or closed menus. */
function actions(scope: Element): Element[] {
  return [...scope.querySelectorAll('button, a[href], [role="button"]')].filter(
    (el) => visible(el) && !el.closest('[role="menu"]') && !(el as HTMLButtonElement).disabled,
  )
}

/** Every break of the budget, as readable lines; [] when the page keeps it. */
export function actionBudgetProblems(root: Element): string[] {
  const out: string[] = []
  const rows = root.querySelectorAll('[data-action-row], tr, [role="row"]')
  rows.forEach((row) => {
    const own = actions(row).filter((a) => a.closest('[data-action-row], tr, [role="row"]') === row)
    if (own.length > 2) out.push(`row: ${own.length} visible actions (${own.map((a) => (a.textContent ?? '').trim() || a.getAttribute('aria-label')).join(' | ')})`)
  })
  const scopes = root.querySelectorAll('[data-action-row], tr, [role="row"], section, [data-layout="section"], [role="dialog"], [role="alertdialog"]')
  scopes.forEach((scope) => {
    const primaries = actions(scope).filter(filled)
    const own = primaries.filter((a) => a.closest('[data-action-row], tr, [role="row"], section, [data-layout="section"], [role="dialog"], [role="alertdialog"]') === scope)
    if (own.length > 1) out.push(`${scope.tagName.toLowerCase()}: ${own.length} primary buttons (${own.map((a) => (a.textContent ?? '').trim()).join(' | ')})`)
  })
  return out
}
