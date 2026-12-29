# What it is built from

Source: https://kensaur.us/mushi-mushi/docs/admin/recipe

---
title: What it is built from
description: The page "What it is built from" shows the parts your app is made of, the state of each part, and the draft pull request a change opens.
---

# What it is built from

**Route:** `/recipe` (sidebar: **Check › What it is built from**; formerly App blueprint, and before that Recipe)

**First on the page:** one sentence on the worst thing, and one button that fixes it. Under it
is a list: risk checks that are not met, then the parts of your app, each worst first. Pick a
row and the pane beside it says what is wrong and how to fix it.

> **Scenario:** A fix should follow this app's own tokens and tables, and you are not sure what is connected. Open this page and start with the first row under **Parts of your app to look at**: a red **Not checked** (its check did not finish), then **Needs you**.

This is the Mushi Mushi console page for one project's recipe: what the app is made of, and whether each part works. With no project selected it says **No project selected**. How the recipe is stored is on the [App recipe](/concepts/app-recipe) concept page.

---

## The sentence on top

A plain sentence names the worst thing on the page. Beside it is one button:

- dependency holes lead with **Fix all holes: copy prompt**, one prompt for your editor that makes every upgrade;
- another failed risk check leads with its **Copy fix prompt**;
- a check that could not finish, or no result yet, leads with **Run checks**;
- with no risk problem, the first part that needs a look leads with **Show how to fix**. A part that was never checked is named too, but not as a warning.

When the pane already shows that check or part, the button is only there.

**Refresh** reads the repo again (the recipe file, design tokens, CI builds and environment variable names) and rebuilds this page. A failure says why. **Run checks** starts every risk check. The results show on the page by themselves.

---

## The list

| Group | What is in it |
|-------|---------------|
| **Risk checks to look at** | Every check that is not met, that could not finish, or that is only suspected, worst first |
| **Parts of your app to look at** | The parts that are not OK, worst first; the plan above the list shows all eight, and the fine ones are folded under **Parts that are OK**. The number at the right is every finding on them, the one **All checks in one list** shows for this page |
| **Risk checks not checked yet** | Never a pass. Folded until you open it |
| **Risk checks passing** | Folded until you open it |

The eight parts are Database schema, Design system, Pages and user flows, Automated checks, CI builds, What is live, Environment variables, and Connected tools. A part the server left out still appears, as **Not checked**, and says to press Refresh.

Each row and pane has its own address (`/recipe?item=env`), so you can send a link to one. **j** and **k** step through the rows. On a phone the pane takes the place of the list, with a way back.

**Diagram** draws the same eight parts in four lanes (Sources, Build, Deploy, Runtime) with what feeds what. A card opens its part in the list. If the screen is narrower than the lanes, drag the diagram sideways.

---

## What "not connected" means

The stored state `not_connected` is labelled **Not checked**, like every part with no proof either way. Nothing is configured for that part. It is optional, and the reason says how to set it up. The check line reads **Nothing to check until it is set up**. It is not a pass and it is not a failure: Mushi Mushi cannot say yet whether anything there needs fixing.

| Label | What it means |
|-------|---------------------|
| **OK** | Checked recently, and nothing needs fixing. **OK** with no check time is shown as **Not checked**. |
| **Needs you** | Something does not match what the app expects. The reason says what and how to fix it. |
| **Not checked** | No proof either way. The check line says which: **Never ran**, a check time (the result is old or could not decide), **Last check did not finish** (red mark), or **Nothing to check until it is set up**. Never a pass. |

The labels are the console's four check words (OK, Needs you, Not checked, Running), the same on every page.

---

## A part in the pane

The pane shows the part's state, check time, open problems and reason, a button to the page that owns it, **How it is checked**, its key facts, and what Mushi Mushi read:

- **Database schema** lists tables (RLS on or off, column count) and what changed since the previous scan.
- **CI builds** lists recent workflow runs with their result and estimated minutes.
- **What is live** compares each deploy target with the default-branch head. No observation says **Not observed**. No targets says **Not set up** and points at `deploy.targets` in `mushi.recipe.json`.
- **Environment variables** is a matrix of names: **Set**, **Missing**, **Set, not declared**, or **Not checked**. Values are never shown.

**More detail** opens the other fields.

**Change** is on Automated checks, Environment variables, and Pages and user flows. It opens a drawer: you edit the files read from the branch, press **Preview diff**, then **Open draft PR**. The preview writes nothing. Changes ship only as a reviewed draft pull request: one draft with exactly that diff, left in draft until you mark it ready, and nothing on the default branch changes until you merge. An open Mushi Mushi draft for the same change has to be finished or closed first. Owners and admins of the project's team can open the PR; anyone else can still preview it.

**Recipe file** says whether `mushi.recipe.json` was found, at which commit and when it was read, and lists every problem in it: fix them in the repo, then press Refresh. Without the file, the page is built from what Mushi Mushi already sees; add it at the repo root to declare design tokens, deploy targets and budgets.

---

## A risk check in the pane

Risk checks look for problems that never throw an error: store rules, an expiring domain, a broken privacy link, a known hole in a dependency. The pane says what is wrong and what the check prevents. It then lists every finding with its place and its fix. **Copy fix prompt** copies one finding for your editor, **Copy one prompt for all** copies all of them. A check that could not finish has **Run again**, and the raw error under **Details**. **Suspected** means Mushi Mushi worked it out from code or a missing setting and has not checked the real thing.

Known holes in dependencies are one table: each package with its installed version, the version that fixes it and how many holes it has. **Fix in a PR** opens the bug report Mushi Mushi filed for that upgrade, where the Fix button opens a pull request; a row with no report yet has **Copy prompt**. **Fix all: copy prompt** makes every upgrade. Development-only packages come last. Past ten rows, **Show N more**.

Mushi Mushi's own setup checks are on [Front to back check](/admin/fullstack-audit).

---

## Related

- [App recipe](/concepts/app-recipe) — the concept behind this screen, including `mushi.recipe.json`
- [Front to back check](/admin/fullstack-audit) — Mushi Mushi's own setup checks
