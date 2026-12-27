# Matching colors and sizes

Source: https://kensaur.us/mushi-mushi/docs/admin/design

---
title: Matching colors and sizes
description: The Matching colors and sizes page lists the files with hard-coded styles, your tokens, contrast pairs and a drift score. Token and rule edits open a draft PR.
robots:
  index: false
  follow: true
---

# Matching colors and sizes

**Route:** `/design` (sidebar: **Improve › Your screens › Matching colors and sizes**, for Mushi Mushi operators only; formerly Design system)

The Matching colors and sizes page in Mushi Mushi reads the token files `mushi.recipe.json` points at and shows them for the active project, with the places where your code has drifted from them. It is the design plane of the [app recipe](/concepts/app-recipe).

**Tokens** and **Directions** switch the view. Directions is `?view=directions`.

With no token files read yet, the page is one step: point Mushi Mushi at the files where your colours, spacing and fonts live (**Show me how** opens the recipe-file guide). When no repo is connected, it gives the reason.

## Tokens

The view is one list beside the row you picked. On a phone the list has the page, and a row opens in its place.

**First on the page:** one sentence that says how many places use a hard-coded style instead of your tokens and in how many files, and one button: **Copy fix prompt for all files**, or **Check for drift** when no check has run or the last one failed.

| Group | What is in it |
| --- | --- |
| **Files to fix** | One row per file, worst first, with the kinds of problem in plain words (off-token colour, off-scale spacing…) and how many of each. Twelve show at first. |
| **Checks** | **Drift check**, **Token files** and **Contrast**, each with **Needs you**, **OK** or **Not checked**, and why. |
| **Your design** | Colour, type scale, spacing, radius, motion and other tokens, CSS variables and components. |

A check that never ran or is more than a week old is **Not checked**, not OK. One that read only part of the code is never **OK**. Each row has its own address (`/design?item=contrast`), so you can send it to someone.

**A file** lists its findings under the rule they break: the line, the value, and the token to use instead, with **Copy fix prompt** for that file. Up to 200 findings of the newest scan are stored; when the scan counted more, the page says so.

**Token files** says where the tokens were read from (your repo, a CI push, derived data or a connector) and on which commit, then lists real problems: invalid JSON, an alias to a missing token, a token defined twice. Format notes, tokens in an older DTCG form that are still read correctly, are counted per kind with **Fix all: copy prompt**.

**Contrast** has an "Aa" sample for each declared pair, the ones that fail first, with the ratio, the ratio it needs, and Pass, Fail or Not judged.

**Your design** draws each token as what it is: swatches, lines of text in your font (with a Thai line when your app sets a Thai font), spacing bars and radius boxes. **Filter by name** looks through every kind. When the project has more than one token set, a switch above the group lists them and marks the active one.

## The drift check

The drift score is a whole number from 0 to 100, and lower is better. **0** means the scanned code follows the design tokens. A partial scan says that a size limit stopped it early, so the score covers only the files it read.

**Not scored** means no scan has run, the scan is still running, the scan matched no files, or no enabled rule had anything to judge. The line over time leaves those checks out and says how many. Density is findings per 1,000 scanned lines; for contrast it is the failing share of pairs.

**Check for drift** refreshes the tokens, then scans the repo in the background. The page shows when it is done.

**Send findings to agent** asks first, then opens one report per file for your coding agent, up to five files at a time.

**Drift rules** opens the rules: on or off, severity (Note, Warning, Error), allowed values, skipped files, and whether a rule is from your `mushi.recipe.json` or a Mushi Mushi default.

**When the score is too high** opens a 0–100 threshold and two switches, off until an owner or admin turns them on: **Fail mushi recipe check --push above the threshold** and **Start a fix for new drift above the threshold**. While Autofix is off for the project, no fix starts. Its spend and per-day caps apply.

## How an edit becomes a draft PR

Token edits and rule edits share one path: preview the diff, then confirm. Owners and admins of the project's team open the pull request. If editing is off, the page gives the reason once.

1. On a token, choose **Edit**, set the value (a colour token also has a picker), and **Add to queue**. The queue stays while you look at other rows. **Review and open PR** lists each path and its new value; **Remove** and **Clear queue** drop edits. For a rule, open the drift rules, change it and choose **Propose rules change**. Only the fields you changed are sent.
2. The preview shows each file, its additions and deletions, the unified diff, and any path left out, with the reason. Nothing is written yet.
3. **Open draft PR** sends that same diff. The page then links **Draft PR #N** on its branch. The pull request stays a draft until you mark it ready. **Discard preview** throws the diff away.

## Directions

**Directions** draws every art direction side by side from its own tokens: palette, computed contrast, type, a phone mock, assets and the drift score. Only the active direction is scanned. **Set active direction** and **Duplicate / edit direction** (a new folder name, an optional display name, and optional colour edits on the copy) use the same preview and draft PR.

## Related

- [App recipe](/concepts/app-recipe) — token files, contrast pairs, and drift rules (`/docs/concepts/app-recipe`)
