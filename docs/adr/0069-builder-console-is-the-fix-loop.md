# 0069. The builder console is the fix loop; operator machinery is one click away

Status: Accepted (owner, 2026-11-24). Supersedes the builder sidebar part of
ADR 0027. Narrows how ADR 0058's second pillar (journeys) is surfaced; it does
not change the category or the pillars.
Date: 2026-11-24

Related: `apps/admin/src/lib/navRegistry.ts` (`BUILDER_CORE_NAV_PATHS`,
`CORE_NAV_PATHS`, `coreNavPathsFor`), `apps/admin/src/lib/labs.ts`,
`apps/admin/src/pages/DashboardPage.tsx`, `FixesPage.tsx`, `ConnectPage.tsx`,
`SettingsPage.tsx`, `ReportDetailPage.tsx`; ADR 0027 (sidebar follows the
vibe-coding cycle), ADR 0052 (the public surface leads with one job), ADR 0058
(one place to improve AI-built apps).

## Context

The owner said the console is over-engineered for its use case and hard to use
for the general public (2026-11-24). A fresh account walked from the landing
page (kensaurus+fresh1124, 2026-11-24) measured the problem:

- The first diagnosis arrives about 2 s after "Send test report" and reads
  well. Everything after it is heavy.
- On a brand-new app, Connect showed 555 words, 91 buttons and links, and 44
  tabs. Settings showed 689 words and 58 controls. Home showed 323 words, 45
  controls and 5 view tabs, with 8 mostly empty cards. Pipeline showed an
  8-stage factory: release trains, workers, pace.
- The Journey optimizer, a core builder page, does nothing until the user adds
  their own Firecrawl key.
- Over the last 90 days, 6 accounts outside the owner's signed up and 1 got as
  far as an SDK check-in. Usage data cannot rank pages yet, so the order below
  is judgment.

The 2026-10-20 audit already removed the Quick, Beginner and Advanced modes and
moved 20 pages into opt-in Labs. The page count was not the problem. The
operator's machinery sat on the builder's path: the pipeline, release trains,
the merge queue and CI concepts.

Sources (read 2026-11-24):

- The Vercel dashboard navigation redesign (2026-02-26) orders the sidebar by
  the most common workflows.
- PostHog's new UI (2026-11-11) replaced a long product sidebar with a short
  rail grouped by job.
- Sentry's new navigation (2025-06-05) was made because the old one "felt
  cramped".
- NN/g on progressive disclosure: pick the first-shown options by how often
  they are used, and keep to two disclosure levels at most.
- NN/g on empty states: say what will appear there and how to get it.
- NN/g on onboarding tutorials: contextual help works better than tours.

## Decision

- **The builder sidebar is the fix loop:** Home, Bugs, Fixes, Connect,
  Settings. Set up shows only until setup is done. Pipeline becomes the
  operator Lab "Pipeline". The Journey optimizer leaves the sidebar until it
  works without a key the user must bring. Its page, the Home "Pages" card and
  every link to it stay, so pillar 2 is still one click away.
- **The owner's account sees the builder sidebar by default.** Operator pages
  (Pipeline, CI runners, Ops, release trains) are one click away in Labs and
  ⌘K. Nothing is deleted, and every URL keeps working.
- **Home is one list of next actions.** "Needs you" comes first, one button
  per item. Builders get no view tabs. The other views move under Apps. Cards
  with no data stay hidden until they have something to show.
- **Fixes is a list of fixes.** Release train, merge queue, "Decide for me"
  and the stopped-reasons breakdown move into one collapsed "Automation"
  section.
- **Connect is one step at a time, driven by state:** report button, then
  editor, then GitHub. The editor picker leads with three common clients plus
  "Other".
- **A bug report has one primary action:** copy the fix prompt, or open it in
  the editor. The diagnosis evidence graph and the pipeline strip start
  collapsed.
- **Done is measured.** Re-run the fresh-account walk. Targets: Connect under
  200 words, under 30 controls and under 10 tabs; Home under 20 controls with
  no tabs; no console errors. Activation is the first real report diagnosed,
  read from `setup_funnel_events`.

## Rejected

- **Bringing back a beginner/advanced switch.** The 10-20 audit removed it,
  and NN/g on modes warns that features hidden behind a mode are hard to find
  again.
