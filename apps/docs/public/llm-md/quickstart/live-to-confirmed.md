# After the fix: is it live, and does it work?

Source: https://kensaur.us/mushi-mushi/docs/quickstart/live-to-confirmed

---
title: "After the fix: is it live, and does it work?"
description: What the person who reported a bug hears once you fix it, how you know the fix works for them, and what to do when nobody has confirmed it.
---

# After the fix: is it live, and does it work?

You fixed the bug. Two things are left: the person who told you should hear about it, and
you should know that it works for them. Mushi Mushi does both. A bug reads **Live** once the fix
is in the app people use, and **Confirmed** only once something proves that it works.

- Publish the fix, then close the bug with **It is fixed: close**.
- The person who reported it gets a message inside your app: does it work for you now?
- When they say yes, the bug reads **Confirmed**. When they say no, you have an open bug again.
- Did Mushi Mushi open the pull request for the fix? Then it sees the fix merge and go live, and you close nothing by hand.

## If you publish by hand

This is the way for every fix you made in your own editor, and for Lovable, Bolt and every app
without GitHub.

1. Publish the fix and try it on your live site.
2. On the bug's page, open the **⋯** menu and choose **It is fixed: close**. You can add how
   you fixed it.
3. The person who reported it reads in your app: "The developer made a fix for your report.
   Does it work for you now?"

**You'll see:** the bug closed, and **Confirmed** once they answer that it works.

They need no account. The message waits in the report button of the browser they used.

## If Mushi Mushi opened the pull request

Press **Fix it** on a bug, and Mushi Mushi opens the pull request and follows it on its own. It
needs two things:

- Your app's GitHub repository, connected on the **Connect** page (in the menu under **Settings**).
- Production deploys it can see: a GitHub deployment, a deploy workflow that runs on `main`,
  `master` or your repo's default branch (not `develop` or `staging`), or a version file it
  can read ([What went live](/admin/releases)).

### Read the diagnosis

Open the bug from **Bugs**. The diagnosis card says why it broke in plain English, and a step
on the [evidence ladder](/concepts/evidence-not-confidence) says how much it rests on: Guess,
One sign, Two kinds of evidence agree, Reproduced, Confirmed live. You never see a model's own
percentage.

**You'll see:** the cause in plain English, an evidence step, and **Copy fix prompt**.

### Fix it

Press **Fix it** to have Mushi Mushi open a pull request ([Fixes](/admin/fixes)). A second AI reviews each fix pull request before it
merges ([Agent PR review](/concepts/agent-pr-review)).

Rather fix it in your own editor ([From a report to a fix](/quickstart/incident-loop))? Then close
the bug yourself with **It is fixed: close**, also when you opened a pull request for it.

**You'll see:** the bug's chip move to **Merged** when the pull request merges.

### Wait for Live

When Mushi Mushi sees a production deploy that contains the fix, the chip reads **Live**, and
for an AI fix the bug's **Repair** line ticks **In the app**. The reporter gets a message in your app:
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
| Sentry has not seen the bug's linked issues for 72 hours, and somebody has used the app since the fix | Bugs with a linked Sentry issue, in an app that sends visits |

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
- [Answers to reporters](/admin/notifications): every message they get, and the switches
- [From a report to a fix](/quickstart/incident-loop)
