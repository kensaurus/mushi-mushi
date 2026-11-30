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
| Numbers at the top | How many screens, the typical score with how many need work, are OK with problems or are good, the serious problems, and the problems seen on 2 or more screens |
| Compared with | How many screens got better or worse since the last check of the same kind (same platform and screen size) |
| Fix these first | The five problems to fix first: serious ones first, then the ones seen on the most screens |
| The map | Every screen, grouped by section (Home, Practice, Chat…), with its score. A screen that is the same as another is greyed out |
| A screen, opened | The picture beside Claude's review: what is wrong, whether it is serious, and the fix |
| Past checks | Every earlier check, to open and compare |

## How the numbers work

- **Duplicates are set aside.** Two screens with the same picture, or the same text and buttons, count once. The other one shows "Same as …" and is not in any number.
- **Typical score** is the middle score of your screens, out of 10. 4 or less needs work, 5 or 6 is OK with problems, 7 or more is good.
- **Not measured is left out.** A screenshot has no load time, so speed is not part of its score. Accessibility from the picture alone is reviewed, but not scored.
- **Serious** means a problem that misleads people or stops the screen working, and that Claude could see on the screen. Every other problem is "other". The map, the card and the review all count them this way.
- **Better or worse** only counts a screen whose score moved by 2 or more. Smaller changes are the same score read twice.
- **Same picture, same score.** A screen you add again unchanged keeps its review from the last 30 days instead of being reviewed again.

## Taking the screenshots

- **Android phone or emulator:** open each screen and run `adb exec-out screencap -p > home.png` in Git Bash. Name each file after the screen.
- **A capture script or Maestro:** the templates in `docs/templates/ux-native/` write a folder you can drop on the page, or upload from a terminal with `mushi-ux upload ./captures --platform android --score`.
- **A web app:** `mushi-ux scorecard --url https://your.app --sync` captures and reviews every page for you.

Each screen can carry a `facts.json` next to its `settled.png` (its route, title, visible text and buttons). With it, the review reads the screen's text as well as its picture.
