<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0153. Bugs fill the window, and an open bug stays beside its list

Status: Accepted 2026-12-23 for Bugs. Kenji, that day, after the built before-and-after page: "looks so much
better and cleaner... please make sure all components are enhanced too". That is the approval ADR
[0149](0149-the-look-changes-only-after-draw-compare-approve.md) §2 asks for, for Bugs. Every other page is
built on a branch and shown to Kenji first, and goes live after that.
Date: 2026-12-23
Amends: ADR [0125](0125-one-page-width-and-one-card-grid.md) §1, ADR
[0147](0147-one-level-of-panel-and-text-in-three-steps.md) §1, and rule 3 of
[one job per view](../design/one-job-per-view.md). Leaves the places of ADR
[0148](0148-the-sidebar-follows-the-job.md) as they are.
Amended by [0158](0158-on-a-phone-the-console-is-edge-to-edge.md) (2026-12-24) §3: on a phone the title has the
top line and the views stand under it.
Serves promise: N5 (ADR [0131](0131-the-experience-promise-and-seven-promises.md): respect body and habit)

## Context

Working through bugs is going back and forth between a list and one bug. Today opening a bug replaces the
list. Coming back loads it again from the top, and the row you were on is yours to find.

The page also spends its first screen on itself. At 1440 × 900 the first bug starts 246 px down, at 1024 px
398 px down, and on a 390 px phone about 728 px down, where the page also scrolls 88 px sideways
(measured on invented data, 2026-12-23).

## Decision

1. **Bugs is one page of panes.** `/reports` is the list and `/reports/:id` is the same list with that bug
   open beside it. Each pane has its own scroll. The list stays mounted, so its rows, its ticks and its
   place are kept. The addresses do not change; the list's filters stay in them. Where both do not fit, the
   open bug has the page and "Back to bugs" returns to the same place in the list.
2. **The frame is a property of the route.** `pageFrameForPath` in `apps/admin/src/lib/pageLayout.ts` says
   `panes` for these two addresses and `page` for every other. A `panes` page gets no padding, no width cap
   and no scroll from Layout; each pane pads itself with `PANE_PAD`, the same steps every page uses.
3. **One line on top.** The states, the severities and the two ways to add a bug share one line. The page's
   name is in the sidebar and the breadcrumb, so on a wide screen only screen readers hear it again.
   "Fix first" is one line at the foot of the list.
4. **The keyboard follows.** Opening a bug moves the keyboard into it, and closing it moves the keyboard back
   to its row. Esc closes the innermost thing first. In the list the arrows, j and k walk the rows; in the
   bug j and k are the next and the previous bug, and the arrows scroll.
5. **The person sets the width.** The line between the panes drags, or moves with the arrow keys, and is
   remembered in that browser.
6. **The open bug reads like the panel beside the list.** The title, how far it is as the five steps, one
   line and one button, the facts, then what is going on and why it broke, a shaky cause marked "low
   confidence". The state is a word of its own only when the steps do not say it. Then Felt · Broke · Saw,
   which stays above Severity, Category and every fix tool. The diagnosis card keeps the suggested fix and the
   steps and does not repeat the cause. Felt · Broke · Saw takes three columns only when each gets 220 px: the
   pane's width decides, not the window's. The button is still the server's next step, "Copy the fix prompt"
   for a diagnosed bug (ADR [0069](0069-builder-console-is-the-fix-loop.md)), drawn as
   the panel's (ADR 0147 §7). A viewer sees no button the server would refuse.
7. **The narrow sidebar has words.** Each icon has its name under it, and the pages under a page open beside
   its row, by hand or with the Right arrow. The wide sidebar stays the default.

## What changes in the rules, and why

- **ADR 0125 §1, "Layout gives every console page `w-full max-w-[min(100%,160rem)] mx-auto px-4 sm:px-5
  xl:px-6 py-4`".** Not for a `panes` page: two panes with their own scroll cannot sit inside one padded
  page that scrolls. Every other page keeps it.
- **ADR 0147 §1, "A top-level section is a white panel on a grey page: a 1 px edge, 6 px corners".** A pane
  is that one panel, drawn to the window's edge, so it has no corners and no grey around it. Nothing inside
  it draws a box, as today.
- **One job per view, rule 3, "Detail and decisions open in a drawer".** On Bugs the detail opens in a pane.
  Dismissing, closing as fixed and the checklist before a fix stay dialogs and drawers. Other lists keep the
  drawer until they are drawn and approved.
- **`no-page-root-padding`** has its documented exception for a split-pane page used once, in `ReportsPage.tsx`.

## Consequences

- Built on a branch and proposed, not accepted; each goes live only after Kenji has seen it:
  - The fix queue (`/fixes`) is built the same way, with the fix in hand beside the list and Supervision as a
    line at its foot. Its other views stay pages that scroll, but all five views are the page's top line, at
    one height, so changing view does not move the page. That amends ADR
    [0066](0066-hub-view-tabs-sit-under-the-page-title.md) §1 for this hub only (`viewsOnTop` in
    `lib/pageHubs.ts`): the page's name is in the sidebar and the breadcrumb, and on a narrow screen the
    title is still drawn above the views.
  - Signals (`/signals`) and Sign-offs (`/sign-offs`) are built the same way: one line per row, the one in
    hand beside the list with its buttons, and a line at the list's foot for what is collected (Signals) and
    for the random sample (Sign-offs). `components/split/PaneBody.tsx` and `lib/usePaneList.ts` are the one
    shape and the one rule for all three lists. Where one pane fits, both keep their rows with buttons.
  - Screens (`/screens`) is built the same way: the numbers, the problems and the map are the list, the
    problem or the screen in hand is read beside it, and "This check" (what it covered, how it compares, the
    download) is the line at the list's foot. Where one pane fits, a screen's review opens above the map.
  - Spam & abuse (`/anti-gaming`) and Reporter updates' Sent tab (`/notifications?tab=inbox`) are built the
    same way: the devices, with "Recent events" as the line at the foot, and the updates sent. Their other
    tabs, Bug clusters and Tester rewards stay padded pages, with their tabs in the page's top line.
  - Home keeps its order and its parts.
  - The page's numbers share one panel (`KpiRow`, `StatGrid`), and panels that belong together are one panel
    with hairlines (`PanelGroup`), on every page that uses them.
- A bug page that fails to draw leaves the list usable: it has its own error boundary.
- The status banner, the notices and the two forms sit in the list's pane and scroll with it.

## Rejected

- **A drawer over the list for the whole report.** The report is long and has forms of its own; over the
  list it hides what the person goes back to.
- **New addresses for the split.** Links already sent would point at a second page for the same bug.
- **The narrow sidebar as the default.** It shows more of the list, but a new person could not read the
  icon-only one (2026-11-24). With words that reason is weaker; it stays Kenji's choice.
