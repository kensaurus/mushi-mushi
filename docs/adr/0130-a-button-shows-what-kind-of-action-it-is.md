# 0130. A console button shows what kind of action it is

Status: Accepted 2026-12-07 at the owner's request. The owner reviews it after deploy. Date: 2026-12-07

Amends:
- [0071](0071-chips-have-an-edge-and-actions-take-an-intent-colour.md) decision 4: Fix stays red and
  Triage stays amber, each now with its icon. Destructive stays red and gets a dashed edge. The other
  actions get a kind instead of brand or grey.
- [0081](0081-lists-are-rows-and-numbers-are-one-line.md): the dot on a row's action is a small sealed icon.
- [0099](0099-the-console-is-flat-ruled-and-dense.md): a button stays flat, with no lift or press scale.
  Only its icon moves, once, on press.

Amended by [0147](0147-one-level-of-panel-and-text-in-three-steps.md) decision 7: "Fix it" in the Bugs panel only opens
the checklist, so it is the black primary. The button that starts the agent is still red.
Amended by [0163](0163-one-white-sheet-one-dark-button-and-the-bugs-way.md) (2026-12-25): the filled button is ink for every kind, and the kind is in the icon, without a cell.

Code: `apps/admin/src/lib/buttonKind.ts`, `components/ui/forms.tsx` (`Btn`), `components/ui/button-glyph.tsx`,
tokens `--color-act-*`. Checks: `pnpm check:button-kinds`, `packages/server/src/__tests__/button-kind-contrast.test.ts`.

## Context

The owner, 2026-12-07, about yen-yen: "add proper color or graphics or animations to each button to
differentiate for easier readability... every button is in same color and same style". They approved
yen-yen's version ("they look so much better now") and asked for the same here.

The count that day: 1,590 `Btn`s in 447 files. 971 were the same grey outline and 399 the same solid
brand fill. 46 had an icon. "Merge", "Run scan", "Refresh" and "Open runs" looked alike, though one
changes a customer's code, one can cost money and two change nothing.

## Decision

1. **`kind` says what a button does; `variant` says how strong it is.**

   | Kind | Means | Hue | Icon |
   |---|---|---|---|
   | `save` | writes a setting or a decision in Mushi | brand | check |
   | `fix` | an agent starts writing code; it can cost | red (0071) | wrench |
   | `triage` | a new bug waits for a decision | amber (0071) | flag |
   | `run` | starts a check, a scan or an AI; it can cost | plum | play |
   | `send` | leaves Mushi: merge, PR, publish, message, pay | teal | plane |
   | `bring` | comes to you: refresh, copy, import, download | cyan | tray |
   | `open` | only takes you somewhere, or unfolds something | none | chevron |
   | `destructive` | removes or stops something | red, dashed edge | bin |
   | `quiet` | the way out: Cancel, Close, Not now | none | none |

2. **A solid cell means it does something.** The icon sits in a solid block on the button's left edge,
   like a ruled table cell. On a filled button the
   block is inset, so the button keeps its outline on a white page. A words-only button has a round seal:
   a square one with a check looked like a ticked checkbox. `open` and `quiet` have no cell and no fill at any strength: the main link
   of a section is a 2 px outline. So acting and opening differ with no colour at all.
   `bring` is the quiet exception: a Refresh or a Copy is words and a bare icon, with no tint, unless it is
   its area's main action. Tinted, it was among the brightest things on a page (lead review, 2026-12-07).
3. **A dashed edge means it removes something.** Fix and Delete are both red; the edge and the icon
   tell them apart. Destructive is filled only as a dialog's confirm (`strengthOf`), so a filled Delete
   never sits beside a filled Fix.
4. **The kind follows the handler, not the label.** "Fix webhooks" that switches a tab is `open`.
   "Not a code bug" tells the reporter, so it is `send`.
   A button that opens the confirm or the form for its own action takes that action's kind.
   A danger dialog names its `confirmKind`: "Retry 7" starts agents and "Unflag device" saves, so neither
   shows a bin. A test report or a Sentry import uses a diagnosis, so it is `run`. Dismissing a finding
   records a decision (`save`); dismissing a report tells its reporter (`send`). A plain link out, such as
   Stripe's portal, is `open`.
5. **Cancel is not red.** It was a red tint; red means a failure, its fix, or a removal.
6. **New hues come from what status leaves free.** Severity, run status, info and selection keep
   theirs. Plum, teal and cyan are at least 0.12 (OKLab) from all of them, and are for buttons only.
7. **One filled button per area.** A list is one area: its rows' actions are tinted.
8. **Motion:** the icon plays once, 200 ms, transform and opacity, off under reduced motion.
9. **Touch:** a button with a kind is at least 44 px on a phone.
10. **Windows forced colours** drop shadows, so there each button gets a real border (2 px when main) and
    an outline on focus.

## Consequences

- A button that had no icon is about 22 px wider.
- The Screens page kept the old look until its rewrite (R4, #1421) landed; its buttons got their kinds right after, in the same release (r16). `HELD` in the check stays, empty, for the next rewrite.
- In the dark theme brand amber and Triage orange are 0.07 apart, as before. The icon separates them.

## Rejected

- **Violet for `run`.** Violet is selection.
- **Green for `send`.** Green is "passed".
- **yen-yen's floating square seal.** The console is ruled and flat; a full-height cell fits it.
- **Guessing the kind from the label at runtime.** A wrong guess makes a merge look like a link.
