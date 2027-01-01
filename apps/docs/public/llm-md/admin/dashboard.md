# Home

Source: https://kensaur.us/mushi-mushi/docs/admin/dashboard

---
title: Home
description: "Home in the Mushi Mushi console shows how one app is doing: is it up, what needs you, what is shipping, which pages have bugs and who can reach it."
---

# Home

**Route:** `/dashboard` (sidebar: **Home**)

> **Scenario:** You open Mushi Mushi in the morning and want to know in 30 seconds whether
> your app is up, whether anything broke overnight, and what needs you today.

  New here? Start with [your daily five minutes](/admin). This page explains every part of Home.

The film shows an example of a quiet day.

Home is one page per app. It answers five questions without opening any other page:
is the app up, what needs me, what is shipping, which pages have bugs, and who can
reach it. Every number links to the list it counts. A part that is not connected yet
is grey and its button says how to connect it; a part whose read failed says
"Could not read" instead of showing a 0.

Home has no tabs. It opens with a picture of your bugs: **open bugs** lie in a hole, bugs
**being fixed** climb out, a **live** fix is a flag and a **confirmed** one is a tree. Each number opens
those bugs. Over the picture stands the first thing to do, with its button, and **Then these**
lists the rest, one button per item. While you set up, or when the first thing comes with steps of
its own, the list is called **Needs you** and starts with it. When nothing needs you it is one
line, and the health lights below it are the app's live status.
A card with nothing to show yet (no release, no page visits, a quiet week) stays
hidden until it has something.

The menu beside the page holds the five steps: Catch, Fix, Check, Ship and Improve.
[What each step is for](/admin#the-five-steps).

The views Home used to carry are tabs of [All apps](/admin/portfolio) now:
**Overview** ([all apps](/admin/overview), `/portfolio?view=apps`), **User activity**
([sessions](/admin/activity), `?view=users`), **Users & funnels** (`?view=funnels`)
and **Weekly insights** ([intelligence reports](/admin/intelligence), `?view=insights`).
Old links (`/dashboard?view=users`, `/overview`, `/activity`, `/analytics`,
`/intelligence`) open those tabs.

---

## Top to bottom

1. **Changes to read**, only while a high-risk held fix shipped and nobody read its diff since: how many,
   how long they take to read, and a link to [Changes to read](/admin/sign-offs). Needs you then leaves
   out its own held-fixes row.
2. **Needs you**, one button per item.
3. **Whose voice, last 30 days**: the reports by who wrote them (your users, your team, agents,
   machines and checks). Each part opens the Bugs list it counts. When your users wrote under 10%
   of them, one line says so: the promise numbers count your users only.
4. **Seven promises**: one tile per promise, in one of its states (Meets target, Partly checked,
   Needs you, Can't tell yet, Measured with no target, Not measured with its reason, Planned,
   Predicted), with at most two
   numbers. Each number says whose reports it counts, how many, over how many days and how new
   its data is. A number whose newest data is older than half its window reads Can't tell yet, with
   the date, unless it missed its target. The full table is [Experience goals](/admin/promises).
5. **Where flow breaks**, then the health lights and the app card.

A new app shows its setup steps instead of 3 to 5.

## Possible security problems

When possible security problems are open on the app, Home says how many, how sure they are,
and what is being done: held, fix written and waiting for a merge, being fixed, waiting for a
release, or not started. Until a finding is rated it reads "not rated yet" and is never red. "Read
against the code by a second model" is as far as a check goes; only "reproduced" means someone made
it happen. **See them, worst first** opens the same findings on Bugs.

Some findings were filed by audits before Mushi Mushi could tell which were security findings.
While any of those are open, the line adds "+ N filed by audits, not sorted yet", linked to them,
and never claims its count is complete. When none is counted but such filings exist, it says
"none counted yet", never 0.

## App card

The app's icon (its store icon, then its site icon, then its initials), its name and address,
its platforms (Web, iOS, Android) and the version Mushi Mushi last saw deployed. Home no longer
shows a screenshot of your live site.

## Health lights

Four lights, each with a word beside its colour:

| Light | Green | Amber | Red | Not connected |
|-------|-------|-------|-----|---------------|
| **Site up** | No broken pages | Last check failed, not checked for 3 days, or pages answer slower than 3 s | Pages the watch confirmed broken | Turn on the live-site watch |
| **Errors today** | New reports today (UTC), none critical | At least 5 new and double yesterday | Any critical report | Install the SDK |
| **SDK sending** | Your app checked in today | Quiet for 1–7 days | Silent for over a week | Create a key and add the SDK |
| **CI on main**, or your own default branch's name | The latest run on your default branch passed | The test machine stopped (not a code failure) | A check failed | Connect your repo |

A site check that did not run is not a failed one. When Firecrawl is out of credits or refuses the key, or the app has no key, Mushi Mushi still asks your address with one plain request an hour. The light then reads **Front page is up** or **Front page is down** and says the other pages are not checked. Without an answer to go by it is grey and reads **Last check did not run**, with the reason.

Click a light's value to open where its number came from (broken pages, the report list,
[SDK health](/admin/sdk-health), [CI](/admin/ci)). A connect button that Needs you
already shows is not repeated on a light.

The lights sit under Needs you: they are the app's live status.

## Needs you