- **Deleting operator pages.** The owner runs 10 apps on them. They move, they
  are not removed.
- **A product tour.** Contextual help and honest empty states instead.

## Consequences

- ADR 0027's numbered cycle remains for the operator view; builders see the
  shorter loop.
- `docs/admin` pages that walk through the sidebar must follow the new order.

## Amendment 2026-11-30: Screens joins the sidebar

Owner, 2026-11-30: screenshots of the apps were being exported by hand and
pasted into another tool for review, while UX runs and the scorecard sat in
Labs under developer names. The builder sidebar becomes Home, Bugs,
**Screens**, Fixes, Connect, Settings. `/screens` is one page for one job:
add an app's screenshots (drop a folder; the console session uploads them,
as ADR 0073 allows), see every screen laid out by section with Claude's
review beside the picture, download them all as a zip, and open any past
check. It reads the UX scorecard (ADR 0067) and adds no new rubric.

## Amendment 2026-12-02: Security joins the sidebar

ADR [0095](0095-security-check-for-supabase-apps.md) (owner-approved): the
builder sidebar becomes Home, Bugs, Screens, Fixes, **Security**, Connect,
Settings. `/security` is one page for one job: find what the app's Supabase
data leaves open, fix it, and prove it closed.

## Amendment 2026-12-11: the person's own gates lead Needs you

