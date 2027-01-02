<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0177. Every step of the menu says what it is for

Status: Proposed 2027-01-02. Kenji approved a picture of the menu on a page inside a step (points 1, 3 and 4). The picture
does not show Home and All apps: point 2 is the builder's choice after the newcomer test below.
Date: 2027-01-02
Serves promise: N4 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Amends: ADR [0176](0176-the-menu-says-what-needs-you.md), point 3 (what a closed step shows, and the words over the folded
pages). The five steps, their pages, the order and every name stay as they are.

## Why

Only the open step said what it is for. A newcomer read "Ship" and thought of parcels. "More: 5 pages you open now and
then" named none of the five, so nobody found the page for spam. "Set up 0/4" stood at the foot of the menu, far from the
yellow row that says what to do first: two lists for one job.

## Decision

1. **The purpose of a step stands under its name, open or closed:** Know what is wrong, Get it repaired, Read and test
   what changed, See it live, Make the app better.
2. **On Home and All apps too, and there it takes the place of the page names.** With both lines, one
   newcomer found the grey lines too much and the other the "5 more, 4 more" in them, and 1 px was left under Settings on
   a screen of 900 px.
3. **The folded pages are named by two of them:** "Spam, Thank-you points and 3 more". The two shortest names, because two
   long ones take three lines. The page you are on is neither named nor counted there. A screen reader hears "More pages:"
   first. A press opens the line and never changes its words.
4. **The first setup step says its place:** "First: Name your app (1 of 4)". It is the place of the step, not the number
   that is done: a test report can tick step 4 before step 3. "Set up 0/4" left the foot of the menu. Set up is under
   Settings, as before.
5. **The room comes from the space between the rows,** not from the words or the size of the letters. With three rows in
   "Needs you" and any page open, the five steps and Settings are in view at 1440 x 900 (rule C14).

## Tested

Two newcomer agents for each version saw the same three pictures of the menu and got the same tasks. An agent stands in for
a person here, and each row is two runs. It is not user research.

| | Before | After | Purpose and page names |
| --- | --- | --- | --- |
| "Somebody floods you with nonsense messages" | a guess, 2 of 5 sure | Spam, 4 and 5 | Spam, 4 and 4 |
| "Look at a change and try it before customers get it" | Check, 4; trying it out 2 | Check, 5; trying it out 3 | Check, 4 |
| How far is the setup? | 0 of 4, "I nearly missed it" | step 1 of 4 | step 1 of 4; "or one is done?" |
| "The shop is down" | Catch, 3; "I hesitate over Alarms" | Catch, 4; Alarms not mentioned | Catch, 3; "I hesitate over Alarms" |
| Too much | "5 more, 4 more, 10 more tell me nothing"; two to-do lists | "Needs you" and the steps both say where to start | the grey lines; "5 more, 4 more" |

## What gets worse

- "Alarms" is to be read only while Ship is open. Nobody pressed it first before either, but it was a second thought.
- The menu is up to 8 px longer on a page inside a step, folded or opened by hand. Folded, it scrolls no more than before
  for people who are no operators; for operators up to 8 px more.
- With an open setup step that takes two lines and counts over 100, the longest pages push Settings 8 px out of view at
  900 px. Before it was 14 px.
- The arrow of the folded line points right, and newcomers are not sure whether it opens more rows or another page.

## Not chosen

- **Smaller letters, or one line for "Read and test what changed":** the words are there to be read.
- **The first two pages in the menu's order:** on Catch they are "Same bug, many reports, Trouble nobody reported", three lines
  in which a comma belongs to a name.
