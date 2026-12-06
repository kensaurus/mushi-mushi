# 0081. Console lists are rows on one surface, and a page's numbers are one line

Status: Accepted 2026-12-02 at the owner's request ("fixes uiux is so badly
done. so much wastes space, so much floating elements and containers and
texts, design is really bad and not minimally dense"). The owner reviews it
after deploy. Supersedes decision 5 (StatCard tiles for a page's numbers) and
the first bullet of decision 7 ("The overview is four big-number tiles") of
[0078](0078-the-console-reads-at-14px-with-one-header-and-card-per-topic.md),
and its desktop target floor (28 px → 32 px). 0078's type scale (14 px body,
13 px secondary, 12 px metadata), its one page header and its phone targets
stand. [0077](0077-labels-are-a-dot-and-a-word-not-a-tinted-box.md) stands.
Partly superseded 2026-12-02 by [0099](0099-the-console-is-flat-ruled-and-dense.md):
decision 1's one `Card` per list (the rows now sit under the section's rule).
Superseded in part 2026-12-06: zero-only strips hide until data, per the owner's sieve
rule ("we should not make mushi a garbage collector"). A page's number line whose numbers are
all zero renders nothing, so the page's empty state comes first (Cost, Compliance, All users,
Triage grading, Notifications, MCP, AI prompts). Lines that carry facts other than counts
(Billing's plan and seats, SSO's plan and domains, notifications that are off) stay.
Pinned by `apps/admin/src/components/ui/snapshot-strips.test.tsx`.
Date: 2026-12-02

Related:
- Primitives: `apps/admin/src/components/ui/stat-line.tsx` (`StatLine`),
  `components/ui/forms.tsx` (`Btn` `sm` is 32 px), `components/signal/MoreActionsMenu.tsx`
  (32 px trigger and items), `components/fixes/ProposedFix.tsx` (`bare`),
  `components/screens/ScreensFindingActions.tsx` (`compact`),
  `components/reports/ReportsFilterBar.tsx` (`embedded`, More filters),
  `components/reports/ReportsTable.tsx` (`bare`).
- Pages: Fixes queue (`pages/FixesQueuePage.tsx`), Bugs (`pages/ReportsPage.tsx`,
  `components/reports/ReportsKpiStrip.tsx`, `FixFirstQueue.tsx`, `ReportRowView.tsx`),
  Screens (`pages/ScreensPage.tsx`, `components/screens/ScreensCauses.tsx`).
- Docs: `docs/DESIGN-SYSTEM.md` ("Lists and numbers are dense").

## Context

0078 made the console readable for someone who is not an expert: 14 px body,
one header, white space between sections, big-number tiles. The next day the
owner looked at Fixes, Bugs and Screens at 1280 px and said they wasted space.
The screenshots showed that the space went to boxes, not to type:

- **Fixes.** Each "Needs you" item was a card holding a status, a title on two
  lines, a sentence, a row of buttons, and a second bordered box "Proposed fix"
  that often held only "Show agent log". Three items filled the screen. A
  sentence above the list repeated the section counts.
- **Bugs.** Four severity tiles 96 px tall with sparklines; a "Fix first" card
  listing the same three bugs as the table under it; a filter card with status
  chips, severity chips and five selects; then the table, with a hint bar of
  its own. Three bugs took a whole screen.
- **Screens.** Five stat tiles, then each cause in "Fix these first" took three
  lines: the title, the fix, then four buttons on a line of their own.

## Decision

1. **A list is one surface of rows split by hairlines.** A section is a heading
   and one `Card` holding a `divide-y` list. No card per row, and nothing
   boxed inside a row. A row has the state (dot and word) in a fixed column,
   the title on one line from `sm` up (the whole title on hover, two lines on a
   phone), and its one next step at the row's end. A second line, muted, holds
   the reason or the fix, cut to one line until the row is opened.
2. **A page's numbers are one line: `StatLine`.** "Last 14 days, not fixed: ●
   Critical 0 · ● High 0 · ● Medium 1 · ● Low 0". Each number is a label and a
   value at body size with an optional dot. A number that filters is a pressed
   toggle; one that opens a list is a link. What a tile's sub-line said is the
   hover text and is read after the value. A trend earns at most a 36 px line
   beside the count. `StatCard` stays for dashboards that chart many numbers;
   a page that only states a few uses `StatLine`.
3. **Say a thing once.** A sentence that repeats the section counts is for
   screen readers only. A "fix first" list that the table also shows is the
   worst one on a line (with "Open the worst") and the next ones behind a
   "Then N more" disclosure under it. A hint gets no bar of its own; it joins
   the pager line.
