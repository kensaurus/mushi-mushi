# Screens

Source: https://kensaur.us/mushi-mushi/docs/admin/screens

---
title: Screens
description: Every screen of your app on one map, with Claude's review beside each. Drop a folder of screenshots, download them all, and compare with the last check.
---

# Screens

**Route:** `/screens` (sidebar: **Screens**, between Bugs and Fixes)

> **Scenario:** You shipped a release. You want to see every screen of the app
> in one place, know what looks wrong or confusing, and check that last week's
> fixes made things better.

- Press **Choose a folder** (or drop one) with your app's screenshots. The same picture twice is kept once.
- Press **Review with Claude**. Each screen gets a score and a list of problems with fixes. The cost cap is shown before you press it.
- Click any screen on the map to read its review next to the picture. **Download all (.zip)** saves every screen.

## What you see

| Part | What it tells you |
| --- | --- |
| Numbers at the top | How many screens, the average score and how it moved since the last check, the serious problems, and the problems that repeat across screens |
| Fix these first | The repeating causes, worst first. One fix lifts every screen listed |
| The map | Every screen, grouped by section (Home, Practice, Chat…), with its score |
| A screen, opened | The picture beside Claude's review: what is wrong, how serious, and the fix |
| Past checks | Every earlier check, to open and compare |

## Taking the screenshots

- **Android phone or emulator:** open each screen and run `adb exec-out screencap -p > home.png` in Git Bash. Name each file after the screen.
- **A capture script or Maestro:** the templates in `docs/templates/ux-native/` write a folder you can drop on the page, or upload from a terminal with `mushi-ux upload ./captures --platform android --score`.
- **A web app:** `mushi-ux scorecard --url https://your.app --sync` captures and reviews every page for you.

Each screen can carry a `facts.json` next to its `settled.png` (its route, title, visible text and buttons). With it, the review reads the screen's text as well as its picture.
