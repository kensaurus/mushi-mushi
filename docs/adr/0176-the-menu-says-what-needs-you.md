<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0176. The menu says what needs you, and every step shows the way of a bug

Status: Accepted 2027-01-01 by Kenji, on a drawing of the menu, Bugs and What went live ("proceed with enhancement then")
Date: 2027-01-01
Serves promise: N4 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Amends: ADR [0168](0168-one-piece-of-ground.md) (the order of Home's list, and what the menu says under a closed step) and
ADR [0166](0166-the-menu-follows-a-bug-and-every-page-says-what-it-is-for.md) ("Right now" in the note),
and ADR [0158](0158-on-a-phone-the-console-is-edge-to-edge.md) (room for one more line over a phone page)

## Why

Developers said: too many tabs, and what they must watch or act on should be clear before they click. Three newcomer
tests showed the same. The menu had numbers beside page names that counted other things than Home did. Home put failing
code checks last and All apps put them first, so two pages gave two answers to "what do I do first?". Each page said how
its own things stood, and none said where a bug goes next.

## Decision

1. **"Needs you" stands at the top of the menu on every page.** It is Home's own list in Home's order, in words: three rows
   and "2 more things on Home" (four things are all shown, so nothing is counted away alone). The first says "First:" and is the one
   thing in yellow. Each opens the list that holds as many rows as its number says; `menuRowLands.test.tsx` has one case for each. No page in the menu carries a number. The
   narrow menu and the browser tab show how many things there are. A read that failed says so.
2. **Failing code checks on the main branch come first**, on Home, in the menu and on All apps. No fix can be trusted
   until they pass. The order is one list, `apps/admin/src/lib/homeFirst.ts`.
3. **A closed step is its name**, and while no step is open (Home, All apps, and a phone's menu with every step shut) also the names of its
   pages: "What went live · Alarms". Newcomers did not find Alarms behind the bare word "Ship". The open step shows the pages of a normal day. Its other pages stand under "More: 5
   pages you open now and then". "More" opens by hand. The page you are on is never
   hidden in it: it stands over it. So with the longest step open the five steps and Settings are in view on a screen of 900 px;
   rule C14 of `check-page-layout.mjs` measures it. Nothing is removed or
   renamed, and the search finds every page. One page alone is not folded away. Settings keeps its list.
4. **The pages of the five steps show the way of a bug in one line:** "3 open bugs → 0 being fixed → 8 live, not tried yet
   → 0 confirmed, last 30 days". These are Home's four numbers, by the same rule and the same reads. The one you are on
   is dark, and each opens the bugs it counts. Check has no number, so nothing is dark there. The line stays on a phone,
   on Fixes and when the note is hidden. It replaces "Right now", except where that says something else: Alarms, All checks
   in one list, Fresh docs for a fix, Trouble nobody reported, Rules for your agent, and Draft and review rounds.
5. **When a bug moved on, a dot walks that step** on the menu's line, once. It walks when being fixed, live or confirmed
   grew since the last look in this tab. A new bug, a number that fell and another app move nothing. Reduced motion: no dot.
6. **On Fixes the middle group says "2 fixes being written".** It said "being fixed", which in the line over it also counts the fixes
   that wait for you.
7. **One name for one thing.** "Changes to read" is the list of what went live without your OK, on Home, in the menu and on its
   page. "Possible security problems" says that nobody proved them. A bug that is open again after a live fix says "Came back" in every list and on its own page.
8. **On a phone the menu names the team and the app,** as on a wide screen. The app's line opens the header's list of apps.

## Which pages are of a normal day

Visits are sessions of our own console in the 30 days to 2027-01-01 that opened the page: 73 in all. Two of them opened
nearly every page, so they are left out. **These numbers are weak:** nobody in them is signed in to the count, so the owner's and
the test visits could not be taken out, and most pages have 0 to 3. They settle Bugs, Fixes, Security and What went live. For the rest the job
of the page decided: is it where today's work is, or where you go for one question?

| Step | In the menu (sessions) | Under "More" (sessions) |
| --- | --- | --- |
| Catch | Bugs (30) | Same bug, many reports (1), Trouble nobody reported (0), Report by voice (0), Answers to reporters (0), Thank-you points (1), Spam (1) |
| Fix | Fixes (24) | Rules for your agent (2), Code map (3), Fresh docs for a fix (0), Screen repairs (1), Draft and review rounds (0) |
| Check | Changes to read (3), Is it safe to ship? (6) | Robot tests (1), What people can do (1), All checks in one list (2), What it is built from (2), Front to back check (1) |
| Ship | What went live (9), Alarms (1) | none |
| Improve | Screen scores (5), Experience goals (2) | Wrong or weak texts (0), Matching colors and sizes (0), First visit test (1), Test people (4), Where people get stuck (1), and the five code pages (3 together, with the operators' Health page) |

Test people has more visits than Experience goals. It sets up the First visit test and is not read by itself, while Home
links to Experience goals. New rules that wait for an OK are in "Needs you".

## Tested

Four newcomer agents, a new one for each row, saw pictures of the build before and after this record, with the same
invented app. An agent stands in for a person here, it had this project's instructions loaded, and each row is one run. It is not user research.

**The menu alone, on three days** ("which one thing do you press first, and why?"). Right is the thing Home put first that day:

| | Right first press | What the newcomer pressed |
| --- | --- | --- |
| Before | 0 of 3 | "Spam 3", three times: the only red label, and the invented app had it on all three days |
| After | 3 of 3 | the failing code checks, the security findings, the bug |

Before, the security findings of the second day were in no part of the menu, so the second and the third day looked the same.

**Nine questions, on Home, Bugs, Fixes and What went live.** Both could answer them. The difference is where, and how surely:

| | Before | After |
| --- | --- | --- |
| What needs me first? | "I get three different firsts" | the code checks, the same on all four pages |
| Do the code checks pass? Is there a security problem? | on Home only | on all four pages |
| Live fixes nobody read | on Home and Fixes | on all four pages |
| The order of the steps | found | found |
| Does a live fix work, how many are proved? | no; "0 lately, maybe 3 ever" | no; 0, on all four pages |
| Pages to ignore | a guess: "nothing says which ones are optional" | the ones under "More" |
| The site is down, where do I look? | Home, then Alarms | Home, then Alarms, with less to go by |
| How many open bugs? | 11, and "only 3 a customer would notice" | 3, and "for me it may be 6" with the 3 being fixed |

What the newcomer still did not understand afterwards: "1 bug needs you" does not say what it needs, and its button opens Fixes; "Operator"; whether
yellow means urgent or first; and that the steps of a bug (received, sorted, fixing, live, confirmed) and the steps of the menu
(Catch, Fix, Check, Ship, Improve) are two lists. "And 1 more" did not look like a link and did not say of what.
Points 1 and 7 are the answer to these.

## What gets worse

- A page under "More" is one press further away, unless you are on it. With "More" opened on a full step the menu scrolls.
- With five things waiting, two of them are only on Home.
- Every page but Home asks for the list once a minute at most. That answer also reads the 30 days of shipped fixes.
- On a phone the line takes two rows (75 px) over the page, on top of the 102 px of ADR
  [0158](0158-on-a-phone-the-console-is-edge-to-edge.md). Kenji's drawing allowed two rows. Rule C13 measures them apart:
  a third row, or anything else above the page, still fails. At 360 px a number of three figures can make a third row, and
  at 320 px it is always three.
- A closed step no longer names its pages, so "Alarms" is to be read only while Ship is open.
- Fixes still calls its parts differently from the line over them: a fix that waits for you is also being fixed.
- The line counts bugs of one app. While a page shows all apps, it starts with that app's name.
- What waits in other apps is in Home's list and not in the menu's.

## Not chosen

- **Fewer pages.** The visits are too few and too much our own to remove a page that somebody may use.
- **A number beside each page's name.** That was the menu before this record.
- **The dot on every load.** `docs/MOTION.md`: movement in the frame says that something changed.
