<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0174. The bar belongs to the page, the menu to the app, the team and you

Status: Accepted 2026-12-30. The owner, with a picture of the Bugs page: "side bar - show the plan below. show version of
console at the bottom of sidebar. header is too crowded - rethink the layout with sidebar - some things are duplicated."
Before and after pictures were made for the owner to look at.
Date: 2026-12-30
Serves promise: N4 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Amends: ADR [0148](0148-the-sidebar-follows-the-job.md) (what stands over and under the menu), ADR
[0173](0173-each-step-has-its-own-colour.md) (two lines of page names need a taller window)

## Decision

1. **The bar over a page holds the page:** its name, its views, its buttons, its link and its help. Search is the one
   thing of the console that stays there.
2. **Over the menu: the team, then its app.** One block, the bigger thing first. In the icon rail both stay as names.
3. **At the foot of the menu, two and two, each with a word:** Activity and Ask Mushi, Help and Report a bug. The icon rail
   keeps Activity and Ask.
4. **The plan stands under the account's name,** so both can be read whole. Before, the plan cut the name to four letters.
5. **The last line of the menu is the version of the console,** its date, and whether it is hosted. It left the account's
   menu, so it is said once.
6. **Beta is a tag, not a link.** Help was already the way to the same page.
7. **The public demo is not one of your apps.** The app list leaves it out, and its count does too, unless you have it
   open. Manage apps still has it.

A phone keeps its one header line (ADR [0158](0158-on-a-phone-the-console-is-edge-to-edge.md)). Its menu gains the plan
line and the version. A tablet's menu gains Activity, Ask and New, which it had nowhere.

## What gets worse

- In a window 720 px high the menu shows 48 px less of its pages (481 of 698 instead of 529). It scrolls as before.
- Under a closed step two lines of page names now need a window of 960 px instead of 832, so that Settings still fits at
  900.
- Activity and Ask are at the bottom left instead of the top right. Who knew the old place has to look once.

## Tried with a newcomer

On 2026-12-30 two AI readers who knew nothing of the console each got one version as pictures and nine jobs. How sure they
were of the right place, 1 to 5:

| Job | Before | After |
| --- | --- | --- |
| Which plan you pay for | 1 | 4 |
| The version of the console | 2 (not shown) | 4 |
| Ask the assistant | 2 | 4 |
| Search everything | 4 | 3 |
| Change the team | 3 | 4 |
| The same with the menu closed | 3 | 2, "it has no arrow and looks like a label" |

The bar was "crowded" before and "mostly calm" after. The name in the closed menu got its arrow back for the last line of
the table. Still unclear to both: "Report" in the bar beside "Report a bug" in the menu. One reader each, and no person:
this finds confusing places, it does not measure how many people are helped.
