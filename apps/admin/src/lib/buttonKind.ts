/**
 * FILE: apps/admin/src/lib/buttonKind.ts
 * PURPOSE: What KIND of action a button is, and how that looks (ADR 0130; owner, 2026-12-07:
 *          "every button is in same color and same style"). `Btn kind` picks the kind; `variant`
 *          still says how strong the button is.
 *
 *   save         writes a setting or a decision in Mushi      check, brand
 *   fix          an agent starts writing code: it can cost    wrench, red (ADR 0071)
 *   triage       a new bug waits for your decision            flag, amber (ADR 0071)
 *   run          starts a check, a scan or an AI: it can cost play, plum
 *   send         leaves Mushi: merge, open a PR, publish, message people, pay   plane, teal
 *   bring        comes to you: refresh, retry a load, copy, import, download    tray, cyan
 *   open         only takes you somewhere or unfolds something   chevron after the words, no hue
 *   destructive  removes or stops something                   bin, red, DASHED edge
 *   quiet        the way out: Cancel, Close, Not now          no icon, no hue
 *
 * The kind is in the icon, its hue and its place, never in the fill. One button per view is filled, in
 * ink: the first thing to do there, whatever its kind. The others are an outline, or words.
 * Contrast and hue distance: packages/server/src/__tests__/button-kind-contrast.test.ts.
 */

export type ButtonKind = 'save' | 'fix' | 'triage' | 'run' | 'send' | 'bring' | 'open' | 'destructive' | 'quiet'
/** main = the one filled button of a view, second = an outline, third = icon and words. */
export type ButtonStrength = 'main' | 'second' | 'third'
/** A more exact icon for the same kind; `none` where the button already is an icon. */
export type ButtonGlyph =
  | 'check' | 'wrench' | 'flag' | 'play' | 'pause' | 'plane' | 'tray' | 'chevron' | 'down' | 'external' | 'bin'
  | 'refresh' | 'copy' | 'merge' | 'download' | 'plus' | 'edit' | 'stop' | 'cross' | 'undo' | 'pay' | 'key' | 'link' | 'power' | 'none'

interface KindSpec {
  glyph: ButtonGlyph
  box: Record<ButtonStrength, string>
  /** The icon's hue. On the filled button the icon has the button's own ink. */
  icon: string
}

/** An action as words: ink, with the hue in its icon only. Coloured words lead to another page (`text-link`). */
const INK_WORDS = 'text-fg underline-offset-2 hover:underline'
/** The view's first action, whatever its kind: the one filled button, in ink. */
const FIRST = 'bg-brand text-brand-fg font-semibold hover:brightness-95'
const OPEN_SECOND = 'bg-surface-raised text-fg inset-ring inset-ring-neutral-edge hover:bg-surface-overlay'
const QUIET_BOX = 'text-fg-secondary inset-ring inset-ring-neutral-edge hover:bg-surface-overlay hover:text-fg'

export const BUTTON_KINDS: Record<ButtonKind, KindSpec> = {
  save: {
    glyph: 'check',
    box: {
      main: FIRST,
      second: OPEN_SECOND,
      third: INK_WORDS,
    },
    icon: 'text-brand-foreground',
  },
  fix: {
    glyph: 'wrench',
    box: {
      main: FIRST,
      second: OPEN_SECOND,
      third: INK_WORDS,
    },
    icon: 'text-danger-foreground',
  },
  triage: {
    glyph: 'flag',
    box: {
      main: FIRST,
      second: OPEN_SECOND,
      third: INK_WORDS,
    },
    icon: 'text-warn-foreground',
  },
  run: {
    glyph: 'play',
    box: {
      main: FIRST,
      second: OPEN_SECOND,
      third: INK_WORDS,
    },
    icon: 'text-act-run-foreground',
  },
  send: {
    glyph: 'plane',
    box: {
      main: FIRST,
      second: OPEN_SECOND,
      third: INK_WORDS,
    },
    icon: 'text-act-send-foreground',
  },
  bring: {
    glyph: 'tray',
    box: {
      main: FIRST,
      second: OPEN_SECOND,
      third: INK_WORDS,
    },
    icon: 'text-act-bring-foreground',
  },
  open: {
    glyph: 'chevron',
    box: {
      main: FIRST,
      second: OPEN_SECOND,
      third: INK_WORDS,
    },
    icon: '',
  },
  destructive: {
    glyph: 'bin',
    box: {
      main: 'bg-danger text-danger-fg font-semibold border-2 border-dashed border-danger-fg hover:brightness-95',
      second: 'bg-surface-raised text-danger-foreground border border-dashed border-danger-edge hover:bg-danger-muted',
      third: 'text-danger-foreground underline decoration-dashed underline-offset-2',
    },
    icon: 'text-danger-foreground',
  },
  quiet: {
    glyph: 'none',
    box: {
      main: QUIET_BOX,
      second: QUIET_BOX,
      third: 'text-fg-secondary underline decoration-edge underline-offset-2 hover:text-fg',
    },
    icon: '',
  },
}

/**
 * How strong a `Btn` is, from its variant, with two limits by kind (lead review, 2026-12-07):
 * - `bring` (Refresh, Copy) is words and a bare icon unless it is its area's main action, or `tonal`: a
 *   step a person takes (Copy fix prompt) has an edge, so it does not read as a link among buttons.
 * - `destructive` is filled only as a dialog's confirm (`variant="destructive"`), so a filled Delete
 *   never sits beside a filled Fix, its red twin.
 */
export function strengthOf(variant: string, kind?: ButtonKind): ButtonStrength {
  if (variant === 'link' || variant === 'linkAccent' || variant === 'invisible') return 'third'
  if (variant === 'destructive') return 'main'
  if (variant === 'primary' || variant === 'accent' || variant === 'fix' || variant === 'triage') return kind === 'destructive' ? 'second' : 'main'
  return kind === 'bring' && variant !== 'tonal' ? 'third' : 'second'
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