Each thing is one sentence and one button. Failing checks on your main branch come first, because
no fix can be trusted until they pass. Then the most costly: a broken
live site, open critical bugs, an app that stopped
sending, a local worker that stopped, a setting that blocks every fix (no Claude key
for reviews, no coding agent, a red base branch), lessons waiting for your approval
before agents can use them (owners and admins only; see [Rules for your agent](/admin/lessons)),
and an SDK update. Bugs take one
row, "N bugs need your decision", with the same number as the **Needs you** section of
[Fixes](/admin/fixes): a fix to review, a fix that failed, a
decision, a bug Mushi Mushi has stopped trying to fix, or a serious bug nobody has
decided about. A machine guess and a less serious bug that nobody has tried to fix yet
are not in it. Needs you is the first thing on Home, and the menu shows its first things at the top of every page. When nothing needs you, it is
one line, "Nothing needs you right now", above the health lights.

Under the title, a short line says what changed since you last looked on this
browser, such as "+3 since you last looked" or "12 fewer since you last looked".
It compares the bugs count with the one this browser saw on your last visit, and
says nothing the first time. "Needs you" always means this bugs count. Other
pages use their own names: **Apps with work waiting** on Apps, and **Something to
look at** on the dot beside a step or place (Home, Catch, Fix, Check, Ship, Improve or Settings).

The page list counts page views in the last 7 days. The week table's **App
sessions** row counts the visits your app started, leaving out bots. "This week"
is today and the 6 days before it, counted from midnight UTC. Overview, Trouble nobody reported
and Promise health count sessions over the same 7 days, so they show the same
number. The page "Where people get stuck" counts the same **Visits**, each with the first page
it opened, over the days you pick.
For an app with **Count visits** off, Home, Overview and Trouble nobody reported say **switched off** and link to the switch.

While a setup step is still open, the setup card at the top of Home names the step and
its fix, and Needs you shows only what else waits.

## Release

Shown once something is on its way to a release, a deploy was seen, or bugs wait for
a fix. Before that it is hidden; the CI light carries **Connect GitHub**.

- **Stations:** fix ready → CI → in train → merged → deployed, with the number of
  fixes at each and how many are stuck. Same stages and "Stuck" count as
  [Fix progress](/admin/pipeline). A fix run that ended without a pull request counts
  as **failed**, not stuck.
- **No live site:** an app marked as having no live site shows one **Fixes merged**
  station and no "not deployed yet" count, and Needs you stops asking about
  deploys. Mark the app as having a live site on Home to bring the deploy step back.
- **Train and version:** the release train on the tracks (or the last one) and the
  newest version Mushi Mushi saw, from a deploy check or a bug report's release tag
  ([What went live](/admin/releases)).
- **Open bugs:** one bar split by severity (critical, high, medium, low, not rated
  yet), the same bugs as the **Open** filter on [Bugs](/admin/reports). Each colour
  opens the open bugs of that severity.

## Pages

A small map of your busiest pages: visits in the last 7 days (from the SDK's session
tracker), open bugs (the same ones the open-bug bar counts), and pages the live-site watch found broken.
Page ids (`/lessons/42`) are grouped as `/lessons/:id`. It is hidden until a page has
a visit, an open bug or a broken check. In an app with a hash router, a bug filed on
`/#/accounts` is listed under that page.

## Where flow breaks

Once the app has reports, **Where flow breaks** shows which areas of the app break people's
flow and how ([How an experience broke](/concepts/how-it-broke)): one heat grid of area by
kind of breakdown over the last 30 days, worst area first. Each cell opens Bugs with exactly
the reports it counts. **Your users** (the default) counts your users' reports; **Everyone**
adds your team's, agents' and checks' reports.

Above the grid, one line says how many of the last 7 days' reports have a breakdown at all,
so an empty grid never reads as "nothing broke":

- "41 of all 45 reports in the last 7 days have a breakdown: 30 diagnosed, 9 first read only,
  2 by a fixed rule or the reporter." A first read comes from the quick check; a full
  diagnosis may replace it.
- "Not checked: breakdowns are off for this app." Breakdowns are on only for
  apps run by the Mushi Mushi team, so this is what other apps see.

## Access and details

Your repo and default branch, the people on the app, the SDK version you run against
the latest one, your keys (label and last use only, never the key itself), and links
to Fix history, User activity and the [Activity log](/admin/audit).

## This week

Bug reports, critical bugs, fixes merged and (with session tracking) app sessions. Each has
this week's number, what it was last week, and a bar for each week on one scale. A change that
went the wrong way has a mark. What was 0 both weeks is one line under them.

## Recent activity

What happened, grouped into plain sentences: "3 fixes merged today", "12 bug reports
came in this week", "2 deploys seen this week, latest v1.4.0". Hidden in a quiet week.

## How this works

What Mushi Mushi does with a bug in four steps. Open by default only on a new app with no
reports yet.

---

## After a deploy

1. Check that the version on the app card and under **Release** matches what you shipped.
2. Watch **Errors today** and **CI on main** for the next hour.

---

Confetti falls the first time a fix by Mushi Mushi is merged in your account.

---

## Related pages

- [Fixes](/admin/fixes): what needs you, then what is being written, then what merged
- [Bugs](/admin/reports): the full bug queue
- [Fix progress](/admin/pipeline): every fix from report to deploy
- [Mushi Mushi health](/admin/health): Mushi Mushi's own AI and background job health
