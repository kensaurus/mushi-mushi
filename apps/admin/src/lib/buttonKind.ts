/**
 * FILE: apps/admin/src/lib/buttonKind.ts
 * PURPOSE: What KIND of action a button is, and how that looks (ADR 0130; owner, 2026-12-07:
 *          "every button is in same color and same style"). `Btn kind` picks the kind; `variant`
 *          still says how strong the button is.
 *
 *   save         writes a setting or a decision in Mushi      brand   check
 *   fix          an agent starts writing code: it can cost    red     wrench  (ADR 0071; the Bugs panel's
 *                "Fix it" opens the checklist and is the black primary, ADR 0147 §7)
 *   triage       a new bug waits for your decision            amber   flag    (ADR 0071)
 *   run          starts a check, a scan or an AI: it can cost plum    play
 *   send         leaves Mushi: merge, open a PR, publish, message people, pay   teal   plane
 *   bring        comes to you: refresh, retry a load, copy, import, download    cyan   tray
 *   open         only takes you somewhere or unfolds something   no fill   chevron
 *   destructive  removes or stops something                   red, DASHED edge   bin
 *   quiet        the way out: Cancel, Close, Not now          no fill, no icon
 *
 * A kind that does something has a solid cell with its icon. `open` and `quiet` never have a cell
 * or a fill, at any strength, so "does something" and "only opens something" differ without colour.
 * Contrast and hue distance: packages/server/src/__tests__/button-kind-contrast.test.ts.
 */

export type ButtonKind = 'save' | 'fix' | 'triage' | 'run' | 'send' | 'bring' | 'open' | 'destructive' | 'quiet'
/** main = the one filled button of an area, second = tinted with an edge, third = icon and words. */
export type ButtonStrength = 'main' | 'second' | 'third'
/** A more exact icon for the same kind; `none` where the button already is an icon. */
export type ButtonGlyph =
  | 'check' | 'wrench' | 'flag' | 'play' | 'pause' | 'plane' | 'tray' | 'chevron' | 'down' | 'external' | 'bin'
  | 'refresh' | 'copy' | 'merge' | 'download' | 'plus' | 'edit' | 'stop' | 'cross' | 'undo' | 'pay' | 'key' | 'link' | 'power' | 'none'

interface KindSpec {
  glyph: ButtonGlyph
  /** Solid cell behind the icon: the button does something. */
  cell: boolean
  box: Record<ButtonStrength, string>
  /** The cell's colours: inverted on the filled button, solid on the others. */
  cellOn: { main: string; rest: string }
}

const THIRD = 'underline-offset-2 hover:underline'
const OPEN_SECOND = 'bg-surface-raised text-fg inset-ring inset-ring-neutral-edge hover:bg-surface-overlay'
const QUIET_BOX = 'text-fg-secondary inset-ring inset-ring-neutral-edge hover:bg-surface-overlay hover:text-fg'

export const BUTTON_KINDS: Record<ButtonKind, KindSpec> = {
  save: {
    glyph: 'check',
    cell: true,
    box: {
      main: 'bg-brand text-brand-fg hover:brightness-95',
      second: 'bg-brand-subtle text-brand-foreground inset-ring inset-ring-brand-edge hover:brightness-95',
      third: `text-brand-foreground ${THIRD}`,
    },
    cellOn: { main: 'bg-brand-fg text-brand', rest: 'bg-brand text-brand-fg' },
  },
  fix: {
    glyph: 'wrench',
    cell: true,
    box: {
      main: 'bg-danger text-danger-fg font-semibold inset-ring inset-ring-danger-edge hover:brightness-95',
      second: 'bg-danger-muted text-danger-foreground inset-ring inset-ring-danger-edge hover:brightness-95',
      third: `text-danger-foreground ${THIRD}`,
    },
    cellOn: { main: 'bg-danger-fg text-danger', rest: 'bg-danger text-danger-fg' },
  },
  triage: {
    glyph: 'flag',
    cell: true,
    box: {
      main: 'bg-warn-fill text-warn-fill-fg font-semibold inset-ring inset-ring-warn-edge hover:brightness-105',
      second: 'bg-warn-muted text-warn-foreground inset-ring inset-ring-warn-edge hover:brightness-95',
      third: `text-warn-foreground ${THIRD}`,
    },
    cellOn: { main: 'bg-warn-fill-fg text-warn-fill', rest: 'bg-warn-fill text-warn-fill-fg' },
  },
  run: {
    glyph: 'play',
    cell: true,
    box: {
      main: 'bg-act-run text-act-run-fg inset-ring inset-ring-act-run-edge hover:brightness-95',
      second: 'bg-act-run-muted text-act-run-foreground inset-ring inset-ring-act-run-edge hover:brightness-95',
      third: `text-act-run-foreground ${THIRD}`,
    },
    cellOn: { main: 'bg-act-run-fg text-act-run', rest: 'bg-act-run text-act-run-fg' },
  },
  send: {
    glyph: 'plane',
    cell: true,
    box: {
      main: 'bg-act-send text-act-send-fg font-semibold inset-ring inset-ring-act-send-edge hover:brightness-95',
      second: 'bg-act-send-muted text-act-send-foreground inset-ring inset-ring-act-send-edge hover:brightness-95',
      third: `text-act-send-foreground ${THIRD}`,
    },
    cellOn: { main: 'bg-act-send-fg text-act-send', rest: 'bg-act-send text-act-send-fg' },
  },
  bring: {
    glyph: 'tray',
    cell: true,
    box: {
      main: 'bg-act-bring text-act-bring-fg inset-ring inset-ring-act-bring-edge hover:brightness-95',
      second: 'bg-act-bring-muted text-act-bring-foreground inset-ring inset-ring-act-bring-edge hover:brightness-95',
      third: `text-act-bring-foreground ${THIRD}`,
    },
    cellOn: { main: 'bg-act-bring-fg text-act-bring', rest: 'bg-act-bring text-act-bring-fg' },
  },
  open: {
    glyph: 'chevron',
    cell: false,
    box: {
      // The main place to go: a strong outline, never a fill.
      main: 'bg-surface-raised text-fg font-semibold inset-ring-2 inset-ring-fg hover:bg-surface-overlay',
      second: OPEN_SECOND,
      third: `text-fg ${THIRD}`,
    },
    cellOn: { main: '', rest: '' },
  },
  destructive: {
    glyph: 'bin',
    cell: true,
    box: {
      main: 'bg-danger text-danger-fg font-semibold border-2 border-dashed border-danger-fg hover:brightness-95',
      second: 'bg-surface-raised text-danger-foreground border border-dashed border-danger-edge hover:bg-danger-muted',
      third: 'text-danger-foreground underline decoration-dashed underline-offset-2',
    },
    cellOn: { main: 'bg-danger-fg text-danger', rest: 'bg-danger text-danger-fg' },
  },
  quiet: {
    glyph: 'none',
    cell: false,
    box: {
      main: QUIET_BOX,
      second: QUIET_BOX,
      third: 'text-fg-secondary underline decoration-edge underline-offset-2 hover:text-fg',
    },
    cellOn: { main: '', rest: '' },
  },
}

