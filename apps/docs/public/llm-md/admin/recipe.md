# App blueprint

Source: https://kensaur.us/mushi-mushi/docs/admin/recipe

---
title: App blueprint
description: The App blueprint page in the Mushi Mushi console shows what this app is built from, the state of each part, and the draft pull request a change opens.
---

# App blueprint

**Route:** `/recipe` (sidebar: **Health › Your app › App blueprint**; formerly Recipe)

**First on the page:** the overall state and **Next step**: the first box in the worst
state, its reason, a button to the page that fixes it and **Show how to fix** for its
side panel. Boxes have a red (the check did not finish), amber (needs you) or green (OK)
edge; grey dashed boxes are not checked or not set up, never a pass.

> **Scenario:** A fix should follow this app's own tokens and tables, and you are not sure what is connected. Open App blueprint and start with the card marked **Needs you**, then a red **Not checked** (its check did not finish).

App blueprint is the Mushi Mushi console screen for one project's recipe: what the app is made of, and whether each part works. With no project selected it says **No project selected**. How the recipe is stored is on the [App recipe](/concepts/app-recipe) concept page.

---

## Refresh and status

**Refresh** reads the repo again — the recipe file, design tokens, CI builds and environment variable names — and reloads this page. A failure shows the reason. Until the recipe loads, the page says **Composing the recipe…**. A load error names the app recipe and offers a retry.

The page opens on one status line: a plain sentence on the worst thing on the page, up to three numbers (risk checks not met, dependencies with known holes, blueprint parts to check) and one button that fixes it:

- dependency holes lead with **Fix all holes: copy prompt**, one prompt for your editor that makes every upgrade;
- another failed risk check leads with its **Copy fix prompt**;
- a check that could not finish, or no result yet, leads with **Run checks**;
- with no risk problem, the first blueprint card that needs a look leads with **Show how to fix**.

The blueprint card under the risk checks has two sides:

- **Blueprint** is the worst state of the cards. When that state is a problem, it names those parts. **OK** and a part that is not set up are not named as problems.
- **Recipe file** says the page is built from what Mushi Mushi already sees when `mushi.recipe.json` is missing, and tells you to add that file at the repo root to declare design tokens, deploy targets and budgets. When the file is present, the card shows its path, the short commit and when it was read. Problems in the file are listed: fix them in the repo, then press Refresh.

---

## Diagram and list

**Auto**, **Diagram** and **List** choose the layout. Auto shows the diagram, and the list below 768 px or when the browser asks for reduced motion. The line beside the control says to click a card for what is wrong and how to fix it.

Both layouts show the same eight parts, in four lanes. A part the server left out still appears, as **Not checked**, and says to press Refresh.

| Lane | Cards |
|------|--------|
| **Sources** | Database schema, Design system, Pages and user flows |
| **Build** | Automated checks, CI builds |
| **Deploy** | What is live |
| **Runtime** | Environment variables, Connected tools |

Cards do not move on the diagram. If the column is narrower than the lanes, the page says to drag the diagram sideways or switch to List. Each card shows its state, a one-line reason, when it was last checked, and whether problems are open. List cards also show how that part is checked and up to three facts. A card with a link opens the page that owns that part.

---

## What "not connected" means

The stored state `not_connected` is labelled **Not checked**, like every part with no proof either way. Nothing is configured for that part. It is optional, and the card says how to set it up. The check line reads **Nothing to check until it is set up**. It is not a pass and it is not a failure. On **Problems**, Mushi Mushi says it cannot say yet whether anything needs fixing.

| Label | What the card means |
|-------|---------------------|
| **OK** | Checked recently, and nothing needs fixing. **OK** with no check time is shown as **Not checked**. |
| **Needs you** | Something does not match what the app expects. The reason says what and how to fix it. |
| **Not checked** | No proof either way. The check line says which: **Never ran**, a check time (the result is old or could not decide), **Last check did not finish** (red edge), or **Nothing to check until it is set up**. Never a pass. |

The labels are the console's four check words (OK, Needs you, Not checked, Running), the same on every page.

---

## Side panel

With nothing selected, the panel says to pick a card. A selected card shows the name, state, check time, reason and how it is checked. **Close** clears it.

**What it is** loads the detail. Database schema lists tables (RLS on or off, column count) and what changed since the previous scan. CI builds lists recent workflow runs with their result and estimated minutes. What is live compares each deploy target with the default-branch head; no observation says **Not observed**, and no targets says **Not set up** and points at `deploy.targets` in `mushi.recipe.json`. Environment variables is a matrix of names: **Set**, **Missing**, **Set, not declared**, or **Not checked**. Values are never shown. An empty matrix says **Not set up** and points at the Change tab. Other parts show their fields. Design system also links to the design system page.

**Problems** shows the open count after a check. For **Not checked yet**, **Not set up** and **Check failed** it says Mushi Mushi cannot say yet whether anything needs fixing, and links to where those problems are listed.

**Change** is only on Automated checks, Environment variables, and Pages and user flows. You edit the files read from the branch, press **Preview diff**, then **Open draft PR**. The preview writes nothing. Changes ship only as a reviewed draft pull request: one draft with exactly that diff, left in draft so CI does not run until you mark it ready, and nothing on the default branch changes until you merge. An open Mushi Mushi draft for the same change has to be finished or closed first. Owners and admins of the project's team can open the PR; anyone else can still preview it.

---

## Risk checks

**Risk checks** comes right after the status line: store rules, an expiring domain, a broken privacy link, a known hole in a dependency. Each check that is not met is one row, worst first: a status mark (▲ error, ◆ warning, ○ could not finish), its name, one line of cause and its own fix (**Copy fix prompt**, or **Run again** for a check that could not finish). More than three findings fold under the row.

Known holes in dependencies are one table: package, installed version → the version that fixes it, the hole count as a bar, and the row's fix. **Fix in a PR** opens the bug report Mushi Mushi filed for that upgrade, where the Fix button opens a pull request; a row with no report yet has **Copy prompt**. **Fix all: copy prompt** sits on the check's row. Development-only packages are greyed and sorted last. Past ten rows, **Show N more**.

Checks that never ran are under **not checked yet (not a pass)**. Passing checks are in their own disclosure. **Run checks** starts a run and tells you to refresh in a minute. Mushi Mushi's own setup checks are linked to [Full-stack audit](/admin/fullstack-audit) instead of being repeated here.

---

## Related

- [App recipe](/concepts/app-recipe) — the concept behind this screen, including `mushi.recipe.json`
- [Full-stack audit](/admin/fullstack-audit) — Mushi Mushi's own setup checks
