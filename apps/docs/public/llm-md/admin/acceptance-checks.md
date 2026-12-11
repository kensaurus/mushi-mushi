# Acceptance checks and blind labels

Source: https://kensaur.us/mushi-mushi/docs/admin/acceptance-checks

---
title: Acceptance checks and blind labels
description: Turn a report's acceptance criteria into a check that must fail before the fix and pass after, approved once by a person. Plus the blind label queue.
---

# Acceptance checks and blind labels

A bug reads **Confirmed** only when something shows the fix works in production
([ADR 0139](https://github.com/kensaurus/mushi-mushi/blob/master/docs/adr/0139-fixed-means-confirmed.md)).
An acceptance check is one way to show it. It is a short test, written from what the
reporter said "done" looks like, that runs on your live app.

## Where the criteria come from

A reporter can end a report with a list after **Acceptance:** (also **Acceptance criteria:**,
**Done when:** or **受け入れ条件:**). One criterion per bullet line, or per `;`. Mushi Mushi
keeps up to 8.

```text
The fix page shows a long SQL block first.
Acceptance: no SQL block over 20 lines; the table is shown before any SQL
```

The bug page shows them under **Acceptance check**. If the reporter wrote none, the bug
page can use what the reporter expected instead. Triage never does: it only uses a list
the reporter wrote.

## How a check works

1. **Make an acceptance check** on the bug page (or triage makes one, see
   [the three modes](#the-three-modes)). The AI writes the check once from the criteria.
   It uses your AI budget once.
2. The check runs on Mushi Mushi's cloud runner (Firecrawl) against your app's web address
   from **Settings** (the crawl address, else the monitor address). From the report it
   takes only the page path, and only when that page is on the same site. Report text
   can never send the runner to another site.
3. It runs once at once, then every day. It shows up in **Scheduled tests** like any
   other test.

Each app can make 10 acceptance checks a day, from the bug page and triage together. A
report has at most one.

## Why it must fail first

A check that passes before the fix cannot tell the bug from the fix. It would pass either
way, so its pass after the deploy proves nothing.

So the check's **first result** decides whether it can ever count:

- The first result is the first run from the cloud runner that passed or failed. A run
  that errored or timed out is not a result.
- It counts only if that first result was a **failure**, before the fix's first production
  deploy.
- Then the fix is confirmed when the check **passes** after the deploy and has not failed
  since.

| The bug page says | What it means |
| --- | --- |
| Failed before the fix, as it should | It can tell the bug from the fix. |
| Passed before the fix … It doesn't count | It can never confirm this fix. |
| Its first run came after the fix went live | It can't prove this fix. It still guards against the bug coming back. |
| Failed before the fix and passes since it went live | The fix is confirmed (once a person approved the check). |
| Failed before the fix and still fails | The fix did not work in production. |
| Its runs couldn't finish | No first result yet. See **Scheduled tests** for why (often no Firecrawl key, or a page that needs sign-in). |

Make the check **before** the fix goes live. A check made after it can't prove that fix.

Changing the check's script, address or runner makes it a new check. Its first result and
its approval start over.

## A person approves it once

An acceptance check counts toward Confirmed only after **a person** approved it. The AI
wrote the check, so a person looks at it once and says it tests the right thing.

Every check needs this approval, also one you made on the bug page: you approve it once
you can see what it looks for. The bug page says **Counts once a person approves it.**
Click **Approve** on the bug page, approve it in the review queue on **Scheduled tests**,
or turn it on there.

Approving asks you to **verify it's you** first, with the 6-digit code from your
authenticator app (or a passkey, where your server offers passkeys). This is the same
check as for other person decisions. It stops an agent that uses your signed-in browser
from approving for you. Add an authenticator app in **Settings → Security** first.

Mushi Mushi records who approved it and when. It refuses the approval when:

- there is no fresh check that it is you;
- the browser reports that a program drives it;
- the account is an AI agent's own account;
- it comes from the CLI, the MCP tools or an API key. They can still approve and run
  other tests.

Viewers can't approve.

A check no person approved still runs and shows its results. Its failures after the deploy
still count against the fix. Only its passes count for nothing.

## The three modes

**Settings → Web tools → Acceptance checks → Make one at triage** decides whether triage makes
a check for new reports that list acceptance criteria. Only an owner or admin can change it.

| Mode | What happens |
| --- | --- |
| **Off** (default) | Only when someone asks on the bug page. |
| **Review** | Triage makes the check. It runs once a person approves it. |
| **Auto** | Triage makes the check and runs it at once. It counts once a person approves it. |

In every mode a check made by triage needs a person's approval to count.

Approve a check made in **Review** mode before the fix goes live. It runs for the first time
when you approve it, and it must fail before the deploy to count.

---

## Blind labels

**Triage grading → Overview → Label blind** asks a person how the experience broke for one
report at a time. These labels measure the AI that sorts reports into
[kinds of breakdown](/concepts/experience-promise)
([ADR 0138](https://github.com/kensaurus/mushi-mushi/blob/master/docs/adr/0138-promoting-the-system-one-decision-model.md)).

### What you see

- What the reporter said, as the AI reads it: the symptom, what they did, what they
  expected, what happened, and their own "What happened?" choice.
- Not the report's full text, not either AI's answer, and not the first-read code.

Pick one kind, **None of these**, or **Can't tell**. Each person labels a report once.

### Why it is blind

The labels are the answer key the AI is graded against. A person who sees the AI's answer
tends to agree with it, and then the grade measures the AI against itself. So the queue
hides every AI answer.

### The queue

- Only reports both the System One model and Stage 2 answered.
- Reports where the first read and Stage 2 disagree come first, then the newest.
- Each label keeps which of the two it came from. Agreement is measured on the newest ones
  alone, or with the disagreements weighted down, so putting the disagreements first
  doesn't tilt it.
- 200 labels (not **Can't tell**) are one condition before the System One model may act on
  its own. About 20 a week is a good pace. The line above the report shows your count.

Fixing a report's kind on the bug page is not a blind label: you saw the AI's answer there.
