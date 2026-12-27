# Report by voice

Source: https://kensaur.us/mushi-mushi/docs/admin/voice

---
title: Report by voice
description: Report a bug by voice from the Mushi Mushi console. Say what is wrong, confirm the transcript, and a draft pull request is started for you.
---

# Report by voice

**Route:** `/voice` (sidebar: **Catch › Report by voice**; formerly Voice reports. It is optional and hidden by default: while it is hidden the page has no sidebar row. Open it from ⌘K or this URL, or show it under **Settings → Display & sidebar → Choose sidebar pages**; the feature is also called voice intake)

> **Scenario:** You are away from your desk and something is broken. You say what
> is wrong, read back the transcript the console shows you, tap Confirm, and a
> draft pull request lands while you are still holding your phone.

Report by voice turns a spoken note into a report, and optionally into a dispatched
draft-PR fix. Everything passes through one gate: **you always see the verbatim
transcript before anything is dispatched.**

---

## Turning it on

Reporting by voice is off until you enable them. Go to **Settings → Report by voice** and
turn on **Accept voice reports**. In the same tab you set:

| Setting | What it does |
|---|---|
| **Keep recordings for** | Days to keep the clip. `0` deletes it the moment the transcript exists. |
| **Languages** | Hints passed to the transcriber. Leave them all off to let it detect. |
| **iPhone Shortcut or any phone** | **Make a voice key**: a key that can only send voice requests, for a phone Shortcut. |
| **Telegram bot** | Optional. Enables the Telegram inbox described below. |
| **GitHub cloud agent** | Optional token. Needed only for GitHub-hosted cloud agent tasks. |

Transcription uses your OpenAI key from **Settings → AI keys**. Without one,
audio intake fails with a message telling you so; typed intake still works.

---

## The ways in

| Path | Where it works |
|---|---|
| **Tap to talk** | The `/voice` page in any browser, best installed to the Home Screen. |
| **Upload a clip** | Anywhere. Accepts ogg, m4a, mp3, webm and wav up to 25 MB. |
| **Type it instead** | Anywhere. Skips transcription entirely. |
| **Share a voice memo** | Android Chrome only, once the console is installed. Share the memo to Mushi Mushi. |
| **iPhone Shortcut** | Dictate on the phone; the Shortcut sends the text with a voice-only key. |
| **Telegram / Slack** | Send a voice note to your Telegram bot, or use the Slack inbox. |

  Install the console to your Home Screen to get the share target, push
  notifications, and your last lists and bugs without a connection. On iOS, notifications only work after installing —
  that is an Apple restriction, and the page says so where it matters.

---

## The confirmation gate

Nothing dispatches on your voice alone. After transcription you see the exact
words that were heard, what Mushi Mushi intends to do, and a one-line summary. Then
you choose Confirm or Cancel.

The confirm token is bound to the session, the transcript hash, the intended
action and the expiry. It is single-use and valid for ten minutes. Change any
of those and the token stops verifying, so a replayed or forwarded link cannot
dispatch anything.

Some words are refused outright and never reach a model, in English and
Japanese: merge, deploy, delete, drop, force-push, production (or prod),
rollback, revert, rotate, and anything about secrets or tokens. Voice is a good way to describe a
bug. It is not a way to touch production.

  The transcript is untrusted input. It is wrapped in explicit delimiters before
  any model sees it, and personally identifying strings are scrubbed before the
  text is stored. Read what is on screen before you confirm: that is the whole
  point of the gate.

---

## Getting the answer back

When the draft pull request opens, when it is merged, or when a fix fails, Mushi Mushi
tells you on whichever surface you used:

- **Push to this phone**: tap *Notify this device* on the voice page. Uses Web
  Push, so it reaches you with the console closed. A ready or failed fix comes
  with your [other notices](/admin/settings#notices-on-your-devices), so it is told
  once and keeps to your quiet hours; a merge comes at once. A transcript that waits for you
  sends no push: you confirm it on the page where you recorded it.
- **Slack**: in the thread. The transcript card carries Confirm and Cancel buttons.
- **Telegram**: as an answer to your message, with the same two buttons.

A self-hosted server needs its own keys for push:
[Notices on phones](/self-hosting/docker-compose#notices-on-phones).

---

## Telegram

Telegram is the practical Android inbox: a voice memo sent to a bot arrives as a
file the server can fetch.

1. Create a bot with `@BotFather` and paste its token into **Settings → Report by voice → Telegram bot**.
2. Press **Connect webhook**.
3. Press **Make link code** and send `/start <code>` to your bot, from the chat you want
   to use, within ten minutes.

The binding is per chat and per project, and you can remove any chat from the
same panel.

---

## Recent voice requests

The list below the recorder shows every session with its status, and links
through to the report or the pull request once they exist. It updates live.

| Status | Meaning |
|---|---|
| **Report created** | A report was filed; no fix was requested. |
| **Needs confirmation** | Waiting for you. Shows **Expired** once the ten-minute window has passed. |
| **Confirmed** / **Agent working** | You approved it and the agent was dispatched. |
| **PR ready** | The draft pull request is up and you were notified. |
| **Cancelled** | You declined. Nothing was dispatched. |
| **Refused** | A refused word was in the transcript. |
| **Duplicate** | The same request was already received. |
| **Failed** | Transcription or a cap stopped it. The reason is shown. |

---

## Limits

Voice intake is capped per project so a stuck client cannot spend your
transcription budget: 30 intakes per minute, 120 transcribed audio minutes a
day, and 25 MB per clip. Transcribed minutes
and their cost are recorded per session so you can see what voice actually
costs you.

## Self-hosting

A server needs its own keys (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`)
before it can send notices; until then the page says that this server sends none.
The one-command install makes them for you. For the other ways to host, see
[Notices on phones](/self-hosting/docker-compose#notices-on-phones).
