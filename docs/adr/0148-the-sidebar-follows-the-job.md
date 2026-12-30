<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0148. The sidebar follows the job, and one field places every page

Status: Accepted 2026-12-18 by the lead, on the owner's request about the live console: "the side bar doesnt
make sense. what is keep pages in the sidebar... etc. also the grouping the ordering is weird - can you please
enhance thoroughly logically". The lead approved the tree below and answered its four questions.
Date: 2026-12-18
Serves promise: N4, N6 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Supersedes: the two Proposed 2026-12-14 amendments of ADR [0069](0069-builder-console-is-the-fix-loop.md) that
set the top-level order and placed every other page by cycle section (`SECTION_PARENT`). It answers that
amendment's four owner questions (below).
Amends: ADR [0027](0027-console-nav-follows-the-vibe-coding-cycle.md) (the cycle sections now name only the
stage chip; ⌘K groups and the breadcrumb follow the sidebar), ADR
[0075](0075-sell-the-diagnosis-three-rings-diagnose-only-by-default.md) §3 (Labs is no longer a separate sidebar
group: an optional page is shown or hidden in its own group) and the ADR 0027 amendment of 2026-12-06 (the
pages hidden while off are now "hidden until shown").

## Context

The rail read Home, Promises, Sign-offs, Bugs, Fixes, Signals, Screens, Health, Settings. That order follows
no story: Signals sat after Fixes, and the decision page came before the bugs it decides on. Under the rows, a
page's place came from its cycle section (`SECTION_PARENT`):

- Ship & watch (All apps, Releases, Ops, Reporter updates, Research) landed under Health.
- All of Account landed under Settings, so SQL query, Processing jobs and All users sat next to Team.
- The Journey optimizer, a scan of the live site, sat under Bugs.

The pin list in Settings (lib/labs.ts) had a second set of groups ("Team and reporters", "Several apps and a
team", …) that contradicted the rail. A pin copied a page into a "Labs" group and took it out of its parent,
so "Pages in your sidebar" switched pages that were already in the sidebar. The list ignored the viewer's
role, so a builder saw switches for SQL query and Processing jobs. The link to it read "Keep pages in the
sidebar…", with a literal ellipsis.

## Decision

1. **The top level follows the job.** Home | Bugs, Signals | Fixes, Sign-offs | Screens, Health, Promises |
   Settings. The bands are: what's wrong, fix and decide, is it live and working, set up and account. A thin
   rule sits above each band. It is a rule, not a box (ADR [0147](0147-one-level-of-panel-and-text-in-three-steps.md)):
   no heading, no fill, nothing nested. Promises closes the check band because Home already shows the promise
   tiles first.
2. **One field places every page.** Each registry entry names one `navGroup` (`NAV_GROUPS`, navRegistry.ts).
   The group decides the page's parent and heading in the sidebar, its heading in "Choose sidebar pages", its
   ⌘K group and its breadcrumb, so these can no longer disagree. A heading never repeats a page name.
   - Home: All apps (renamed from "Apps"), Ops.
   - Bugs › Sort & file: Bug clusters, Voice reports.
   - Bugs › Reporters: Reporter updates, Tester rewards, Spam & abuse.
   - Fixes: Code map, Lessons, Releases, Research, UX runs, Improvement runs.
   - Health › Tests: Scheduled tests, User stories, First-time user test, Personas.
   - Health › Scans: Security, Journey optimizer, Content checks, App blueprint, Full-stack audit, Design
     system.
   - Settings › Set up & connect: Set up, Connect, Integrations, Editor agents.
   - Settings › Account: Team, Manage apps, Spend credits.
3. **Operator is its own folded section, for operators only.** It holds Mushi Mushi's own machinery: Mushi
   Mushi health, Processing jobs, CI runners, Providers & AI routes, Triage grading, AI prompts, Agent skills,
   SQL query, and All users (super-admins only).
   - Operator-gated tools that act on the builder's own app (UX runs, Improvement runs, Research, Full-stack
     audit, Design system) stay in their job's group.
   - Operator is a section, not a page, so it is never a breadcrumb parent. A builder who opens /health by link
     never sees the word.
   - The Operator rows ask the nav-meta read for nothing, so an operator's sidebar costs the same read as a
     builder's.
   - No gating flag changed.
4. **"Choose sidebar pages" replaces Labs.** A switch shows or hides an optional page in its own group. It never
   moves the page.
   - Optional pages: Ops, Bug clusters, Voice reports, Reporter updates, Tester rewards, Spam & abuse, Code map,
     Releases, Research, UX runs, Improvement runs, Journey optimizer.
   - All are shown by default except Voice reports and Improvement runs.
   - The list shows only the pages this viewer may open.
   - Every page still opens by URL and from ⌘K.
   - The link in the sidebar reads "Choose sidebar pages", in full.
5. **Saved choices carry over.** Choices live in `mushi:sidebar-pages` and the account's `mushi_sidebar_pages`,
   and only choices that differ from a page's default are kept.
   - An old Labs pin (`mushi:labs`, `mushi_labs`) of a page hidden by default becomes "shown". Nothing is
     hidden by the migration.
   - Once the new key exists, the old one is never read again.
   - Ids that stopped being optional (apps, integrations, team, editor-agents, agent-skills, ai-prompts,
     processing-jobs, sql-query, ci-runners) are dropped. Their pages are always listed, so no row is lost.
6. **No URL changed**, so no redirect was added. ⌘K finds every page under its former names.

Answers to ADR 0069's 2026-12-14 questions:

1. Home stays first.
2. The row stays "Bugs".
3. Security sits under Health › Scans and Connect under Settings › Set up & connect.
4. Bug clusters, Voice reports and Spam & abuse stay under Bugs.

## Consequences

- `SECTION_PARENT`, `CHECK_SUB_GROUPS`, `checkSubGroup`, `paletteGroup` and lib/labs.ts are gone.
  `NAV_SECTION_META` only words the stage chip.
- `CHECK_GROUPS` is now `HEALTH_CARD_PATHS`, the flat card list of the Health page.
- The verification hub (`/health?hub=check`) tabs are Tests and Scans, plus Operator for operators.
- On the Health page, the CI runners and AI prompts cards show for operators. They were Labs, off by default,
  so a builder never had them, and still does not.
- Home now has a fold of its own (All apps, Ops). It opens on Home, as every parent opens on its own page.
- sidebarTree.test.ts pins the builder's whole tree and proves that every page has exactly one place.
  SidebarPagesPanel.test.tsx proves that each switch sits under its sidebar heading and that a builder gets no
  operator switch.

## Rejected

- **Making Apps, Ops, Releases and Content checks operator-only** (ADR 0075 §3 lists them in the operator
  ring). That is a permission change, out of scope here.
- **Every optional page hidden by default** (ADR 0075 §3, "Labs off by default"). It would empty most groups
  without warning. Use counts can retire pages one by one, as before.
- **A heading per band on the rail.** Nine rows read in four bands from a rule alone, and headings would add
  four rows.

## Amendment 2026-12-30: the empty search shows your own places first

Decided by the lead, on the owner's request that the header search finds everything. The empty search box no longer
lists every page by sidebar group. It shows what you opened last, then what people do most; the sidebar beside it
already lists the pages. Typing finds every tab and setting too: matches stand in one group, "Pages and settings",
above bugs and fixes. So decision 2 no longer sets the ⌘K group.