Review r7 S5 (lead, on the owner's delegation). The person's own gates (an authenticator app when something needs one, fixes shipped past a hold not read yet with the high-risk count, and Mushi Mushi's decisions waiting for an answer) lead Needs you in their own block, outside the five rows; the five rows keep their cost order. A gate that could not be read leaves its row out and the card says a check could not be read; it never reads as nothing to do.

## Amendment 2026-12-14: how it broke comes before the fix tools (Proposed)

Status: **Proposed**, from the owner's North Star spec 2026-12-14 (R1, T9), awaiting owner
acceptance. Serves promise N7.

The bug page keeps one primary action, and the diagnosis map stays closed. What changes is the
order under the status bar and the title. **Felt · Broke · Saw** comes first, then Category and
Severity as small labels derived from the breakdown. Below those, "Why Mushi Mushi thinks this"
stays closed. The fix tools follow in their old order: the open fix PR's bar, the diagnosis card
with the fix prompt, the triage row, and the pipeline strip. Before this, the strip sat under
Severity, Category and the fix tools, so a person read the fix before they read how the
experience broke. `ReportDetailPage.order.test.tsx` holds the order in the rendered page.

## Amendment 2026-12-14: one top level, no "More pages" (Proposed)

> Superseded 2026-12-18 by ADR [0148](0148-the-sidebar-follows-the-job.md): the top level now follows the job
> (Home | Bugs, Signals | Fixes, Sign-offs | Screens, Health, Promises | Settings), and each page's place is its
> registry `navGroup`, not its cycle section. 0148 answers the four owner questions below.

Status: **Proposed**. From the owner's North Star UI spec (2026-12-14, §1.1 A3, §6 P3), awaiting
owner acceptance. Until the owner accepts it, the Accepted text above still states the intent. The
code on `feat/console-ui-nav` implements this proposal so it can be judged in the console.

Finding A3: the sidebar had more than 40 entries (the core rows plus "More pages") and no entry for
the promises. The spec's top level is Promises · Sign-offs · Reports · Fixes · Signals · Screens ·
Health · Settings, with every other page under one of them.

- **The top level is Home, then the spec's eight rows**, in the spec's order
  (`TOP_LEVEL_NAV_PATHS`, navRegistry.ts):
  - **Promises** `/promises`;
  - **Sign-offs** `/sign-offs`;
  - **Bugs** `/reports`;
  - **Fixes** `/fixes`;
  - **Signals** `/reports?view=signals`. This is the existing Signals tab of Bugs. No new route. (Changed by the 2026-12-15 amendment below: `/signals`.)
  - **Screens** `/screens`;
  - **Health** `/checks`. The Checks page is renamed Health, and "Checks" stays a search alias.
  - **Settings** `/settings`.
- **Two Accepted placements change:**
  - **Security** (amendment 2026-12-02, ADR 0095) leaves the top level for Health › Your app.
  - **Connect** (the original decision) leaves it for Settings › Set up & connect.
- **"More pages" is gone.** Every other page sits under one top-level row, chosen by its cycle
  section (`SECTION_PARENT`, sidebarTree.ts). That makes each page's place a rule, not a list:

  | Section | Parent | Pages (today) |
  |---|---|---|
  | Set up & connect | Settings | Set up, Connect, Integrations, Editor agents, Agent skills |
  | Find & sort bugs | Bugs | Bug clusters, Voice reports, Spam & abuse, Journey optimizer |
  | Fix | Fixes | Code map, UX runs, Improvement runs |
  | Verify | Health | Your app (Security, Scheduled tests, First-time user test, Personas, User stories, Full-stack audit, App blueprint, Design system, Content checks); Builds & tests (CI runners); Mushi Mushi itself (Mushi Mushi health, Providers, Triage grading, Lessons, AI prompts) |
  | Ship & watch | Health | Apps, Releases, Ops, Reporter updates, Research |
  | Account | Settings | Spend credits, Team, Manage apps, Processing jobs, Tester rewards, SQL query, All users |

- **What stays the same:**
  - A row folds open while you are on one of its pages.
  - A dot on a folded row names what under it needs you (it used to sit on "More pages").
  - Labs still pin a page into their own group.
  - The Checks Lab is retired: Health is top level now.
- **Nothing else moves:**
  - No URL changed, so no redirect was added. Old links, the `/fixes?view=holds` redirect and
    the hub redirects work as before.
  - Operator-only and super-admin pages are gated exactly as before.
  - Help & support stays in the footer.

Owner questions:

1. **Home.** The spec's list leaves Home out; the owner's Home mockup puts it first. It is kept as
   the first row. Should Home leave the sidebar (and be reached from the brand or a hero link)?
2. **"Reports" or "Bugs".** The spec's text says Reports, while the Home mockup and every page
   heading say Bugs. The row keeps "Bugs". Rename the page to Reports?
3. **Security and Connect.** Both were Accepted top-level rows (Security by the owner's amendment of
   2026-12-02). Is Health › Your app and Settings › Set up & connect right, or should either stay
   top level?
4. **Bug clusters, Voice reports, Spam & abuse and the Fix tools** sit under Bugs and Fixes (their
   "hubs", spec P3). The spec named only Health and Settings. Keep them there?

## Amendment 2026-12-15: the spec corrections of review r4 (Proposed)

Status: **Proposed**. From the owner's review r4 of the North Star UI (2026-12-15, §4), which corrects
the owner's own spec of 2026-12-14. Awaiting owner acceptance; the code implements the corrected spec
so it can be judged in the console.

| Where | Before | Now |
|---|---|---|
| §3.1 Meets target | every measured number meets its target | every number **with a target** is measured, and meets it |
| §3.1 states | six | six, plus **Partly checked** (the checked part meets, the rest is not checked yet) and **Too few to judge** (a value on fewer rows than it can be held to) |
| §3.1 one rule | Home, Promises and Judge each had their own state words | one function (`apps/admin/src/lib/promiseTiles.ts` promiseTile) for all three |
| §3.4 verification | one check per batch | one check per batch of **low-risk** fixes only; a high-risk or unknown-risk fix is decided on its own, and its "fine" is a read only when its diff was opened first (else it is recorded as acknowledged, not read) |
| §3.4 reading time | one floor times the count | the sum of each fix's own reading time ("at least 8½ hours") |
| §3.4 high risk | every high-risk path alike | three tiers; Home leads with tiers 1–2 (sign-in, money, data, server code; dependencies, deploy config); a check's own baseline (tier 3) is listed, never the lead |
| §3.5 right edge | days of 30 | days of the **watched** days ("0 of 6 watched days") |
| §4 population | two values | three: `your_users`, `everyone`, `all_activity`, said by one function (`apps/admin/src/lib/population.ts`), with what the window counts back from |

- **Signals** is its own route, `/signals`, headed Signals (`/reports?view=signals` redirects).
- **N6's verified-person targets** are the owner's to set, on Promises (owner only). Until set, the
  numbers read Needs you, "no target set by the owner"; nothing picks a number for the owner.
- **Sign-offs** has "Revert it": a reason and a fresh check, then the console's one revert path opens
  a revert pull request.
