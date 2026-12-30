// SPDX-License-Identifier: MIT
/**
 * Shared shapes for the UX loop: a surface is one screen state worth
 * reviewing (a page, a tab on it, a dialog it opens), reached by loading a
 * URL path and replaying a few clicks.
 */

/** `section`: an accordion or an expanded region the explorer opened (ADR 0137). */
export type SurfaceKind = 'page' | 'tab' | 'dialog' | 'menu' | 'section'

/** One replayable click. `selector` is a Playwright selector string. */
export interface ReplayStep {
  action: 'click'
  selector: string
  label: string
}

export interface Surface {
  /** Stable id: path + replay labels, slugged. */
  key: string
  kind: SurfaceKind
  /** Same-origin path with query. Never a full URL, never a token. */
  path: string
  steps: ReplayStep[]
  label: string
  /** Structural hash of the rendered DOM, for dedupe across param routes. */
  domHash: string
}

export interface Viewport {
  name: 'desktop' | 'mobile'
  width: number
  height: number
}

export const VIEWPORTS: readonly Viewport[] = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
]

export interface AxeViolation {
  id: string
  impact: string | null
  help: string
  /** How many nodes fail the rule. */
  count: number
  /** CSS selectors of the offending nodes (first few). */
  targets: string[]
}

/** Objective, repeatable measurements of one surface at one viewport. */
export interface ProbeResult {
  axe: AxeViolation[]
  /** Page scrolls sideways at this width. */
  overflowX: boolean
  /** Interactive elements smaller than 24×24 CSS px (WCAG 2.2 target size). */
  smallTargets: number
  consoleErrors: string[]
  /** Cumulative layout shift observed while the surface settled. */
  cls: number
  /**
   * Boxes that collide or stick out of their container. Absent in runs
   * captured before 2026-10-26.
   */
  layout?: LayoutIssue[]
  // Absent in runs captured before 2026-12-30. These stay on this computer: the console gets counts only.
  /** The first few elements behind `smallTargets`, with their size. */
  smallTargetNames?: string[]
  /** The outermost elements that reach past the right edge of a page that scrolls sideways. */
  wideElements?: string[]
  /** Characters of visible text: an edit that empties the page has nothing left to measure. */
  textLength?: number
  /** Visible buttons and links with their centre, so an edit that only removes them is seen. */
  controls?: Array<{ name: string; x: number; y: number }>
  /** The page's own answer (500 after an edit that broke the server's render). */
  httpStatus?: number
}

export interface LayoutIssue {
  /**
   * `overlap`: two in-flow siblings drawn on top of each other.
   * `outgrows`: a control wider than its container, sticking past its edge,
   * wrapping past two lines or cutting its own label off.
   */
  kind: 'overlap' | 'outgrows'
  /** Short CSS-ish name of the element, with its text. */
  selector: string
  /** What was measured, in px. */
  detail: string
}