/**
 * How strong a `Btn` is, from its variant, with two limits by kind (lead review, 2026-12-07):
 * - `bring` (Refresh, Copy) is words and a bare icon unless it is its area's main action. Tinted, it
 *   was among the brightest things on a page.
 * - `destructive` is filled only as a dialog's confirm (`variant="destructive"`), so a filled Delete
 *   never sits beside a filled Fix, its red twin.
 */
export function strengthOf(variant: string, kind?: ButtonKind): ButtonStrength {
  if (variant === 'link' || variant === 'linkAccent' || variant === 'invisible') return 'third'
  if (variant === 'destructive') return 'main'
  if (variant === 'primary' || variant === 'accent' || variant === 'fix' || variant === 'triage') return kind === 'destructive' ? 'second' : 'main'
  return kind === 'bring' ? 'third' : 'second'
}

const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
/** One short play of the icon per press (docs/MOTION.md: transform and opacity only). */
const PRESS: Partial<Record<ButtonKind, Keyframe[]>> = {
  save: [{ transform: 'scale(0.4)' }, { transform: 'scale(1.2)', offset: 0.6 }, { transform: 'none' }],
  fix: [{ transform: 'rotate(-40deg)' }, { transform: 'rotate(18deg)', offset: 0.6 }, { transform: 'none' }],
  triage: [{ transform: 'rotate(-18deg)' }, { transform: 'rotate(12deg)', offset: 0.5 }, { transform: 'none' }],
  run: [{ transform: 'none' }, { transform: 'translateX(4px)', opacity: 0.4, offset: 0.5 }, { transform: 'none' }],
  send: [{ transform: 'none' }, { transform: 'translate(9px, -9px)', opacity: 0, offset: 0.5 }, { transform: 'translate(-9px, 9px)', opacity: 0, offset: 0.51 }, { transform: 'none' }],
  bring: [{ transform: 'translateY(-10px)', opacity: 0 }, { transform: 'translateY(2px)', offset: 0.7 }, { transform: 'none' }],
  open: [{ transform: 'none' }, { transform: 'translateX(3px)', offset: 0.4 }, { transform: 'none' }],
  destructive: [{ transform: 'none' }, { transform: 'translateX(-2px)', offset: 0.25 }, { transform: 'translateX(2px)', offset: 0.6 }, { transform: 'none' }],
}

/** Play the pressed button's icon. Nothing under reduced motion, on a disabled button, or without an icon. */
function playButtonPress(target: EventTarget | null): void {
  if (!(target instanceof Element)) return
  const button = target.closest<HTMLElement>('[data-button-kind]')
  const glyph = button?.querySelector<HTMLElement>('[data-button-glyph]')
  if (!button || !glyph || typeof glyph.animate !== 'function' || button.matches(':disabled')) return
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  const frames = PRESS[button.dataset.buttonKind as ButtonKind]
  if (frames) glyph.animate(frames, { duration: 200, easing: EASE })
}

/** One listener for the whole console, so links and hand-built buttons with `data-button-kind` move too. */
export function installButtonPress(doc: Document = document): void {
  doc.addEventListener('pointerdown', (e) => playButtonPress(e.target), { passive: true })
  doc.addEventListener('keydown', (e) => {
    if (!e.repeat && (e.key === 'Enter' || e.key === ' ')) playButtonPress(e.target)
  })
}
