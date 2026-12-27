# Wrong or weak texts

Source: https://kensaur.us/mushi-mushi/docs/admin/content

---
title: Wrong or weak texts
description: The Wrong or weak texts page in the Mushi Mushi console lists AI-written copy, release notes and knowledge snippets that scored low or were flagged.
---

# Wrong or weak texts

**Route:** `/content` (sidebar: **Improve › Your screens › Wrong or weak texts**; formerly Content checks)

When your app has never sent anything, the page is one first step: **Copy the
request** copies a ready `curl` call to `POST /v1/content-quality` (put your
project API key in `X-Mushi-Api-Key` and send it from your app). With nothing
open but past checks, the page says so, with **Show past checks**. Otherwise it
is a list beside the check in hand. The tabs are its states: **Open**, **In
review** (only when there are any), **Regenerating**, **Resolved**,
**Dismissed** and **All**. Above the open ones a line says how many need a look,
how many your users flagged and how many regenerations failed, with **Show what
users flagged**.

> **Scenario:** AI-generated copy, release notes, or knowledge snippets scored
> poorly or got user flags, and you need a queue of fixable assets.

Your own app sends these items to Mushi Mushi (`POST /v1/content-quality` with your
project API key). This page lists the ones that need review:

| Reason | Meaning |
|--------|---------|
| `low_judge_score` | The score the source app sent (`judge_score`) is below its threshold. A source may send a vote score here rather than an AI judge grade, so the console calls it "Low score" |
| `user_flag` | End users flagged the content |
| `low_star_rating` | Aggregate star rating is low |
| `high_downvote_ratio` | Downvotes dominate |

The list stands by content type and language. Pick a row (`/content?issue=:id`;
older `/content/:id` links still work) to read why it is here (its score, stars and
how many like it, each on its own ruler, the one behind the reason in bold), what users wrote,
what your app says about it, and a link to it in your app when you sent
`source_deeplink`. **Regenerate & push** asks your app for a new version. Your app
judges it and promotes it only if the score improves; the answer shows on the
page by itself. If your app has not answered after 15 minutes, you can ask again.
**Resolve** closes a check that is fixed or fine, **Dismiss** one that needs
nothing, and **Reopen** brings either back.

To clear noise in bulk, tick rows or filter the list (reason, content type,
source, score band), then choose **Dismiss N selected** or **Dismiss all
matching**. The dialog states the exact number of rows and needs a reason,
which goes to the audit log. One run dismisses at most 10,000 rows. A
dismissed row stays dismissed when the source re-sends the same item; only new
flags, new downvotes or a clearly lower score reopen it.

## Related pages

- [Triage grading](/admin/judge) — Mushi Mushi's own grading of its triage (not the scores your app sends here)
- [What went live](/admin/releases) — changelog / release-note surfaces
