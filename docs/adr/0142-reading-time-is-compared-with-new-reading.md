<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0142. Reading time is compared with the week's new reading, and nothing unread disappears

Status: Proposed (2026-12-17). Written by an agent from the owner's fifth review of the console; the
numbers below wait for the owner.
Date: 2026-12-17
Serves promise: N6 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Amends: D31 in [delegated-decisions.md](../experience/delegated-decisions.md) (what the weekly time is
compared with; its risk rule stays), ADR
[0124](0124-promise-measure-adjust-record-decisions-and-show-what-a-fix-asks.md) (a third outcome
for a held fix).

## Context

- The attention budget asked whether everything already waiting, plus the next fix, fits in the
  owner's weekly time. The pile is an amount and the weekly time is a rate. With one hour a week and
  more than a day of reading waiting, no fix likely to need the owner could start until almost all
  of the pile was read.
- The unread list read back 30 days. A fix that shipped past the AI review's hold and was never read
  left the list, and the total, on day 31. On 2026-12-17 that had happened to 19 fixes, 7 of them
  high risk (at least 3½ hours of reading).
- The only way off the list was to read every fix, one by one, so the pile could only be ignored.
- A security finding an agent filed was judged by the file names in its text, like any other report,
  and could come out low risk.

## Decision

1. **Flow against flow.** A fix Mushi Mushi starts on its own, and that is likely to need the owner,
   starts while the fixes it started in the last 7 days, plus this one, fit in the week's time for new
   work. Each counts at least 10 minutes, or 30 when its pull request's contract says about 30 or more.
   One that ended with no pull request left nothing to read and does not count.
   - **The owner's own "Fix it"** never waits and uses none of the week. The page still says how many
     the owner started this week and the least time they take to read, so the hour never looks free when
     it is not. A start by an agent's account is automatic, never the owner's.
   - **Counting since.** The week starts empty when this ships. Until seven days have passed, the page
     says since when it counts.
   - **Unlikely needs evidence.** A low-risk fix counts as unlikely to need a person only when the whole
     95% Wilson interval of the app's record is below half. "14 of the last 30 needed you" is too close
     to call, so it counts as likely.
2. **Half of the week is kept for what already waits, while anything does.** With nothing waiting, all
   of it is for new work. The share is stored per owner (`backlog_percent`). Google's SRE teams cap
   operational work at 50% for the same reason: without a cap it fills the time
   ([Eliminating Toil](https://sre.google/sre-book/eliminating-toil/)).
3. **The most urgent takes the free place.** In order: a checked security finding; a bug that came back
   after its fix went live, when it is high risk or high or critical severity; other high risk; files
   not known yet; low risk that is likely to need the owner. A low or medium bug that came back waits
   with its tier.
4. **A checked high or critical security fix may start in a full week**, at most two open at a time
   across the owner's apps. "Checked" is the report's evidence level, `verified` or `reproduced`. A
   level that is missing or cannot be read counts as suspected, so it never qualifies.
5. **Debt is shown, never compared.** It decides only whether the share in (2) is kept.
6. **Nothing unread leaves by age.** Past 30 days a fix is marked aged out and keeps counting in the
   list, in the debt and in N6. It leaves in three ways only:
   - a verified person read it and decided;
   - a revert of it merged;
   - a verified person accepted it without reading. That is stored as its own outcome
     (`accepted_unread`). It is never counted as a read, clears no hold and lets nothing merge. Because
     it claims nothing was read, it needs no diff opened. A listed batch under one check holds low and
     medium risk only; a high-risk fix is accepted on its own, with its own check, as a "fine" is.
7. **Sampling, for low and medium risk only.** The server picks fixes at random from an app's unread
   list. When a verified person has opened and cleared every one of them, the rest may be accepted
   (`accepted_sample`). What that proves is the exact hypergeometric limit at 95% confidence, shown
   with the choice:

   | Read, of 44, no fault found | At most this many of the 44 are faulty |
   |---|---|
   | 5 | 18 (41%) |
   | 19 | 4 (9%) |
   | 28 | 2 (5%) |

   One fault ends it, and the rest of that list is read. A new sample cannot start before that, because
   sampling again until it comes out clean proves nothing.

## Open question for the owner

May a listed batch of high-risk fixes be accepted without reading under one check? Today it may not:
one code for a list of payments and sign-in changes is the rubber stamp ADR 0132 exists to stop, and
with one code each the pile may stay high. If the owner wants batches, that is their decision, confirmed
in the console with their authenticator.

## Consequences

- At one hour a week with fixes waiting, at most three new fixes likely to need the owner start in a
  week, across all of their apps.
- The week starts empty when this ships: only what the gate lets through from then on is counted.
- Two callers can no longer both take the last place: the start is decided and recorded under one lock
  per owner (`attention_reserve`).
- The order in (3) is a courtesy between runs, not a queue. A more urgent fix holds a place for two
  hours after the gate last saw it, so one that something else stops does not block the rest.
- Code from before this change reads an outcome it does not know as "nobody decided".
- The migration job's ConfigMaps are split every ten days instead of every month: December alone passed
  the limit.

## Rejected

- **Scale the weekly time to the pile** (say, four weeks of it): new work would still stop for any pile
  older than that.
- **Drop old unread fixes** as no longer relevant: they run in production whether or not the list shows
  them.
- **Let an accepted fix count as read**: N6 would measure clicks.
