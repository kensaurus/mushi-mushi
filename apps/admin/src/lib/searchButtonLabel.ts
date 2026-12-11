/**
 * FILE: apps/admin/src/lib/searchButtonLabel.ts
 * PURPOSE: The header Search button's accessible name: every word it shows, keycaps included, so the
 *          visible text is part of it (WCAG 2.5.3). From xl the button shows "Search Ctrl K"; a name of
 *          "Search" alone failed axe's label-content-name-mismatch on every page (Screens check r8).
 */
export function searchButtonLabel(isMac: boolean): string {
  return `Search (${isMac ? '⌘' : 'Ctrl'} K)`
}
