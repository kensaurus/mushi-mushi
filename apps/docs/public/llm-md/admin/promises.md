# Experience goals

Source: https://kensaur.us/mushi-mushi/docs/admin/promises

---
title: Experience goals
description: "Experience goals in the Mushi Mushi console shows each of the seven promises' numbers for your users and for everyone, against their targets."
---

# Experience goals

**Route:** `/promises` (sidebar: **Improve › Your screens › Experience goals**; formerly Promises)

Mushi Mushi promises never to take a user's flow away from what they meant, and to show it when
that happens ([the experience promise](/concepts/experience-promise)). Each of its seven promises
has numbers. Each promise is one line with the number that decides its state, the same one Home
shows. Its other numbers open under it, and the line says when one of those needs you:

| Column | What it shows |
|---|---|
| **Promise and its deciding number** | N1 to N7, its name, and what is counted |
| **Your users** | The number over reports your app's users sent, with how many it rests on |
| **Everyone** | The same over every report: your team, agents and checks too. A number not counted from reports is the same in both |
| **Target** | What it is held to, or "No target yet" |
| **Window** | How many days it counts |
| **Newest data** | The newest row behind the number, never the time the page loaded |
| **State** | Meets target, Needs you, Can't tell yet, Measured with no target, Not measured (with why), Planned, or Predicted |

A promise with a target is judged by the numbers that have one. When there was nothing to count for
them, it reads **Not measured**, with why, also when its other numbers were counted. **Measured with no
target** is said only when none of its numbers has a target.

A share held to "at least" a target, such as the grader's agreement, is a sample, so Mushi Mushi
reads it with its 95% range. It meets the target when the whole range is at or above it, needs you
when the whole range is below it, and says **Can't tell yet** when the range crosses the target:
12 of 15 against 80% could be anywhere from 55% to 93%. A count held to "none" is exact. On a
phone the table stacks, one line per cell.

### Whose voice the numbers test

Each app's numbers count its own reports. Above the table, one line names your **north-star
baseline**: the app whose numbers stand for your users. By default it is your app with the most
reports from its users in the last 30 days. As the app's owner you can pick another under the line,
or let the data pick again. On Mushi Mushi's own app the line also says that its users are its
builders, so its numbers test Mushi Mushi, not your users.

Under N4, **Confirmed after shipping** counts the fixes shipped in the last 30 days that a person
or a re-check verified after they shipped. It is a lower bound: a bug confirmed by its acceptance
check or by its error going quiet shows as Confirmed on its own page, and is not counted here yet.

The rest are not all failures. They are split in three:

| Words | Rule |
|---|---|
| **Came back** | After the fix went live, the bug was reopened, its reporter said "not fixed", its error was seen again, its acceptance check failed, or a page check found the same problem on one of the same pages |
| **Checked, not seen** | Its acceptance check passed, or page checks scored every page it was on and did not find it. That is a good sign, not proof |
| **No chance yet** | Nothing has looked at all of it since. The fix is not live, no check ran, or the reporter was asked and has not answered |

Start with the ones that came back. To give a fix a chance, open the bug and run its acceptance check, or try it and mark it verified.

N2 (keep the time span) shows how long pages took to show their main content, how fast they
answered a tap and how much they jumped, each at the 75th percentile: 3 of 4 visits did at least
that well. They count every visit that measured them, whether or not anyone reported. Numbers
marked **reporters only** come from reports, so they describe people already in trouble. An app
sends visit numbers after you update `@mushi-mushi/web`; see
[Page speed per session](/sdks/analytics#page-speed-per-session).

### When counts fall after a correction

Reports an AI agent filed from audits used to count as your team's. When Mushi Mushi moves them to
Agents, the counts for your team and for everyone fall. For 30 days after that, this page and Home
say when it happened and how many moved, so the drop never reads as an improvement.

### What waits for you to read

N6 (people keep their judgement) starts with **Waiting for you to read**: the least time it takes
to read what waits on you, across your apps. It adds up held high-risk fixes nobody read since they
shipped (the same sum as [Changes to read](/admin/sign-offs)) and open pull requests the AI review held,
each at the lower bound of its reading time. Home's N6 tile shows the same number.

Under the table, **Set your weekly reading time** asks how many minutes a week you can read fixes
that need you. Nothing is filled in for you. Until you set it, no fix waits for it, and N6 reads
Needs you.

Once it is set, the page shows two numbers that are never compared with each other:

- **This week's new reading**: the fixes Mushi Mushi started on its own in the last 7 days that are
  likely to need you, at the least time they take to read, out of the part of your week for new
  fixes. A bar shows what they take, what is left, and what is kept for the fixes that already wait
  (half, unless you change it under **Change your weekly reading time**).
- **Waiting for you to read**: everything that already waits, how many weeks it lasts at the time you
  keep for it, and how much of it shipped over 30 days ago with nobody ever reading it.

Beside each setting, a mark says who set it and whether that was verified. A change that lets Mushi
Mushi do more (more minutes, a smaller share for what waits, a lower target) asks you to verify it's
you first. A change the other way saves at once.

When the week's new reading fills its part, the next fix likely to need you waits, the most urgent
goes first, and Home's N6 tile says **Waiting for your time**. Your own **Fix it**, and fixes
unlikely to need you, never wait. "Likely" comes from the files the report names. A high-risk one (the database, sign-in,
payments, dependencies, CI and similar), or a report that names no file, always counts. A low-risk
one counts when half or more of the app's last 30 low-risk fixes needed a person, or when fewer than
10 were reviewed. This rolls out to apps in the early-access ring first.

A number whose newest data is older than half its window never reads as met. It says since when no
new data came, and reads **Can't tell yet**. It needs you only when it missed its target, or when the
nightly job behind it stopped. A planned number (nothing computes it yet) never counts toward its
promise's state.

### Predicted numbers

Under the table, N4 (displays agree with reality) also lists App weight's weekly counts
of what the code lives with: errors caught and dropped, tests skipped, lint rules switched off by
hand, type errors silenced, TODO and FIXME notes, and lines that say "known issue". They are
**Predicted**, in purple: estimated from code, not measured. A prediction never counts toward a
promise's state. An app whose CI has never posted these counts shows none.

Home shows the same seven as tiles, with at most two numbers each.
