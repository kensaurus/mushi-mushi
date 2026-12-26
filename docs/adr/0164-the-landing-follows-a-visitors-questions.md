<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0164. The landing follows a visitor's questions, on one line

Status: Accepted 2026-12-25 (Kenji, after seeing pictures of the new page: "this is good", and on the order:
"sure reorder as per logically then. keep it humanized and easy to follow")
Date: 2026-12-25
Serves promise: N1 (ADR [0131](0131-the-experience-promise-and-seven-promises.md): intent first)
Amends: the section order below "How it works" in ADR [0056](0056-lead-with-what-breaks-in-the-live-app.md) and
[0150](0150-the-homepage-shows-a-diagnosis-first.md). What 0150 decided stays: the diagnosis follows the hero, the
hero has one action, the install box follows the diagnosis.

## Context

The homepage had 18 parts. Three of them told who makes it and for whom, and the film of a real bug stood far from
the question it answers.

## Decision

1. **The order is the order of the questions.** What is it, what do I get, how do I add it, does it work on a real app,
   how does it go for me, will my customers use it, what does it need and cost, with links to what happens to the data,
   who makes it, more questions, start. Both languages have the same order, and a test holds it.
2. **"Who makes it" replaces three sections** ("Who it's for", "Why I built it", "What this is"). Who it is for has
   its own page, linked from there.
3. **The promise is one sentence on the page.** Its seven parts open on a click.
4. **One real bug is told as it went** (`LandingStory`): from one of Kenji's own apps, with the two fixes that were
   stopped, how long it took, that our own test wrote the report, and that nobody has confirmed the fix. Days and sizes
   come from the record and the pull requests. The screens are drawings and say so. No report id, no name.
   `/proof` keeps its own promise never to show report text: that page counts all reports, this one tells one of ours.
5. **The page promises only what every visitor gets.** Without a connected repo a diagnosis comes from the report alone,
   so the first sentence says "works out the likely cause", and "names the file and line" stands with "connect your
   GitHub repo". The one sentence of ADR [0075](0075-sell-the-diagnosis-three-rings-diagnose-only-by-default.md) is
   not changed here.
6. **One line runs through the page** (`PageWay`). Under the hero the bug falls off it. It climbs, a piece at a time,
   while the page explains the fix. At the end the line is level and runs into the seal, 虫, which means "bug".
   It is a still drawing in the page's HTML. Where the browser supports it and the reader has not asked for less motion,
   the bug walks each piece as it crosses the window: CSS only, `transform` only, each piece on its own, with no hold on
   the scroll ([MOTION.md](../MOTION.md), rules 1, 2 and 4).
7. **Little is loaded early.** The first heading has a font file with only its own letters, and no font is preloaded:
   on a slow phone that held the first words back. Each file loads when one of its letters is drawn, and a system face of
   the same size stands in until then.

## Consequences

- New words in the first heading, or a new Japanese heading, can need a new font file. A test names the missing letters;
  `apps/docs/tools/fonts/build.py` makes the file.
- The closing button comes before the list of further links, so the last thing asked is one thing.

## Rejected

- **One tall drawing beside the text.** A phone has no margin for it, and it breaks when an answer is opened and the page
  grows.
- **The install box at the end.** 0150 put it after the diagnosis, and Kenji saw it there on the pictures.
