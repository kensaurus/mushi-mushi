# Sign-offs

Source: https://kensaur.us/mushi-mushi/docs/admin/sign-offs

---
title: Sign-offs
description: "Sign-offs in the Mushi Mushi console lists the fixes the AI review held that shipped with nobody deciding, riskiest first, so a person can read each one."
---

# Sign-offs

**Route:** `/sign-offs` (sidebar: **Sign-offs**, with the number not read yet)

> **Scenario:** The AI review held a fix, but it shipped inside a batch before anyone decided.
> You want to read the risky ones first and say whether each is fine.

When the AI review says **hold** or **fix first**, a person decides whether the fix ships. A note
in a batch pull request does not decide. Sign-offs lists the held fixes that shipped in the last
30 days with no person deciding, in this order:

1. fixes whose bug **came back** after shipping;
2. **high-risk** fixes: server functions, payments, dependencies, deploy settings, or a fix with
   no stored file list (its risk is unknown, so it is read like a high-risk one);
3. the rest.

Above the list: how many of the high-risk ones a person read ("0 of 17 high risk read") and how
long the rest take: each fix's own reading time at its lower bound, added up ("at least 8½
hours"), with 10 minutes for a fix that has no file list. Home shows the same time.

The list is a queue: each row shows its state, whether it came back or is high risk, and how long
its diff takes to read. Pick a row to open it beside the list (below it on a phone). The first one
in reading order is open when the page loads. The open fix shows:

- **Why the AI review held it**: one paragraph in the review's own words, marked "AI reviewer".
- **Look for these things in the diff**: up to three checkboxes, from the review's findings
  (blockers first), then the high-risk files no finding named. If fewer exist, fewer are listed.
  The ticks are for your reading only: they are not saved and decide nothing.
- **How long it takes to read**: about 2, 10 or 30 minutes, or more than 30, from the change's
  size and risk, the same time the fix's own page shows. It says when it is not known.
- Two choices:
  - **I read it: fine** asks you to verify it's you first. Without that check it is not saved.
  - **Needs a fix** asks what is wrong and reopens the bug with your note. Saved without the
    check, it does not count as a person's decision.

Tick several rows and choose **I read them: fine** to decide them with one check.

Agent accounts can open this page. Their choices never count as a person's: "fine" is refused,
and "needs a fix" is shown as the agent's.

While a high-risk one is unread, [Home](/admin/dashboard) starts with it. Links in the Mushi Mushi check on
GitHub (`/fixes?view=holds&held=…`) open this page with that fix first.
