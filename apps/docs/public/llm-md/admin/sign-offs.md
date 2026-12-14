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
long the rest take, at 10 minutes or more each.

Each row has its diff, the AI review's summary and two choices:

- **I read it: fine** asks you to verify it's you first. Without that check it is not saved.
- **Needs a fix** asks what is wrong and reopens the bug with your note. Saved without the check,
  it does not count as a person's decision.

Tick several rows and choose **I read them: fine** to decide them with one check.

Agent accounts can open this page. Their choices never count as a person's: "fine" is refused,
and "needs a fix" is shown as the agent's.

While a high-risk one is unread, [Home](/admin/dashboard) starts with it. Links in the Mushi Mushi check on
GitHub (`/fixes?view=holds&held=…`) open this page with that fix first.
