# Answers to reporters

Source: https://kensaur.us/mushi-mushi/docs/admin/notifications

---
title: Answers to reporters
description: Answers to reporters lists the widget messages your reporters see, so you can check they hear back when a bug is diagnosed, fixed and shipped.
---

# Answers to reporters

**Route:** `/notifications` (sidebar: **Catch › People who report › Answers to reporters**; formerly Reporter updates, and before that Notifications)

When someone reports a bug through your app, Mushi Mushi queues messages for them: when
the report is diagnosed, when it is fixed or the fix failed, when they earn a reward, and
when someone replies to their comment. The SDK widget polls for these messages. This page
lists them so you can check that the loop back to reporters works.

It shows messages to reporters only. Alerts to your team go to Slack, Discord and the
other channels set up in [Integrations](/admin/integrations).

The tabs are **Summary**, **Sent**, **How they hear back** and **Setup**.

**Sent** and **Not opened** count every update. **Did reporters hear back?** counts
bug reports a person sent you: an error the SDK caught on its own also gets updates,
but nobody wrote it, so it is counted apart ("N other reports also got updates…").
With more than 500 updates the funnel says it reads your latest 500.

---

## Message types

| Type | When it is queued |
|------------|--------------|
| `classified` | The report was diagnosed |
| `merged` | A Mushi Mushi fix for the report was merged: "We merged a fix for your report. We'll tell you once it's in the app." |
| `fixed` | The fix is in the app: Mushi Mushi saw a production deploy with it (for a report from a phone app, [an update of that app](/integrations/ops-hub#tell-reporters-when-a-phone-update-is-out)), or someone closed the report as fixed. Named **Fix is in the app** in the console. It never says "fixed": "A fix is now in the app — does it work for you?", or for a hand close "The developer made a fix for your report. Does it work for you now?". The reporter's "it works" makes the bug **Confirmed** ([Live and Confirmed](/admin/reports#live-and-confirmed)) |
| `dismissed` | The report was closed without a fix. It says why in one line: the line for the close reason, or the words you wrote when you closed it ([Closing bugs](/admin/reports#closing-bugs)) |
| `fix_failed` | A fix attempt for the report failed |
| `reward` | The reporter earned points or a tier |
| `comment_reply` | Someone replied to the reporter's comment |

---

## Link reporters to the fix PR

**Setup → Link reporters to the fix PR** adds a **See the fix** link to a fixed report's card in
the widget's **My reports**. It opens the pull request that fixed it: the fix's own pull
request when that merged, otherwise the release or batch pull request the change shipped in.

The link is **off by default**. A pull request page shows the fix, the report's summary and,
for a fix of several reports, other reports' summaries, and Mushi Mushi does not know whether
your repository is public. Turn it on only if the repository is public and showing those
summaries is fine. For a private repository, reporters who follow it see GitHub's sign-in or
not-found page, and the address shows the repository's name. It needs the `@mushi-mushi/web`
release after 1.45.0 (the React Native SDK does not show it yet).

---

## Sent tab

Each row shows the message, when it was sent, and whether the reporter opened it. On a
wide window the update you pick is read beside the list: its type, when it was sent and
opened, a short form of the reporter's key, a link to the bug, and the full JSON the
widget received. On a narrow window the title links to the bug and **Show payload** opens
the JSON in the row. Filter by type, or show unread messages only.

**Mark read** on a row, or **Mark all read**, marks messages read once you have checked
them.

---

## If reporters hear nothing

1. Open **Setup**: reporter updates must be on. Under the switches it says whether your app has
   shown an update yet.
2. If reports exist but no messages appear, the updates are off or nothing has been
   diagnosed or fixed yet.
3. If messages stay unread for a long time, check that the widget in your app is running
   a current SDK and can reach Mushi Mushi.

---

## Related pages

- [Thank-you points](/admin/rewards) — where `reward` messages come from
- [What went live](/admin/releases) — publishing a release tells credited reporters their fix shipped
- [Settings](/admin/settings) — project settings
