# From a fix to Confirmed: Live, then Confirmed

Source: https://kensaur.us/mushi-mushi/docs/quickstart/live-to-confirmed

---
title: "From a fix to Confirmed: Live, then Confirmed"
description: Follow one bug from report to diagnosis, fix, Live and Confirmed in Mushi Mushi, and what to do when a fix stays Live.
---

# From a fix to Confirmed

A merged fix is not a working fix. Mushi Mushi says **Live** once your fix is done and in
production, and **Confirmed** only once something proves it works for people. This page walks
one bug through the whole loop.

- A report comes in. Mushi Mushi diagnoses it and says how much evidence it has.
- You fix it: paste the fix prompt into your editor, or let Mushi Mushi open a pull request.
- After the merge the bug reads **Merged**, then **Live** once a production deploy contains the fix.
- It reads **Confirmed** when the reporter says it works, a check passes again, or Sentry stays quiet for 72 hours.

## Before you start

- A Mushi Mushi project with the SDK in your app, and at least one report
  ([Quickstart](/quickstart)).
- To see **Live**: your app's GitHub repository connected, and production deploys Mushi Mushi
  can see. That is a GitHub deployment, a deploy workflow that runs on `main`, `master` or
  your repo's default branch (not `develop` or `staging`), or a version file Mushi Mushi
  can read ([What went live](/admin/releases)).

## The loop

### Read the diagnosis

Open the bug from **Bugs**. The diagnosis card says why it broke in plain English, and a step
on the [evidence ladder](/concepts/evidence-not-confidence) says how much it rests on: Guess,
One sign, Two kinds of evidence agree, Reproduced, Confirmed live. You never see a model's own
percentage.

On apps run by the Mushi Mushi team, the **Felt · Broke · Saw** strip also says how the
person's experience broke, for example "Numbers don't agree"
([How an experience broke](/concepts/how-it-broke)).

**You'll see:** the cause in plain English, an evidence step, and **Copy fix prompt**.

### Fix it

Either paste the fix prompt into Claude Code, Cursor (now Grok Build) or another agent
([Incident loop](/quickstart/incident-loop)), or press **Fix it** to have Mushi Mushi open a
pull request ([Fixes](/admin/fixes)). A second AI reviews each fix pull request before it
merges ([Agent PR review](/concepts/agent-pr-review)).

If you fixed it yourself, close the bug with **It is fixed: close** and, if you like, the
commit or pull request in **How was it fixed?**.

**You'll see:** the bug's chip move to **Merged** when the pull request merges.

### Wait for Live

When Mushi Mushi sees a production deploy that contains the fix, the chip reads **Live** and
for an AI fix, the bug's **Repair** line ticks **In the app**. The reporter gets a message in your app:
"A fix is now in the app — does it work for you?" Nobody tells the reporter "fixed" before they
confirm it.

If your app never reports deploys, Mushi Mushi cannot see Live. Seven days after the merge it
asks the reporter plainly whether the fix works.

**You'll see:** **Live** on the bug, and under **Live** on the Bugs status chips. Its line ends "Not confirmed yet."

### Confirmed

The bug reads **Confirmed** when one of these happens after the fix went live:

| What happened | Works for |
| --- | --- |
| The reporter taps "it works" | Every bug a person reported in your app |
| Someone on your team checks the app and sets the workflow step to **Confirmed** | Every bug |
| The check that found it runs again and passes | Check findings, such as a security finding you re-test ([Proving it closed](/admin/security#proving-it-closed)) |
| A QA story made from the report, run by a cloud runner against your deployed site, passes | Every bug |
| Sentry has not seen the bug's linked issues for 72 hours | Bugs with a linked Sentry issue |

**You'll see:** **Confirmed** on the bug, with one line that names what proved it.

## When a bug stays Live

Live is not a failure. It means nobody has proved the fix works yet. To move it on:

- **Ask the reporter.** The message already asks them to confirm. You can also reply on the
  bug's page.
- **Check it yourself,** then set the workflow step to **Confirmed** on the bug's page.
- **Re-run the check** for a check finding.

  Some bugs never confirm by waiting: wrong wording, an empty page, something hard to use or a
  moved control has no signal that can stop. Only a person or an acceptance check confirms
  them. A reopen, or a reporter saying "not fixed", beats every automatic route.

A QA story counts only when it was made from this report and runs on a cloud runner
(Firecrawl or Browserbase) against your deployed address. **Generate test** on a bug's page
makes a Playwright test that runs on your own computer, so it does not count
([Robot tests](/admin/qa-coverage)).

## See also

- [Live and Confirmed on Bugs](/admin/reports#live-and-confirmed)
- [Evidence, not confidence](/concepts/evidence-not-confidence)
- [Incident loop](/quickstart/incident-loop)