4. **Filters are the list's header.** On Bugs the filter row sits inside the
   list's surface, above the rows, and the rarely used selects (category,
   platform, SDK, where, from) are behind "More filters", which stays open
   while one of them is set. The filter bar is one element at one place in the
   tree, so a search that empties the list never remounts the field.
5. **Secondary actions go under More.** A row's main actions stay buttons
   (Screens: Confirm, Not a problem, Make it a bug). Copying an address and
   similar moves under `MoreActionsMenu`, with its test id kept.
6. **Targets.** `Btn size="sm"`, the More trigger and its items, and every new
   toggle are at least 32 px tall on a desktop and 40 px on a phone (0078's
   28 px desktop floor is raised).

## Consequences

- Measured on the 1280 px screenshots of 2026-12-02: a Fixes row is about 71 px
  from one row to the next (it was about 200 px with its "Proposed fix" box), and
  a Screens cause about 69 px (it was about 110 px, with its buttons on a third
  line; "Seen on" now ends the fix line so the title keeps line one). On Bugs the
  counts share the tabs' line, Fix first is two lines (the worst, then "Then N
  more"), and the filter header is two rows inside the list (the status and
  severity chips, then search, More filters and saved views); it was four tiles,
  a three-row card and a separate filter card. Bug rows stay 65 to 90 px: a row
  with a summary and chips still takes three lines.
- Titles cut to one line on a desktop. R2 (2026-11-18) had asked for two lines
  because one line cut titles mid-word; the whole title is on hover, in the
  row's preview and on the bug page. Phones keep two lines.
- Pages that still use `StatCard` tiles for three to five numbers should move
  to `StatLine` (or `StatLineSection`) when someone next touches them.
- Every `Btn size="sm"` on the console grows 4 px.
- The primitives hold for any project (owner, 2026-12-02: "work for every Mushi
  user and project"): checked on an app with no fixes and no Screens check, a
  one-screen check, All apps with eight apps, phone width and dark mode.
  `AppGroupSection` (every All apps page) now wraps instead of cutting the app's
  name, and its toggle and "Open →" meet the 32 px target.

### Amendments, 2026-12-02 (second pass)

- Page header: the title and its actions share line one; the purpose takes the
  full width under it, so it no longer wraps to three lines beside the buttons.
  The header sits 12 px over its tabs (it was 40 px). On a phone the purpose
  comes before the actions.
- Bug rows are two lines: the title with its source chip, then one cut line of
  path and chips. The summary moves to hover and the screen reader. Triage →
  and Fix → are the same quiet `sm` button on every row, with a dot in the
  intent's hue; the dot, not a filled block, says how urgent it is. The bug
  page keeps its filled Fix button.
- "Most bugs come from …" is a muted line inside Fix first, not its own card.
- Screens: the comparison with the last check is a muted end to the numbers
  line, the check's details one muted line, and Confirm / Not a problem / Make
  it a bug one small segmented control.
- (a) A `ContainedBlock` inside a `Card` draws no box of its own (no
  card-in-card): a muted one is plain content, a tinted one keeps a 2 px rule in
  its hue. Outside a card it keeps its box; `boxed` keeps it inside one. A
  modal, drawer or popover is never inside a card, even when its trigger is
  (`toBody` and `AnchoredPopover` reset it). The bug page's Before → After is
  two columns split by a hairline, not two boxes in its card. `DetailRows`
  follows `ContainedBlock`: inside a card its rows keep their hairlines and
  lose the box (`boxed` keeps it); the Branch & PR timeline is such a card.
  So is an open `DisclosurePanel`: the "Developer details" readouts on 36 pages
  draw no box inside it, and their endpoints (`EndpointCodeRow`) lose theirs.
- (b) The Compliance, Spend, SSO and Users snapshots are a `StatLineSection`
  (the section's name, its numbers on one line, how fresh they are), not tiles
  in a card. Accents become dots; the tiles' sub-lines and ⓘ become hover text.

## Rejected

- **Shrink type back to 12 px.** 0078's reason stands: the words were never the
  problem; the boxes around them were.
- **Restyle `StatCard` into a line everywhere at once.** It is used by about 30
  files, some of them dashboards where a big number is the point. A new
  primitive moves the pages that only state a few numbers.
- **Fold the severity chips into the stat line.** They count every day while the
  line counts a 14-day window; merging them would blur two different answers
  (live walk 2026-12-01, U2).
